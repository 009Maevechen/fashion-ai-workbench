import { z } from "zod";
import type {
  NormalizedCropRegion,
  ProductAttributes,
  ProductDetailRegionType,
  ProductMissingDetail,
} from "@/lib/db";

const REGION_TYPES = [
  "frontView",
  "backView",
  "detail",
  "print",
  "buttons",
  "pockets",
  "neckline",
  "sleeve",
  "hem",
  "stitching",
  "fabric",
  "multiColor",
] as const;

const regionTypeSchema = z.enum(REGION_TYPES);

function finiteNumber(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseFloat(trimmed.replace(/%$/, ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * 视觉模型常把同一裁剪框写成 0~1、百分比、0~1000 或 x1/y1/x2/y2。
 * 这里只转换可无歧义验证的四元组；缺字段、负尺寸或越界框仍交给 Zod 拒绝，
 * 避免为了兼容格式而保存不可靠的细节位置。
 */
function normalizeBox(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const array = Array.isArray(value) ? value : undefined;
  let x = finiteNumber(array?.[0] ?? record.x ?? record.left ?? record.x1 ?? record.x_min ?? record.xmin);
  let y = finiteNumber(array?.[1] ?? record.y ?? record.top ?? record.y1 ?? record.y_min ?? record.ymin);
  let width = finiteNumber(array?.[2] ?? record.width ?? record.w);
  let height = finiteNumber(array?.[3] ?? record.height ?? record.h);
  const x2 = finiteNumber(record.x2 ?? record.right ?? record.x_max ?? record.xmax);
  const y2 = finiteNumber(record.y2 ?? record.bottom ?? record.y_max ?? record.ymax);
  if (width === undefined && x !== undefined && x2 !== undefined) width = x2 - x;
  if (height === undefined && y !== undefined && y2 !== undefined) height = y2 - y;
  if ([x, y, width, height].some((item) => item === undefined)) return value;

  const sourceValues = [x!, y!, width!, height!];
  const hasPercent = Object.values(record).some(
    (item) => typeof item === "string" && item.trim().endsWith("%"),
  );
  const max = Math.max(...sourceValues.map(Math.abs));
  const scale = hasPercent || max > 1 && max <= 100 ? 100 : max > 100 && max <= 1000 ? 1000 : 1;
  x = x! / scale;
  y = y! / scale;
  width = width! / scale;
  height = height! / scale;
  return { x, y, width, height };
}

const boxSchema = z.preprocess(normalizeBox, z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.01).max(1),
  height: z.number().min(0.01).max(1),
}).refine((box) => box.x + box.width <= 1.001 && box.y + box.height <= 1.001, {
  message: "裁剪框超出图片边界",
}));

// 模型偶尔会返回长句；截断可读文字，而不是让整次细节识别失败。
const shortLabel = z.string().trim().min(1).max(400).transform((value) => value.slice(0, 40));
const shortReason = z.string().trim().min(1).max(1000).transform((value) => value.slice(0, 200));

function booleanValue(value: unknown, fallback: boolean) {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  return fallback;
}

function normalizeRegion(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const type = record.type ?? record.regionType ?? record.region_type;
  return {
    ...record,
    type,
    label: record.label ?? record.name ?? (typeof type === "string" ? type : "未命名细节"),
    confidence: record.confidence ?? record.score ?? 0,
    boundingBox: record.boundingBox ?? record.bounding_box ?? record.bbox ?? record.box ?? record.coordinates,
    needsReview: booleanValue(record.needsReview ?? record.needs_review, true),
    reason: record.reason ?? record.description ?? "模型未提供判断说明",
    usableForGeneration: booleanValue(record.usableForGeneration ?? record.usable_for_generation, false),
    visibleEvidence: record.visibleEvidence ?? record.visible_evidence ?? record.evidence ?? "模型未提供可见依据",
    viewDirection: record.viewDirection ?? record.view_direction ?? "unknown",
    targetCoverage: record.targetCoverage ?? record.target_coverage ?? record.coverage ?? 0,
  };
}

const regionSchema = z.preprocess(normalizeRegion, z.object({
  type: regionTypeSchema,
  label: shortLabel,
  confidence: z.coerce.number().min(0).max(1),
  boundingBox: boxSchema,
  needsReview: z.boolean().default(false),
  reason: shortReason,
  usableForGeneration: z.boolean().default(false),
  visibleEvidence: shortReason.default("未说明可见依据"),
  viewDirection: z.enum(["front", "back", "side", "detail", "unknown"]).default("unknown"),
  targetCoverage: z.coerce.number().min(0).max(1).default(0),
}));

const missingSchema = z.object({
  type: regionTypeSchema,
  label: shortLabel,
  reason: shortReason,
});

const detectionSchema = z.object({
  // 不在原始模型输出上设置 16 条硬上限。多色拼图很容易被模型重复标注，
  // 解析后再按类型去重，最终自然收敛到工作台可用的 12 类素材。
  regions: z.array(z.unknown()).default([]),
  missing: z.array(z.unknown()).default([]),
});

export type NormalizedProductVisualDetection = {
  regions: Array<{
    type: ProductDetailRegionType;
    label: string;
    confidence: number;
    boundingBox: NormalizedCropRegion;
    needsReview: boolean;
    reason: string;
    usableForGeneration: boolean;
    visibleEvidence: string;
    viewDirection: "front" | "back" | "side" | "detail" | "unknown";
    targetCoverage: number;
  }>;
  missing: ProductMissingDetail[];
};

function regionQuality(region: z.infer<typeof regionSchema>) {
  const area = region.boundingBox.width * region.boundingBox.height;
  return region.confidence * 100 + (region.needsReview ? 0 : 5) + Math.min(area, 1) * 2;
}

export function parseProductVisualDetection(value: unknown): NormalizedProductVisualDetection {
  const parsed = detectionSchema.parse(value);
  const validRegions = parsed.regions.flatMap((item) => {
    const result = regionSchema.safeParse(item);
    return result.success ? [result.data] : [];
  });
  const validMissing = parsed.missing.flatMap((item) => {
    const result = missingSchema.safeParse(item);
    return result.success ? [result.data] : [];
  });
  const bestByType = new Map<(typeof REGION_TYPES)[number], (typeof validRegions)[number]>();

  for (const region of validRegions) {
    const existing = bestByType.get(region.type);
    if (!existing || regionQuality(region) > regionQuality(existing)) {
      bestByType.set(region.type, region);
    }
  }

  const regions = REGION_TYPES.flatMap((type) => {
    const region = bestByType.get(type);
    return region ? [{
      type: region.type,
      label: region.label,
      confidence: region.confidence,
      boundingBox: region.boundingBox,
      needsReview: region.needsReview,
      reason: region.reason,
      usableForGeneration: region.usableForGeneration,
      visibleEvidence: region.visibleEvidence,
      viewDirection: region.viewDirection,
      targetCoverage: region.targetCoverage,
    }] : [];
  });

  const detectedTypes = new Set(regions.map((region) => region.type));
  const missingByType = new Map<(typeof REGION_TYPES)[number], ProductMissingDetail>();
  for (const item of validMissing) {
    if (!detectedTypes.has(item.type) && !missingByType.has(item.type)) {
      missingByType.set(item.type, item);
    }
  }

  return {
    regions,
    missing: REGION_TYPES.flatMap((type) => {
      const item = missingByType.get(type);
      return item ? [item] : [];
    }),
  };
}

const DETAIL_TYPES = new Set<ProductDetailRegionType>([
  "detail", "print", "buttons", "pockets", "neckline", "sleeve", "hem", "stitching", "fabric",
]);
const DETAIL_SPECIFICITY: Partial<Record<ProductDetailRegionType, number>> = {
  detail: 0,
  fabric: 1,
  stitching: 2,
  print: 3,
  buttons: 4,
  pockets: 4,
  neckline: 4,
  sleeve: 4,
  hem: 4,
};

function overlapAgainstSmaller(
  first: NormalizedProductVisualDetection["regions"][number],
  second: NormalizedProductVisualDetection["regions"][number],
) {
  const a = first.boundingBox;
  const b = second.boundingBox;
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 ? intersection / smaller : 0;
}

function removeNearDuplicateSemanticCrops(
  regions: NormalizedProductVisualDetection["regions"],
) {
  const ranked = [...regions].sort((a, b) => {
    const aScore = a.confidence * 100 + a.targetCoverage * 10 + (DETAIL_SPECIFICITY[a.type] || 0);
    const bScore = b.confidence * 100 + b.targetCoverage * 10 + (DETAIL_SPECIFICITY[b.type] || 0);
    return bScore - aScore;
  });
  const kept: typeof regions = [];
  const rejected: ProductMissingDetail[] = [];
  for (const region of ranked) {
    const duplicate = kept.find((candidate) =>
      candidate.type !== region.type
      && DETAIL_TYPES.has(candidate.type)
      && DETAIL_TYPES.has(region.type)
      && overlapAgainstSmaller(candidate, region) >= 0.92,
    );
    if (duplicate) {
      rejected.push({
        type: region.type,
        label: region.label,
        reason: `自动质量审核未通过：该裁片与“${duplicate.label}”几乎完全重叠，不能把同一块普通画面同时冒充多个不同细节。`,
      });
    } else kept.push(region);
  }
  const order = new Map<ProductDetailRegionType, number>();
  REGION_TYPES.forEach((type, index) => order.set(type, index));
  kept.sort((a, b) => (order.get(a.type) || 0) - (order.get(b.type) || 0));
  return { kept, rejected };
}

function rejectionReason(region: NormalizedProductVisualDetection["regions"][number]) {
  const { width, height } = region.boundingBox;
  const area = width * height;
  if (!region.usableForGeneration) return "该裁图没有通过作图参考价值审核";
  if (region.confidence < 0.82) return `识别置信度仅 ${Math.round(region.confidence * 100)}%`;
  if (region.type === "frontView" && region.viewDirection !== "front") return "没有明确展示服装正面";
  if (region.type === "backView" && region.viewDirection !== "back") return "没有明确展示服装真实背面";
  if ((region.type === "frontView" || region.type === "backView")
    && (region.targetCoverage < 0.65 || width < 0.16 || height < 0.4 || area < 0.08)) {
    return "服装主体展示不完整，无法作为完整视图参考";
  }
  if (region.type === "multiColor" && (region.targetCoverage < 0.6 || width < 0.3 || area < 0.08)) {
    return "没有完整展示足够的配色对照";
  }
  if (DETAIL_TYPES.has(region.type)
    && (region.targetCoverage < 0.55 || width < 0.04 || height < 0.04 || area < 0.004 || area > 0.3)) {
    return "目标细节占比不足、范围过小或混入过多无关画面";
  }
  return "";
}

export function filterValuableProductVisualDetection(
  detection: NormalizedProductVisualDetection,
): NormalizedProductVisualDetection {
  const accepted: NormalizedProductVisualDetection["regions"] = [];
  const rejected: ProductMissingDetail[] = [];
  for (const region of detection.regions) {
    const reason = rejectionReason(region);
    if (!reason) accepted.push(region);
    else rejected.push({
      type: region.type,
      label: region.label,
      reason: `自动质量审核未通过：${reason}。${region.visibleEvidence}`,
    });
  }

  const deduplicated = removeNearDuplicateSemanticCrops(accepted);
  const acceptedTypes = new Set(deduplicated.kept.map((region) => region.type));
  const missing = new Map<ProductDetailRegionType, ProductMissingDetail>();
  for (const item of [...detection.missing, ...rejected, ...deduplicated.rejected]) {
    if (!acceptedTypes.has(item.type) && !missing.has(item.type)) missing.set(item.type, item);
  }
  return { regions: deduplicated.kept, missing: [...missing.values()] };
}

const ABSENCE_RULES: Array<{
  type: ProductDetailRegionType;
  label: string;
  attribute: keyof ProductAttributes;
  absent: (value: string) => boolean;
}> = [
  {
    type: "pockets",
    label: "口袋特写",
    attribute: "pocketDetails",
    absent: (value) => /^(无|0)|无口袋/.test(value.trim()),
  },
  {
    type: "buttons",
    label: "纽扣特写",
    attribute: "buttonCount",
    absent: (value) => /^(无|0)(颗|个|枚)?$/.test(value.trim()),
  },
  {
    type: "print",
    label: "印花特写",
    attribute: "printType",
    absent: (value) => /^(无印花|无|纯色)$/.test(value.trim()),
  },
];

/**
 * 商品资料已经明确确认某种结构不存在时，绝不能再用开叉、衣摆或噪点去
 * 填充对应细节卡片。这里只处理明确的“不存在”，不根据空值作推断。
 */
export function applyExplicitAbsenceRules(
  detection: NormalizedProductVisualDetection,
  attributes?: Partial<ProductAttributes>,
): NormalizedProductVisualDetection {
  if (!attributes) return detection;
  const absentTypes = new Map<ProductDetailRegionType, { label: string; reason: string }>();
  for (const rule of ABSENCE_RULES) {
    const value = attributes[rule.attribute];
    if (typeof value === "string" && value.trim() && rule.absent(value)) {
      absentTypes.set(rule.type, {
        label: rule.label,
        reason: `商品资料明确记录“${value.trim()}”，该结构不存在，无需生成或展示对应特写。`,
      });
    }
  }
  if (!absentTypes.size) return detection;

  const regions = detection.regions.filter((region) => !absentTypes.has(region.type));
  const missing = new Map<ProductDetailRegionType, ProductMissingDetail>();
  for (const item of detection.missing) {
    if (!absentTypes.has(item.type) && !missing.has(item.type)) missing.set(item.type, item);
  }
  for (const [type, item] of absentTypes) missing.set(type, { type, ...item });
  return { regions, missing: [...missing.values()] };
}
