import sharp from "sharp";
import { extractStructuredColors } from "./structured-color";
import { colorDistance } from "./color-palette";
import { deltaE00, hexDeltaE00, hexToLab, isValidHex6, rgbToLab, type LabColor } from "./color-delta-e00";
import { getOrBuildPoseGarmentSegment } from "./recolor-texture-engine";
import { partRecolorLabel } from "./part-recolor";
import type { RecolorRegionPlanItem, RecolorVariantPlan } from "./recolor-region-plan";
import type { ButtonRegions } from "./recolor-button-regions";
import { MAX_INPUT_PIXELS } from "./image-limits";

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const rgbToHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => clamp255(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

/**
 * 对比复色前后像素，只从“实际发生明显变色的服装区域”提取主导色，
 * 彻底排除未变色的灰墙、木板、镜子、背景和皮肤，避免背景色冒充复色主色通过验色。
 */
export async function extractChangedGarmentHex(
  baseBuffer: Buffer,
  outputBuffer: Buffer,
): Promise<string | undefined> {
  const base = await sharp(baseBuffer)
    .rotate()
    .resize({ width: 180, height: 240, fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = base.info;
  if (width < 16 || height < 16) return undefined;
  const out = await sharp(outputBuffer)
    .rotate()
    .resize(width, height, { fit: "fill" })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();

  const totalPixels = width * height;
  const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();
  let changedPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const off = i * 3;
    const br = base.data[off], bg = base.data[off + 1], bb = base.data[off + 2];
    const or = out[off], og = out[off + 1], ob = out[off + 2];
    // 快速 RGB 欧氏预筛，跳过几乎未变色的背景/墙面/皮肤像素
    const dr = or - br, dg = og - bg, db = ob - bb;
    if (dr * dr + dg * dg + db * db < 36 * 36) continue;
    changedPixels += 1;
    const key = `${or >> 4}-${og >> 4}-${ob >> 4}`;
    const bucket = buckets.get(key) || { r: 0, g: 0, b: 0, count: 0 };
    bucket.r += or;
    bucket.g += og;
    bucket.b += ob;
    bucket.count += 1;
    buckets.set(key, bucket);
  }

  // 若整图几乎没有像素发生明显变色（例如原图本身已是目标色，如酒红→酒红），回退到整图主色检查
  if (changedPixels < totalPixels * 0.015 || !buckets.size) return undefined;

  const sorted = [...buckets.values()]
    .map((b) => ({
      hex: rgbToHex(b.r / b.count, b.g / b.count, b.b / b.count),
      r: b.r / b.count,
      g: b.g / b.count,
      b: b.b / b.count,
      count: b.count,
    }))
    .sort((a, b) => b.count - a.count);

  // 合并 Lab 色差 <= 11 的相近簇，取出像素占比最大的变色服装主体色
  const merged: Array<{ hex: string; r: number; g: number; b: number; count: number }> = [];
  for (const item of sorted) {
    const match = merged.find((m) => colorDistance(m.hex, item.hex) <= 11);
    if (match) {
      const total = match.count + item.count;
      match.r = (match.r * match.count + item.r * item.count) / total;
      match.g = (match.g * match.count + item.g * item.count) / total;
      match.b = (match.b * match.count + item.b * item.count) / total;
      match.count = total;
      match.hex = rgbToHex(match.r, match.g, match.b);
    } else {
      merged.push({ ...item });
    }
  }
  merged.sort((a, b) => b.count - a.count);
  return merged[0]?.hex;
}

export type RecolorRegionQcEntry = {
  regionId: string;
  label: string;
  part: string;
  targetHex?: string;
  measuredHex?: string;
  deltaE00?: number;
  validPixelCount: number;
  status: "pass" | "mild_diff" | "fail" | "insufficient_samples";
  reason?: string;
};

export type RecolorColorCheck = {
  passed: boolean;
  needsReviewOnly?: boolean;
  referenceHex?: string;
  outputHex?: string;
  oldBaseHex?: string;
  oldColorResidueRatio?: number;
  distance: number;
  deltaE00?: number;
  textureRetentionRatio?: number;
  protectedDriftDeltaE00?: number;
  regionChecks?: RecolorRegionQcEntry[];
  issues: string[];
};

export type RecolorGroupColorCheck = {
  passed: boolean;
  anchorHex?: string;
  maxDistance: number;
  outlierSlots: number[];
  issues: string[];
};

// Lab 色差阈值：复色结果主色与参考图主色的可接受上限。
// 留出白平衡聚类与光照渲染的少量容差，但能拦截明显偏色（换色相、明暗大偏差）。
export const RECOLOR_COLOR_DISTANCE_THRESHOLD = 10;

// 不同姿势的光线和服装明暗会有自然变化，因此跨姿势阈值比“完全相同像素”更稳健；
// 但仍明显严于单张结果与参考图的容差，用来拦截同一色款在各姿势间漂色。
export const RECOLOR_CROSS_POSE_DISTANCE_THRESHOLD = 7;

/** 纯函数：判断参考主色是否在输出候选色里找到足够接近的颜色。 */
export function resolveRecolorColorMatch(
  referenceHex: string | undefined,
  outputHexes: Array<string | undefined>,
  threshold=RECOLOR_COLOR_DISTANCE_THRESHOLD,
): { passed: boolean; distance: number; outputHex?: string } {
  if (!referenceHex) return { passed: false, distance: 0 };
  const candidates = outputHexes.filter((hex): hex is string => Boolean(hex));
  if (!candidates.length) return { passed: false, distance: 0 };
  let best = Infinity;
  let bestHex: string | undefined;
  for (const hex of candidates) {
    const distance = colorDistance(referenceHex, hex);
    if (distance < best) {
      best = distance;
      bestHex = hex;
    }
  }
  return {
    passed: best <= threshold,
    distance: best,
    outputHex: bestHex,
  };
}

/**
 * 同一颜色款跨姿势的一致性检查。
 *
 * 以所有结果中 Lab 距离总和最小的颜色作为 medoid（真实结果之一，不凭空平均），
 * 只标记偏离该中心色的姿势，避免一张失败导致整组图片重做。
 */
export function resolveRecolorGroupColorConsistency(
  items: Array<{ slot: number; outputHex?: string }>,
): RecolorGroupColorCheck {
  const comparable = items.filter(
    (item): item is { slot: number; outputHex: string } =>
      Boolean(item.outputHex),
  );
  if (comparable.length < 2)
    return {
      passed: true,
      anchorHex: comparable[0]?.outputHex,
      maxDistance: 0,
      outlierSlots: [],
      issues: [],
    };

  const anchor = comparable.reduce((best, candidate) => {
    const total = comparable.reduce(
      (sum, other) => sum + hexDeltaE00(candidate.outputHex, other.outputHex),
      0,
    );
    return !best || total < best.total ? { ...candidate, total } : best;
  }, undefined as ({ slot: number; outputHex: string; total: number } | undefined));
  const distances = comparable.map((item) => ({
    slot: item.slot,
    distance: hexDeltaE00(anchor!.outputHex, item.outputHex),
  }));
  const outlierSlots = distances
    .filter((item) => item.distance > RECOLOR_CROSS_POSE_DISTANCE_THRESHOLD)
    .map((item) => item.slot);
  const maxDistance = Math.max(...distances.map((item) => item.distance));
  return {
    passed: outlierSlots.length === 0,
    anchorHex: anchor!.outputHex,
    maxDistance: Math.round(maxDistance),
    outlierSlots,
    issues: outlierSlots.length
      ? [
          `同一颜色款在姿势 ${outlierSlots.join("、")} 出现明显漂色（基准 ${anchor!.outputHex}，最大色差 ${Math.round(maxDistance)}）`,
        ]
      : [],
  };
}

/**
 * 基于已确认底图服装分割掩码 + CIEDE2000 (ΔE00) 的逐区域本地配色、保护区隔离与织纹保持校验：
 * - 绝不使用整图灰度世界白平衡（避免亮红/深黑把背景与白墙染成浅青误报）；
 * - 主体与局部按唯一生效 `regionPlan` 分别校验（部分改色时不误查整件、局部+主体时不再矛盾要求主体不变）；
 * - 仅对有效织物中间调像素（IQR 25%..75%）测量 ΔE00：≤3 通过，3~5 结合光影轻微提示，>5 标出精确失准部位；
 * - 有效样点不足时不直接硬判通过或重做，标记待人工复核。
 */
export async function checkRecolorWithRegionPlan(input: {
  basePoseBuffer: Buffer;
  outputBuffer: Buffer;
  plan?: RecolorVariantPlan;
  expectedMainHex?: string;
  buttonRegions?: ButtonRegions;
}): Promise<RecolorColorCheck> {
  const segment = await getOrBuildPoseGarmentSegment(input.basePoseBuffer, {
    maxAnalysisWidth: 540,
    buttonRegions: input.buttonRegions,
  });
  const { data: outData } = await sharp(input.outputBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize(segment.width, segment.height, { fit: "fill" })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const total = segment.width * segment.height;
  const outLab = new Float32Array(total * 3);
  for (let i = 0; i < total; i++) {
    const off = i * 3;
    const lab = rgbToLab(outData[off], outData[off + 1], outData[off + 2]);
    outLab[i * 3] = lab.L;
    outLab[i * 3 + 1] = lab.a;
    outLab[i * 3 + 2] = lab.b;
  }

  // 1) 保护区漂移 & 服装内部纹理能量保持比
  let protCount = 0;
  let protSum = 0;
  let outGradSum = 0;
  let garmentCount = 0;
  const step = 2;
  for (let y = step; y < segment.height - step; y += step) {
    for (let x = step; x < segment.width - step; x += step) {
      const idx = y * segment.width + x;
      const oL = outLab[idx * 3];
      const oA = outLab[idx * 3 + 1];
      const oB = outLab[idx * 3 + 2];
      if (segment.garmentMask[idx] === 0) {
        const bLab: LabColor = {
          L: segment.baseLab[idx * 3],
          a: segment.baseLab[idx * 3 + 1],
          b: segment.baseLab[idx * 3 + 2],
        };
        protSum += deltaE00(bLab, { L: oL, a: oA, b: oB });
        protCount += 1;
      } else {
        garmentCount += 1;
        const gx = Math.abs(outLab[(y * segment.width + x + 1) * 3] - outLab[(y * segment.width + x - 1) * 3]);
        const gy = Math.abs(outLab[((y + 1) * segment.width + x) * 3] - outLab[((y - 1) * segment.width + x) * 3]);
        outGradSum += gx + gy;
      }
    }
  }
  const protectedDrift = protCount > 0 ? Number((protSum / protCount).toFixed(2)) : 0;
  const outTextureEnergy = garmentCount > 0 ? outGradSum / garmentCount : 0;
  const textureRetentionRatio =
    segment.textureEnergy > 0.5 ? Number((outTextureEnergy / segment.textureEnergy).toFixed(2)) : 1;

  // 2) 为各激活部位提取有效中间调像素与 ΔE00
  const measureZone = (
    zoneFilter: (zone: number, baseL: number, baseA: number, baseB: number) => boolean,
    targetHex: string,
  ) => {
    const targetLab = hexToLab(targetHex);
    const targetChroma = Math.hypot(targetLab.a, targetLab.b);
    const isVeryDarkTarget = targetLab.L <= 12 && targetChroma <= 12;
    const isVeryLightTarget = targetLab.L >= 88 && targetChroma <= 14;

    const pts: Array<{ L: number; a: number; b: number; dist: number }> = [];
    for (let i = 0; i < total; i += 2) {
      if (segment.garmentMask[i] === 0) continue;
      const bL = segment.baseLab[i * 3];
      const bA = segment.baseLab[i * 3 + 1];
      const bB = segment.baseLab[i * 3 + 2];
      if (!zoneFilter(segment.zoneMap[i], bL, bA, bB)) continue;
      const oL = outLab[i * 3];
      const oA = outLab[i * 3 + 1];
      const oB = outLab[i * 3 + 2];
      // 跳过纯高光和死黑缝隙噪点（除纯黑/纯白目标色外）
      if (!isVeryDarkTarget && oL < 3) continue;
      if (!isVeryLightTarget && oL > 96) continue;
      const lab = { L: oL, a: oA, b: oB };
      pts.push({ ...lab, dist: deltaE00(lab, targetLab) });
    }
    if (pts.length < 18) {
      return { validPixelCount: pts.length, measuredHex: undefined, deltaE: 0, midtoneOk: false };
    }
    // 选取最接近目标色且居于中间调区 (15%~80% L 分位) 的真实布面像素作为代表，避开边缘花纹和深阴影折痕
    pts.sort((x, y) => x.L - y.L);
    const trimLo = Math.floor(pts.length * 0.15);
    const trimHi = Math.max(trimLo + 1, Math.ceil(pts.length * 0.85));
    const core = pts.slice(trimLo, trimHi);
    // 再剔除明显的另一颜色图案（若局部是纯主体，剔除离目标最远的 25% 图案像素；若局部是小条纹，取接近目标的 40% 核心像素）
    core.sort((x, y) => x.dist - y.dist);
    const cluster = core.slice(0, Math.max(8, Math.floor(core.length * 0.55)));
    const meanL = cluster.reduce((s, p) => s + p.L, 0) / cluster.length;
    const meanA = cluster.reduce((s, p) => s + p.a, 0) / cluster.length;
    const meanB = cluster.reduce((s, p) => s + p.b, 0) / cluster.length;
    const measuredLab: LabColor = { L: meanL, a: meanA, b: meanB };
    const measuredHex = (() => {
      // 转回 sRGB Hex 用于人类可读记录
      const fy = (meanL + 16) / 116;
      const fx = meanA / 500 + fy;
      const fz = fy - meanB / 200;
      const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
      const x = inv(fx) * 0.95047;
      const y = inv(fy) * 1.0;
      const z = inv(fz) * 1.08883;
      const lin = (c: number) => {
        const cl = Math.max(0, Math.min(1, c));
        return Math.round((cl <= 0.0031308 ? 12.92 * cl : 1.055 * cl ** (1 / 2.4) - 0.055) * 255);
      };
      return rgbToHex(
        lin(x * 3.2404542 + y * -1.5371385 + z * -0.4985314),
        lin(x * -0.969266 + y * 1.8760108 + z * 0.041556),
        lin(x * 0.0556434 + y * -0.2040259 + z * 1.0572252),
      );
    })();
    const de = Number(deltaE00(measuredLab, targetLab).toFixed(2));
    // 对纯黑/极深色（L<=12）允许自然针织亮部折痕引起轻微 ΔE00（≤6.8 且无藏青高彩度偏移）
    const outChroma = Math.hypot(measuredLab.a, measuredLab.b);
    const darkShadingAcceptable = isVeryDarkTarget && measuredLab.L <= 24 && outChroma <= 10;
    const midtoneOk = darkShadingAcceptable || de <= 5.0;
    return { validPixelCount: cluster.length, measuredHex, deltaE: de, midtoneOk };
  };

  const issues: string[] = [];
  const regionChecks: RecolorRegionQcEntry[] = [];
  let hardFail = false;
  let reviewOnly = false;

  if (protectedDrift > 9.5) {
    issues.push(`保护区域（背景/人物/未选区）发生明显变化（平均 ΔE00=${protectedDrift}）`);
    hardFail = true;
  } else if (protectedDrift > 6.5) {
    issues.push(`保护区域边缘有轻微色偏（ΔE00=${protectedDrift}），建议核对`);
    reviewOnly = true;
  }

  if (textureRetentionRatio < 0.32) {
    issues.push(`服装面料织纹细节丢失过多（清晰度保持率 ${Math.round(textureRetentionRatio * 100)}%）`);
    hardFail = true;
  } else if (textureRetentionRatio < 0.48) {
    issues.push(`局部纹理略偏柔和（保持率 ${Math.round(textureRetentionRatio * 100)}%），建议放大核对`);
    reviewOnly = true;
  }

  const activeRegions: RecolorRegionPlanItem[] = (input.plan?.regions || []).filter((r) => r.enabled);
  const bodyHex =
    (input.expectedMainHex && isValidHex6(input.expectedMainHex) ? input.expectedMainHex : undefined) ||
    activeRegions.find((r) => r.part === "body" && isValidHex6(r.targetColor.hex))?.targetColor.hex;

  let mainMeasuredHex: string | undefined;
  let mainDeltaE = 0;

  if (input.plan?.mode === "part_only") {
    // 仅局部改色时：检查核心衣身主体是否与原底图一致（未串色污染）
    let bodyBaseL = 0, bodyBaseA = 0, bodyBaseB = 0;
    let bodyOutL = 0, bodyOutA = 0, bodyOutB = 0, cnt = 0;
    for (let i = 0; i < total; i += 3) {
      if (segment.garmentMask[i] && segment.zoneMap[i] === 5) {
        bodyBaseL += segment.baseLab[i * 3];
        bodyBaseA += segment.baseLab[i * 3 + 1];
        bodyBaseB += segment.baseLab[i * 3 + 2];
        bodyOutL += outLab[i * 3];
        bodyOutA += outLab[i * 3 + 1];
        bodyOutB += outLab[i * 3 + 2];
        cnt += 1;
      }
    }
    if (cnt >= 24) {
      const drift = Number(
        deltaE00(
          { L: bodyBaseL / cnt, a: bodyBaseA / cnt, b: bodyBaseB / cnt },
          { L: bodyOutL / cnt, a: bodyOutA / cnt, b: bodyOutB / cnt },
        ).toFixed(2),
      );
      mainDeltaE = drift;
      if (drift > 6.5) {
        hardFail = true;
        issues.push(`仅局部改色模式下衣身主体发生串色（与底图 ΔE00=${drift}）`);
      }
    }
  } else if (bodyHex) {
    const bodyRule = activeRegions.find((r) => r.part === "body");
    const m = measureZone(
      (zone, bL, bA, bB) => {
        if (zone !== 5 && zone !== 0) return false;
        if (bodyRule?.originalColor.hex && isValidHex6(bodyRule.originalColor.hex)) {
          return deltaE00({ L: bL, a: bA, b: bB }, hexToLab(bodyRule.originalColor.hex)) <= 32;
        }
        return zone === 5;
      },
      bodyHex,
    );
    mainMeasuredHex = m.measuredHex;
    mainDeltaE = m.deltaE;
    if (!m.measuredHex) {
      reviewOnly = true;
      regionChecks.push({
        regionId: "body",
        label: "衣身主体",
        part: "body",
        targetHex: bodyHex,
        validPixelCount: m.validPixelCount,
        status: "insufficient_samples",
        reason: "衣身有效中间调像素不足，标记待复核",
      });
    } else if (!m.midtoneOk && m.deltaE > 8.5) {
      hardFail = true;
      regionChecks.push({
        regionId: "body",
        label: "衣身主体",
        part: "body",
        targetHex: bodyHex,
        measuredHex: m.measuredHex,
        deltaE00: m.deltaE,
        validPixelCount: m.validPixelCount,
        status: "fail",
        reason: `衣身主体色差过大（目标 ${bodyHex}，实测 ${m.measuredHex}，ΔE00=${m.deltaE}）`,
      });
      issues.push(`衣身主体偏色（目标 ${bodyHex}，实测 ${m.measuredHex}，ΔE00=${m.deltaE}）`);
    } else if (m.deltaE > 3.0) {
      if (m.deltaE > 5.0 && !m.midtoneOk) {
        reviewOnly = true;
        issues.push(`衣身主体存在可见差异（ΔE00=${m.deltaE}），请核对光影还原`);
      }
      regionChecks.push({
        regionId: "body",
        label: "衣身主体",
        part: "body",
        targetHex: bodyHex,
        measuredHex: m.measuredHex,
        deltaE00: m.deltaE,
        validPixelCount: m.validPixelCount,
        status: "mild_diff",
      });
    } else {
      regionChecks.push({
        regionId: "body",
        label: "衣身主体",
        part: "body",
        targetHex: bodyHex,
        measuredHex: m.measuredHex,
        deltaE00: m.deltaE,
        validPixelCount: m.validPixelCount,
        status: "pass",
      });
    }
  }

  // 对非主体部位按精确原始色隔离像素后抽查 ΔE00；若缺少原始色依据或有效像素不足，标记为待人工核对，避免把衣身主体算作条纹失败。
  for (const r of activeRegions) {
    if (r.part === "body" || !isValidHex6(r.targetColor.hex)) continue;
    const label = [r.bandOrStripeIndex, r.location || partRecolorLabel(r.part)].filter(Boolean).join("·");
    const targetHex = r.targetColor.hex!;
    const origLab = r.originalColor.hex && isValidHex6(r.originalColor.hex) ? hexToLab(r.originalColor.hex) : undefined;
    if (!origLab) {
      regionChecks.push({
        regionId: r.regionId,
        label,
        part: r.part,
        targetHex,
        validPixelCount: 0,
        status: "insufficient_samples",
        reason: "缺少底图局部原色定位，由视觉质检与人工核对",
      });
      continue;
    }
    const zoneFilter = (z: number, bL: number, bA: number, bB: number) => {
      const inOrig = deltaE00({ L: bL, a: bA, b: bB }, origLab) <= 24;
      if (!inOrig) return false;
      if (r.part === "collar") return z === 1;
      if (r.part === "cuff") return z === 4;
      if (r.part === "hem") return z === 3;
      if (/胸|上/.test(label)) return z === 2;
      if (/摆|下/.test(label)) return z === 3;
      if (/袖/.test(label)) return z === 4;
      return z >= 1 && z <= 5;
    };
    const m = measureZone(zoneFilter, targetHex);
    if (!m.measuredHex || m.validPixelCount < 20) {
      regionChecks.push({
        regionId: r.regionId,
        label,
        part: r.part,
        targetHex,
        validPixelCount: m.validPixelCount,
        status: "insufficient_samples",
        reason: "局部有效像素不足，由视觉质检与人工复核",
      });
      continue;
    }
    const status = m.deltaE <= 3.0 ? "pass" : m.midtoneOk ? "mild_diff" : m.deltaE > 12.0 ? "fail" : "mild_diff";
    if (status === "fail") {
      hardFail = true;
      issues.push(`${label} 偏色（目标 ${targetHex}，实测 ${m.measuredHex}，ΔE00=${m.deltaE}）`);
    }
    regionChecks.push({
      regionId: r.regionId,
      label,
      part: r.part,
      targetHex,
      measuredHex: m.measuredHex,
      deltaE00: m.deltaE,
      validPixelCount: m.validPixelCount,
      status,
    });
  }

  // 3) 变色区域旧底色原色残留检测（排除极暗阴影、缎面强高光与中性灰环境反光，仅在旧底色与目标色差异足够大时启用）
  let oldBaseHex: string | undefined;
  let oldColorResidueRatio: number | undefined;
  if (input.plan?.mode !== "part_only" && bodyHex && isValidHex6(bodyHex)) {
    const baseMidtones: LabColor[] = [];
    for (let i = 0; i < total; i += 2) {
      if (segment.garmentMask[i] === 0) continue;
      const bL = segment.baseLab[i * 3];
      if (bL < 14 || bL > 92) continue;
      baseMidtones.push({ L: bL, a: segment.baseLab[i * 3 + 1], b: segment.baseLab[i * 3 + 2] });
    }
    if (baseMidtones.length >= 24) {
      baseMidtones.sort((x, y) => x.L - y.L);
      const lo = Math.floor(baseMidtones.length * 0.2);
      const hi = Math.max(lo + 1, Math.ceil(baseMidtones.length * 0.8));
      const slice = baseMidtones.slice(lo, hi);
      const oldBaseLab: LabColor = {
        L: slice.reduce((s, p) => s + p.L, 0) / slice.length,
        a: slice.reduce((s, p) => s + p.a, 0) / slice.length,
        b: slice.reduce((s, p) => s + p.b, 0) / slice.length,
      };
      const targetLab = hexToLab(bodyHex);
      const oldToTarget = deltaE00(oldBaseLab, targetLab);
      const oldChroma = Math.hypot(oldBaseLab.a, oldBaseLab.b);
      if (oldToTarget >= 14) {
        const fy = (oldBaseLab.L + 16) / 116;
        const fx = oldBaseLab.a / 500 + fy;
        const fz = fy - oldBaseLab.b / 200;
        const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
        const x = inv(fx) * 0.95047, y = inv(fy) * 1.0, z = inv(fz) * 1.08883;
        const lin = (c: number) => {
          const cl = Math.max(0, Math.min(1, c));
          return Math.round((cl <= 0.0031308 ? 12.92 * cl : 1.055 * cl ** (1 / 2.4) - 0.055) * 255);
        };
        oldBaseHex = rgbToHex(
          lin(x * 3.2404542 + y * -1.5371385 + z * -0.4985314),
          lin(x * -0.969266 + y * 1.8760108 + z * 0.041556),
          lin(x * 0.0556434 + y * -0.2040259 + z * 1.0572252),
        );
        let checked = 0;
        let residue = 0;
        for (let i = 0; i < total; i += 2) {
          if (segment.garmentMask[i] === 0) continue;
          const oL = outLab[i * 3];
          const oA = outLab[i * 3 + 1];
          const oB = outLab[i * 3 + 2];
          // 跳过深阴影与缎面强高光，避免将自然明暗和反光误判为原色残留
          if (oL < 14 || oL > 92) continue;
          checked += 1;
          const outChroma = Math.hypot(oA, oB);
          if (oldChroma >= 12 && outChroma < 6) continue;
          const outPixel: LabColor = { L: oL, a: oA, b: oB };
          if (deltaE00(outPixel, oldBaseLab) <= 9 && deltaE00(outPixel, targetLab) >= 16) {
            residue += 1;
          }
        }
        if (checked >= 24) {
          oldColorResidueRatio = Number((residue / checked).toFixed(4));
          if (oldColorResidueRatio >= 0.06) {
            hardFail = true;
            issues.push(
              `变色区域存在明显旧底色残留（旧底色 ${oldBaseHex} 残留约 ${(oldColorResidueRatio * 100).toFixed(1)}%，可能存在边缘漏染或旧配件未同步变色）`,
            );
          } else if (oldColorResidueRatio >= 0.03) {
            reviewOnly = true;
            issues.push(
              `变色区域检测到少量疑似旧底色残留（旧底色 ${oldBaseHex} 约 ${(oldColorResidueRatio * 100).toFixed(1)}%），请放大核对边缘与盘扣`,
            );
          }
        }
      }
    }
  }

  return {
    passed: !hardFail,
    needsReviewOnly: !hardFail && reviewOnly,
    referenceHex: bodyHex,
    outputHex: mainMeasuredHex,
    ...(oldBaseHex ? { oldBaseHex } : {}),
    ...(oldColorResidueRatio !== undefined ? { oldColorResidueRatio } : {}),
    distance: Math.round(mainDeltaE),
    deltaE00: mainDeltaE,
    textureRetentionRatio,
    protectedDriftDeltaE00: protectedDrift,
    regionChecks,
    issues,
  };
}

/**
 * 复色颜色精确校验（向后兼容接口）：优先做无白平衡变更区域对比，不再用全局灰度世界白平衡误判背景成浅青色。
 */
export async function checkRecolorColorMatch(
  reference: Buffer,
  output: Buffer,
  expectedMainHex?: string,
  threshold=RECOLOR_COLOR_DISTANCE_THRESHOLD,
  basePoseBuffer?: Buffer,
): Promise<RecolorColorCheck> {
  if (basePoseBuffer && expectedMainHex && isValidHex6(expectedMainHex)) {
    return checkRecolorWithRegionPlan({
      basePoseBuffer,
      outputBuffer: output,
      expectedMainHex,
    });
  }
  const [referenceColors, changedHex] = await Promise.all([
    expectedMainHex ? Promise.resolve(undefined) : extractStructuredColors(reference),
    basePoseBuffer ? extractChangedGarmentHex(basePoseBuffer, output) : Promise.resolve(undefined),
  ]);
  const referenceHex =
    expectedMainHex?.trim().toUpperCase() ||
    referenceColors?.primaryColor?.hex;
  const outputHexes = changedHex
    ? [changedHex]
    : (await extractStructuredColors(output)).colorVariants
        .slice(0, 8)
        .map((variant) => variant.hex);
  const match = resolveRecolorColorMatch(referenceHex, outputHexes,threshold);
  return {
    passed: match.passed,
    referenceHex,
    outputHex: match.outputHex,
    distance: Math.round(match.distance),
    issues: match.passed
      ? []
      : [
          `复色结果主色与当前唯一目标色偏差过大（目标 ${referenceHex}，结果 ${match.outputHex || "未找到"}，色差 ${Math.round(match.distance)}）`,
        ],
  };
}
