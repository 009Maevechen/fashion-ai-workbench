import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { resolveProductAnalysisModel } from "./ai/provider-settings";
import { localImage, toDataUrl } from "./ai/storage";
import { requestMultiVisionJson } from "./ai/vision-chat";
import { resizeToJpeg, rotateAndExtract, rotatedDimensions } from "./image-limits";
import type { BoundingBox, PartColorOverride, TargetColor } from "./db";
import {
  PART_RECOLOR_KEYS,
  PART_RECOLOR_PARTS,
  type PartRecolorKey,
} from "./part-recolor";
import {
  buildReferenceForegroundMask,
  decodeOriginalSrgbForSampling,
  sampleRegionFromDecodedImage,
} from "./recolor-pixel-sampler";
import {
  computeCalibratedRegionConfidence,
  makeSwatch,
  mergeDetectedRegionsWithExisting,
  planRegionsToPartOverrides,
  stableRegionId,
  type RecolorReferenceVersion,
  type RecolorRegionPlanItem,
  type RecolorVariantPlan,
  type RegionVisibility,
} from "./recolor-region-plan";
import { normalizeHexColor } from "./color-delta-e00";

const boxSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.01).max(1),
    height: z.number().min(0.01).max(1),
  })
  .optional();

const pointListSchema = z
  .array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }))
  .max(7)
  .optional();

const detectedDifferenceSchema = z.object({
  part: z.string().default("other"),
  bandOrStripeIndex: z.string().max(48).optional(),
  location: z.string().max(80).optional(),
  baseColorName: z.string().max(40).optional(),
  baseHex: z.string().optional(),
  colorName: z.string().max(40).default(""),
  hex: z.string().optional(),
  visibility: z.enum(["visible", "partial", "occluded"]).optional().default("visible"),
  isNarrowOrMotif: z.boolean().optional(),
  confidence: z.number().min(0).max(1).optional().default(0.75),
  refBox: boxSchema,
  refPoints: pointListSchema,
});

const responseSchema = z.object({
  sameGarment: z.boolean().optional().default(true),
  differences: z.array(detectedDifferenceSchema).default([]),
  unchanged: z.array(z.string()).optional().default([]),
  notes: z.array(z.string()).optional().default([]),
});

export type PartRecolorDetection = {
  parts: PartColorOverride[];
  regionPlan: RecolorVariantPlan;
  referenceVersion: RecolorReferenceVersion;
  unchanged: string[];
  notes: string[];
  sameGarment: boolean;
  model: string;
};

const partList = PART_RECOLOR_KEYS.map((key) => `${key}=${PART_RECOLOR_PARTS[key]}`).join("、");

type RawDetectionResult = {
  detectedItems: RecolorRegionPlanItem[];
  referenceVersion: RecolorReferenceVersion;
  unchanged: string[];
  notes: string[];
  sameGarment: boolean;
  model: string;
};

const detectionCache = new Map<
  string,
  { createdAt: number; result: RawDetectionResult }
>();
const DETECTION_CACHE_TTL_MS = 10 * 60 * 1000;

async function runRawVisionAndSampling(input: {
  baseImage: string;
  colorReferenceImage: string;
  cropRegion?: BoundingBox;
  sourceKind: "independent" | "crop" | "shared_box" | "shared";
  adjacentVariantHexes?: string[];
  hintColorName?: string;
}): Promise<RawDetectionResult> {
  const [baseBuffer, refBuffer] = await Promise.all([
    localImage(input.baseImage),
    localImage(input.colorReferenceImage),
  ]);
  const baseHash = createHash("sha256").update(baseBuffer).digest("hex").slice(0, 16);
  const refHash = createHash("sha256").update(refBuffer).digest("hex").slice(0, 16);
  const boxKey = input.cropRegion
    ? `${input.cropRegion.x.toFixed(3)},${input.cropRegion.y.toFixed(3)},${input.cropRegion.width.toFixed(3)},${input.cropRegion.height.toFixed(3)}`
    : "full";
  const cacheKey = `${baseHash}:${refHash}:${boxKey}:${input.hintColorName || ""}`;
  const cached = detectionCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < DETECTION_CACHE_TTL_MS) {
    return cached.result;
  }

  const runtime = await resolveProductAnalysisModel();
  const compactBase = toDataUrl(await resizeToJpeg(baseBuffer, 1280, 90), "image/jpeg");

  let referencePromptBuffer: Buffer = refBuffer;
  if (input.cropRegion && input.cropRegion.width > 0.02 && input.cropRegion.height > 0.02) {
    const { width, height } = await rotatedDimensions(refBuffer);
    const left = Math.max(0, Math.floor(input.cropRegion.x * width));
    const top = Math.max(0, Math.floor(input.cropRegion.y * height));
    const cropWidth = Math.max(16, Math.min(width - left, Math.ceil(input.cropRegion.width * width)));
    const cropHeight = Math.max(16, Math.min(height - top, Math.ceil(input.cropRegion.height * height)));
    referencePromptBuffer = await rotateAndExtract(refBuffer, { left, top, width: cropWidth, height: cropHeight }, 95);
  }
  const compactRef = toDataUrl(await resizeToJpeg(referencePromptBuffer, 1280, 90), "image/jpeg");

  const decodedRef = await decodeOriginalSrgbForSampling(refBuffer, input.cropRegion);
  const foregroundMask = buildReferenceForegroundMask(decodedRef, {
    hasSharedCropBorder: input.sourceKind === "shared_box" || input.sourceKind === "crop",
    adjacentVariantHexes: input.adjacentVariantHexes,
  });
  const refShortestSide = Math.min(decodedRef.originalWidth, decodedRef.originalHeight);

  const raw = await requestMultiVisionJson(
    runtime,
    [compactBase, compactRef],
    "你是严谨的电商服装配色与结构解构专家。第1张是底图（基准版型与原始配色），第2张是当前色款参考图。你要逐区域区分哪里变色、哪里保留底图，绝不把复杂提花拆成一整块纯色，并精确标出第2张图里各真实可见区域的归一化坐标框(0~1)，供后端程序从原始图像素精确取色。",
    `对比第1张（已确认底图）和第2张（当前目标色款实拍/裁图${input.hintColorName ? `，名称线索：${input.hintColorName}` : ""}）：
请只列出第2张相对第1张「颜色真正不同」的区域，并遵守以下严格规则：
1. 【只返回真正变色的区域；与底图同色的区域放进 unchanged】
   - 如果只有领口、袖口、下摆或条纹不同，衣身主体与提花图案一致，请将衣身与提花写入 unchanged，绝不把 body 放进 differences！
   - 如果衣身主体和局部提花都变了，必须把主体与各提花层分别拆开返回，绝对不能把整个提花带混成一个颜色！
2. 【复杂提花服装必须逐层拆分】（例如圣诞/费尔岛毛衣等）：
   - 分别识别：衣身主体(body)、领口(collar)、袖口(cuff)、下摆(hem)、门襟(placket)、包边(trim)、胸部提花底带(stripe/panel，bandOrStripeIndex 写“胸部提花带”)、下摆提花底带(“下摆提花带”)、袖子提花底带(“袖子提花带”)、以及各独立图案(print：如雪花、圣诞帽/帽檐/毛球、圣诞树、驯鹿、波浪纹、点状装饰，各自拆成独立条目！)。
3. 【禁止相邻衣物、衣架、吊牌、背景干扰】只标注第2张图中目标服装本身的真实可见位置（refBox 或 3~5 个 refPoints，归一化 0~1）。完全遮挡或看不清的部位写 visibility:"occluded" 或 "partial"，不要瞎猜。
4. 部位 key 只能用：${partList}。
5. 只返回标准 JSON：
{"sameGarment":true,"differences":[{"part":"body","bandOrStripeIndex":"","location":"衣身主体面料","baseColorName":"奶白色","baseHex":"#F3EFE6","colorName":"正红色","hex":"#9D101F","visibility":"visible","isNarrowOrMotif":false,"confidence":0.92,"refBox":{"x":0.35,"y":0.18,"width":0.3,"height":0.16},"refPoints":[{"x":0.42,"y":0.24},{"x":0.5,"y":0.26},{"x":0.58,"y":0.24}]}],"unchanged":["金色五金扣保持底图"],"notes":[]}`,
  );

  const parsed = responseSchema.parse(raw);
  const referenceVersion: RecolorReferenceVersion = {
    imagePath: input.colorReferenceImage,
    hash: refHash,
    width: decodedRef.originalWidth,
    height: decodedRef.originalHeight,
    sourceKind: input.sourceKind,
  };

  const detectedItems: RecolorRegionPlanItem[] = [];
  const seenIds = new Set<string>();

  for (let idx = 0; idx < parsed.differences.length; idx++) {
    const item = parsed.differences[idx];
    const part = (PART_RECOLOR_KEYS.includes(item.part as PartRecolorKey)
      ? item.part
      : "other") as PartRecolorKey;
    const regionId = stableRegionId(part, item.bandOrStripeIndex, item.location, idx);
    if (seenIds.has(regionId)) continue;
    seenIds.add(regionId);

    const visibility = item.visibility as RegionVisibility;
    const isNarrow =
      item.isNarrowOrMotif ??
      ["stripe", "collar", "cuff", "hem", "trim", "print"].includes(part);

    const sampled =
      visibility === "occluded"
        ? { validPixelCount: 0, clusterStdDev: 99, samplePoints: [], ambiguous: false }
        : sampleRegionFromDecodedImage(decodedRef, foregroundMask, {
            box: item.refBox,
            points: item.refPoints,
            isNarrowOrMotif: isNarrow,
            hintName: `${item.colorName} ${item.location || ""}`,
            expectedHintHex: normalizeHexColor(item.hex),
          });

    // 程序从原图提取到可靠有效像素时，用真实像素 HEX/Lab 覆盖 AI 估算 HEX；若像素不足则回退 AI 暂定色并标记需核对
    const hasReliablePixel = Boolean(sampled.hex && sampled.validPixelCount >= 8);
    const chosenHex = hasReliablePixel
      ? sampled.hex!
      : normalizeHexColor(item.hex) || undefined;
    const calibrated = computeCalibratedRegionConfidence({
      visibility,
      validPixelCount: sampled.validPixelCount,
      clusterStdDev: sampled.clusterStdDev,
      refShortestSide,
      aiConfidence: item.confidence,
      ambiguous: sampled.ambiguous,
    });

    const notes: string[] = [];
    if (calibrated.reviewReason) notes.push(calibrated.reviewReason);
    if (sampled.ambiguousReason && !notes.includes(sampled.ambiguousReason)) {
      notes.unshift(sampled.ambiguousReason);
    }

    detectedItems.push({
      regionId,
      part,
      ...(item.bandOrStripeIndex ? { bandOrStripeIndex: item.bandOrStripeIndex } : {}),
      ...(item.location ? { location: item.location } : {}),
      originalColor: makeSwatch(item.baseColorName || "底图原色", item.baseHex),
      targetColor: makeSwatch(item.colorName || chosenHex || "待确认", chosenHex),
      ...(item.refBox ? { sampleBox: item.refBox } : {}),
      ...(sampled.samplePoints.length ? { samplePoints: sampled.samplePoints } : {}),
      referenceVersion,
      colorSource: hasReliablePixel ? "pixel_sample" : "ai_estimate",
      confirmed: !calibrated.needsReview && calibrated.confidence >= 0.78,
      locked: false,
      enabled: visibility !== "occluded",
      visibility,
      evidenceQuality: calibrated.evidenceQuality,
      needsReview: calibrated.needsReview,
      ...(notes.length ? { reviewReason: notes.join("；") } : {}),
      confidence: calibrated.confidence,
      ...(sampled.candidateSwatches ? { candidateSwatches: sampled.candidateSwatches } : {}),
    });
  }

  const autoNotes = [...parsed.notes];
  if (refShortestSide > 0 && refShortestSide < 260) {
    autoNotes.push(
      `当前色款参考裁图尺寸偏小（${decodedRef.originalWidth}×${decodedRef.originalHeight}），细小图案颜色可能受像素模糊影响；如发现偏差，可补传单款高清实拍或直接点选纠正`,
    );
  }

  const output = {
    detectedItems,
    referenceVersion,
    unchanged: parsed.unchanged,
    notes: autoNotes,
    sameGarment: parsed.sameGarment,
    model: runtime.model,
  };
  detectionCache.set(cacheKey, { createdAt: Date.now(), result: output });
  return output;
}

/**
 * 对比“已确认底图”和“当前颜色款参考图”：
 * 视觉模型定位结构部位 → 程序从原图像素精准取样 → 保留用户已确认/锁定色 → 输出统一逐区域方案 + 兼容 overrides。
 */
export async function detectPartColorDifferences(input: {
  baseImage: string;
  colorReferenceImage: string;
  cropRegion?: BoundingBox;
  sourceKind?: "independent" | "crop" | "shared_box" | "shared";
  existingColor?: TargetColor;
  adjacentVariantHexes?: string[];
}): Promise<PartRecolorDetection> {
  const raw = await runRawVisionAndSampling({
    baseImage: input.baseImage,
    colorReferenceImage: input.colorReferenceImage,
    cropRegion: input.cropRegion,
    sourceKind: input.sourceKind || (input.cropRegion ? "shared_box" : "independent"),
    adjacentVariantHexes: input.adjacentVariantHexes,
    hintColorName: input.existingColor?.userConfirmedName || input.existingColor?.name,
  });

  const placeholderColor: TargetColor = input.existingColor || {
    id: "temp",
    name: "",
    status: "ready",
  };
  const regionPlan = mergeDetectedRegionsWithExisting(
    placeholderColor,
    raw.detectedItems,
    raw.referenceVersion,
    raw.unchanged,
  );
  const parts = planRegionsToPartOverrides(regionPlan.regions);

  return {
    parts,
    regionPlan,
    referenceVersion: raw.referenceVersion,
    unchanged: raw.unchanged,
    notes: raw.notes,
    sameGarment: raw.sameGarment,
    model: raw.model,
  };
}
