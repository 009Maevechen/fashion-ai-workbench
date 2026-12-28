import sharp from "sharp";
import { MAX_INPUT_PIXELS } from "./image-limits";
import type {
  BatchExternalRepairCandidateTier,
  BatchExternalRepairEditType,
} from "./batch-external-repair-types";

export type VisualSignature = {
  width: number;
  height: number;
  aspectRatio: number;
  /** 64-bit dHash (9x8 grayscale horizontal differences) */
  dHash: bigint;
  /** 16x16 normalized luminance grid (0..1) capturing layout & pose */
  lumaGrid: Float32Array;
  /** 16x16 edge magnitude grid capturing body silhouette & background structures */
  edgeGrid: Float32Array;
  /** Border (outer 20%) RGB + luma vector, invariant to garment recoloring */
  borderVec: Float32Array;
  /** Center (inner 50%) coarse RGB distribution */
  centerColorVec: Float32Array;
};

const GRID_SIZE = 16;

export async function extractVisualSignature(buffer: Buffer): Promise<VisualSignature> {
  const { data: metaData, info: metaInfo } = await sharp(buffer, {
    failOn: "error",
    limitInputPixels: MAX_INPUT_PIXELS,
  })
    .rotate()
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  void metaData;
  const origW = metaInfo.width || 1;
  const origH = metaInfo.height || 1;

  // 1) 9x8 grayscale for 64-bit dHash
  const dHashRaw = await sharp(buffer, {
    failOn: "error",
    limitInputPixels: MAX_INPUT_PIXELS,
  })
    .rotate()
    .resize(9, 8, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer();

  let dHash = BigInt(0);
  let bit = BigInt(0);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const left = dHashRaw[y * 9 + x];
      const right = dHashRaw[y * 9 + x + 1];
      if (left > right) {
        dHash |= BigInt(1) << bit;
      }
      bit += BigInt(1);
    }
  }

  // 2) 16x16 sRGB grid for luma, edge, border and center color features
  const gridRaw = await sharp(buffer, {
    failOn: "error",
    limitInputPixels: MAX_INPUT_PIXELS,
  })
    .rotate()
    .resize(GRID_SIZE, GRID_SIZE, { fit: "fill" })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer();

  const total = GRID_SIZE * GRID_SIZE;
  const lumaGrid = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    const r = gridRaw[i * 3] / 255;
    const g = gridRaw[i * 3 + 1] / 255;
    const b = gridRaw[i * 3 + 2] / 255;
    lumaGrid[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  const edgeGrid = new Float32Array(total);
  for (let y = 0; y < GRID_SIZE; y += 1) {
    for (let x = 0; x < GRID_SIZE; x += 1) {
      const idx = y * GRID_SIZE + x;
      const lx = x > 0 ? lumaGrid[idx - 1] : lumaGrid[idx];
      const rx = x < GRID_SIZE - 1 ? lumaGrid[idx + 1] : lumaGrid[idx];
      const uy = y > 0 ? lumaGrid[idx - GRID_SIZE] : lumaGrid[idx];
      const dy = y < GRID_SIZE - 1 ? lumaGrid[idx + GRID_SIZE] : lumaGrid[idx];
      edgeGrid[idx] = Math.hypot(rx - lx, dy - uy);
    }
  }

  const borderValues: number[] = [];
  const centerValues: number[] = [];
  for (let y = 0; y < GRID_SIZE; y += 1) {
    for (let x = 0; x < GRID_SIZE; x += 1) {
      const idx = y * GRID_SIZE + x;
      const r = gridRaw[idx * 3] / 255;
      const g = gridRaw[idx * 3 + 1] / 255;
      const b = gridRaw[idx * 3 + 2] / 255;
      const isBorder = x < 3 || x >= GRID_SIZE - 3 || y < 3 || y >= GRID_SIZE - 3;
      const isCenter = x >= 4 && x < GRID_SIZE - 4 && y >= 4 && y < GRID_SIZE - 4;
      if (isBorder) {
        borderValues.push(r, g, b);
      } else if (isCenter) {
        centerValues.push(r, g, b);
      }
    }
  }

  return {
    width: origW,
    height: origH,
    aspectRatio: origW / origH,
    dHash,
    lumaGrid,
    edgeGrid,
    borderVec: new Float32Array(borderValues),
    centerColorVec: new Float32Array(centerValues),
  };
}

function hammingSimilarity64(a: bigint, b: bigint): number {
  let xor = a ^ b;
  let diff = 0;
  while (xor > BigInt(0)) {
    diff += Number(xor & BigInt(1));
    xor >>= BigInt(1);
  }
  return Math.max(0, 1 - diff / 64);
}

function normalizedCorrelation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i += 1) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i += 1) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  if (denA < 1e-8 && denB < 1e-8) return 1;
  if (denA < 1e-8 || denB < 1e-8) return 0;
  const corr = num / Math.sqrt(denA * denB);
  return Math.max(0, Math.min(1, (corr + 1) / 2));
}

function l1Similarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return Math.max(0, 1 - sum / n);
}

export type SimilarityBreakdown = {
  score: number;
  dHashSim: number;
  lumaSim: number;
  edgeSim: number;
  borderSim: number;
  centerColorSim: number;
  aspectDiff: number;
};

/**
 * 按编辑类型动态加权的多特征相似度（不依赖文件名、顺序或单一特征）：
 * - 复色（recolor）：大幅降低衣身中心颜色权重，优先比对姿态轮廓、背景与亮度构图；
 * - 局部修图（local_repair）：优先比对未编辑外围区域与整体构图；
 * - 改背景（background）：大幅降低外围背景权重，优先比对中心轮廓与色彩；
 * - 改姿势（pose）：降低姿态轮廓权重，优先比对背景与服装色彩。
 */
export function compareVisualSignatures(
  source: VisualSignature,
  candidate: VisualSignature,
  editType: BatchExternalRepairEditType,
): SimilarityBreakdown {
  const dHashSim = hammingSimilarity64(source.dHash, candidate.dHash);
  const lumaSim = normalizedCorrelation(source.lumaGrid, candidate.lumaGrid);
  const edgeSim = normalizedCorrelation(source.edgeGrid, candidate.edgeGrid);
  const borderSim = l1Similarity(source.borderVec, candidate.borderVec);
  const centerColorSim = l1Similarity(source.centerColorVec, candidate.centerColorVec);
  const aspectDiff = Math.abs(source.aspectRatio - candidate.aspectRatio) / Math.max(0.01, source.aspectRatio);

  const weights =
    editType === "recolor"
      ? { edge: 0.36, border: 0.34, luma: 0.2, dHash: 0.06, centerColor: 0.04 }
      : editType === "local_repair"
        ? { edge: 0.28, border: 0.32, luma: 0.22, dHash: 0.12, centerColor: 0.06 }
        : editType === "background"
          ? { edge: 0.42, border: 0.06, luma: 0.22, dHash: 0.1, centerColor: 0.2 }
          : editType === "pose"
            ? { edge: 0.12, border: 0.42, luma: 0.14, dHash: 0.06, centerColor: 0.26 }
            : { edge: 0.3, border: 0.28, luma: 0.2, dHash: 0.1, centerColor: 0.12 };

  let raw =
    edgeSim * weights.edge +
    borderSim * weights.border +
    lumaSim * weights.luma +
    dHashSim * weights.dHash +
    centerColorSim * weights.centerColor;

  // 宽高比偏差过大时显著惩罚（防横竖图误配，允许轻微裁切 <= 8%）
  if (aspectDiff > 0.18) {
    raw *= 0.65;
  } else if (aspectDiff > 0.08) {
    raw *= 0.88;
  }

  return {
    score: Number(Math.max(0, Math.min(1, raw)).toFixed(4)),
    dHashSim: Number(dHashSim.toFixed(4)),
    lumaSim: Number(lumaSim.toFixed(4)),
    edgeSim: Number(edgeSim.toFixed(4)),
    borderSim: Number(borderSim.toFixed(4)),
    centerColorSim: Number(centerColorSim.toFixed(4)),
    aspectDiff: Number(aspectDiff.toFixed(4)),
  };
}

export function detectItemIdFromFilename(
  fileName: string,
  knownItemIds: string[],
): string | undefined {
  const upper = fileName.toUpperCase();
  for (const id of knownItemIds) {
    const escaped = id.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`);
    if (pattern.test(upper)) return id;
  }
  return undefined;
}

export type MatchableTaskItem = {
  itemId: string;
  signature: VisualSignature;
  alreadyApplied?: boolean;
};

export type MatchableCandidateInput = {
  candidateId: string;
  fileName: string;
  fileHash: string;
  signature: VisualSignature;
};

export type MatchedCandidateDecision = {
  candidateId: string;
  detectedItemId?: string;
  matchedItemId?: string;
  confidenceTier: BatchExternalRepairCandidateTier;
  layer: "item_id" | "visual";
  score: number;
  marginOverSecond: number;
  reasons: string[];
  warnings: string[];
  duplicateOfCandidateId?: string;
};

const RELIABLE_VISUAL_SCORE = 0.72;
const RELIABLE_MARGIN = 0.06;
const REVIEW_VISUAL_SCORE = 0.48;
const ITEM_ID_VISUAL_SANITY = 0.45;

/**
 * 多层联合匹配算法：
 * 1) 重复文件检测（相同 fileHash → duplicate，禁止冒充不同姿势）；
 * 2) 第一层：文件名 itemId 编号识别 + 视觉合理性核验（防误命名与重复编号）；
 * 3) 第二层：对剩余候选与剩余任务项执行全局一对一最优分配，并校验最高分与次优区分度。
 */
export function matchBatchExternalRepairCandidates(
  items: MatchableTaskItem[],
  candidates: MatchableCandidateInput[],
  editType: BatchExternalRepairEditType,
): MatchedCandidateDecision[] {
  const knownIds = items.map((item) => item.itemId);
  const decisions = new Map<string, MatchedCandidateDecision>();

  // 1) 去重相同内容文件（同 fileHash）
  const seenHashes = new Map<string, string>();
  const uniqueCandidates: MatchableCandidateInput[] = [];
  for (const cand of candidates) {
    const firstId = seenHashes.get(cand.fileHash);
    if (firstId) {
      decisions.set(cand.candidateId, {
        candidateId: cand.candidateId,
        detectedItemId: detectItemIdFromFilename(cand.fileName, knownIds),
        confidenceTier: "duplicate",
        layer: "visual",
        score: 0,
        marginOverSecond: 0,
        reasons: ["与本批次中已导入的文件内容完全一致，保留为重复候选，不冒充其他姿势"],
        warnings: [],
        duplicateOfCandidateId: firstId,
      });
    } else {
      seenHashes.set(cand.fileHash, cand.candidateId);
      uniqueCandidates.push(cand);
    }
  }

  // 预先计算完整相似度矩阵
  const simMatrix = new Map<string, Map<string, SimilarityBreakdown>>();
  for (const cand of uniqueCandidates) {
    const row = new Map<string, SimilarityBreakdown>();
    for (const item of items) {
      row.set(item.itemId, compareVisualSignatures(item.signature, cand.signature, editType));
    }
    simMatrix.set(cand.candidateId, row);
  }

  const assignedItems = new Set<string>();
  const assignedCandidates = new Set<string>();

  // 2) 第一层：文件名中的唯一 itemId 识别（处理重复编号冲突 + 视觉内容核验）
  const byDetectedId = new Map<string, MatchableCandidateInput[]>();
  for (const cand of uniqueCandidates) {
    const detected = detectItemIdFromFilename(cand.fileName, knownIds);
    if (detected) {
      const list = byDetectedId.get(detected) || [];
      list.push(cand);
      byDetectedId.set(detected, list);
    }
  }

  for (const [itemId, list] of byDetectedId.entries()) {
    if (list.length > 1) {
      // 多个文件声称同一个 itemId：全部转入人工核对，绝不静默覆盖
      for (const cand of list) {
        const bd = simMatrix.get(cand.candidateId)?.get(itemId);
        decisions.set(cand.candidateId, {
          candidateId: cand.candidateId,
          detectedItemId: itemId,
          matchedItemId: itemId,
          confidenceTier: "needs_review",
          layer: "item_id",
          score: bd?.score ?? 0,
          marginOverSecond: 0,
          reasons: [`文件名包含编号 ${itemId}`],
          warnings: [`存在 ${list.length} 个文件同时包含编号 ${itemId}（可能为多个修图版本或误命名），请人工核对选择`],
        });
        assignedCandidates.add(cand.candidateId);
      }
      continue;
    }

    const cand = list[0];
    const row = simMatrix.get(cand.candidateId)!;
    const bd = row.get(itemId)!;
    const otherScores = [...row.entries()]
      .filter(([id]) => id !== itemId)
      .map(([, val]) => val.score)
      .sort((a, b) => b - a);
    const secondBest = otherScores[0] ?? 0;
    const margin = Number((bd.score - secondBest).toFixed(4));

    if (bd.score >= ITEM_ID_VISUAL_SANITY && bd.aspectDiff <= 0.18) {
      assignedItems.add(itemId);
      assignedCandidates.add(cand.candidateId);
      decisions.set(cand.candidateId, {
        candidateId: cand.candidateId,
        detectedItemId: itemId,
        matchedItemId: itemId,
        confidenceTier: "reliable",
        layer: "item_id",
        score: bd.score,
        marginOverSecond: margin,
        reasons: [
          `文件名匹配唯一编号 ${itemId}`,
          `视觉特征核验通过（轮廓 ${Math.round(bd.edgeSim * 100)}%，未编辑外围 ${Math.round(bd.borderSim * 100)}%）`,
        ],
        warnings: bd.aspectDiff > 0.05 ? [`画幅比例存在轻微差异（${(bd.aspectDiff * 100).toFixed(1)}%）`] : [],
      });
    } else {
      assignedCandidates.add(cand.candidateId);
      decisions.set(cand.candidateId, {
        candidateId: cand.candidateId,
        detectedItemId: itemId,
        matchedItemId: itemId,
        confidenceTier: "needs_review",
        layer: "item_id",
        score: bd.score,
        marginOverSecond: margin,
        reasons: [`文件名包含编号 ${itemId}`],
        warnings: ["文件名编号与原图构图/比例差异较大，可能存在误命名，请人工核对"],
      });
    }
  }

  // 3) 第二层：对未通过编号锁定的候选图与未分配任务项进行全局一对一联合分配
  const remainingCands = uniqueCandidates.filter((c) => !assignedCandidates.has(c.candidateId));
  const remainingItems = items.filter((i) => !assignedItems.has(i.itemId));

  type Pair = { candId: string; itemId: string; score: number; bd: SimilarityBreakdown };
  const allPairs: Pair[] = [];
  for (const cand of remainingCands) {
    const row = simMatrix.get(cand.candidateId)!;
    for (const item of remainingItems) {
      const bd = row.get(item.itemId)!;
      allPairs.push({ candId: cand.candidateId, itemId: item.itemId, score: bd.score, bd });
    }
  }
  allPairs.sort((a, b) => b.score - a.score);

  const visualAssignedCands = new Set<string>();
  const visualAssignedItems = new Set<string>();

  for (const pair of allPairs) {
    if (visualAssignedCands.has(pair.candId) || visualAssignedItems.has(pair.itemId)) continue;
    const row = simMatrix.get(pair.candId)!;
    // 次优候选来自整批所有任务项中除当前 itemId 外的最高分（真实反映相似图干扰程度）
    const secondBest = [...row.entries()]
      .filter(([id]) => id !== pair.itemId)
      .map(([, val]) => val.score)
      .sort((a, b) => b - a)[0] ?? 0;
    const margin = Number((pair.score - secondBest).toFixed(4));

    // 同时检查其他候选图对同一 itemId 的竞争度
    const competingCandScore = remainingCands
      .filter((c) => c.candidateId !== pair.candId && !visualAssignedCands.has(c.candidateId))
      .map((c) => simMatrix.get(c.candidateId)?.get(pair.itemId)?.score ?? 0)
      .sort((a, b) => b - a)[0] ?? 0;
    const effectiveMargin = Number(Math.min(margin, pair.score - competingCandScore).toFixed(4));

    if (pair.score < REVIEW_VISUAL_SCORE) {
      continue;
    }

    visualAssignedCands.add(pair.candId);
    visualAssignedItems.add(pair.itemId);

    const isReliable =
      pair.score >= RELIABLE_VISUAL_SCORE &&
      (items.length === 1 || effectiveMargin >= RELIABLE_MARGIN) &&
      pair.bd.aspectDiff <= 0.12;

    const warnings: string[] = [];
    if (items.length > 1 && effectiveMargin < RELIABLE_MARGIN) {
      warnings.push("与本批另一张相似图区分度不足，请人工点选确认");
    }
    if (pair.bd.aspectDiff > 0.05) {
      warnings.push(`画幅比例变化 ${(pair.bd.aspectDiff * 100).toFixed(1)}%`);
    }

    decisions.set(pair.candId, {
      candidateId: pair.candId,
      matchedItemId: pair.itemId,
      confidenceTier: isReliable ? "reliable" : "needs_review",
      layer: "visual",
      score: pair.score,
      marginOverSecond: effectiveMargin,
      reasons: [
        `视觉特征匹配（轮廓 ${Math.round(pair.bd.edgeSim * 100)}%，背景/未编辑区 ${Math.round(pair.bd.borderSim * 100)}%，构图 ${Math.round(pair.bd.lumaSim * 100)}%）`,
      ],
      warnings,
    });
  }

  // 4) 仍未分配的候选图（例如多图、多修图版本或完全无关图）
  for (const cand of remainingCands) {
    if (decisions.has(cand.candidateId)) continue;
    const row = simMatrix.get(cand.candidateId)!;
    const bestEntry = [...row.entries()].sort((a, b) => b[1].score - a[1].score)[0];
    const bestScore = bestEntry?.[1].score ?? 0;
    decisions.set(cand.candidateId, {
      candidateId: cand.candidateId,
      matchedItemId: bestScore >= REVIEW_VISUAL_SCORE ? bestEntry?.[0] : undefined,
      confidenceTier: bestScore >= REVIEW_VISUAL_SCORE ? "needs_review" : "unmatched",
      layer: "visual",
      score: bestScore,
      marginOverSecond: 0,
      reasons:
        bestScore >= REVIEW_VISUAL_SCORE
          ? ["与已分配目标图高度相似（可能为同一位置的另一修图版本），已保留供人工选择"]
          : ["与本任务内待修原图视觉差异过大，未强行自动匹配"],
      warnings: [],
    });
  }

  return candidates.map((cand) => decisions.get(cand.candidateId)!);
}
