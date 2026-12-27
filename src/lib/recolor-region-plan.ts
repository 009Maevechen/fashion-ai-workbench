import type { BoundingBox, PartColorOverride, TargetColor } from "./db";
import type { PartRecolorKey } from "./part-recolor";
import { partRecolorLabel } from "./part-recolor";
import { hexToLab, isValidHex6, normalizeHexColor, type LabColor } from "./color-delta-e00";

export type RegionColorSource =
  | "manual_region"
  | "manual_main"
  | "pixel_sample"
  | "ai_estimate";

export type RegionVisibility = "visible" | "partial" | "occluded";

export type RegionEvidenceQuality =
  | "high"
  | "medium"
  | "low"
  | "occluded"
  | "insufficient";

export type RecolorRegionSwatch = {
  name: string;
  hex?: string;
  lab?: LabColor;
};

export type RecolorSamplePoint = {
  x: number;
  y: number;
  hex: string;
};

export type RecolorReferenceVersion = {
  imagePath: string;
  hash: string;
  width: number;
  height: number;
  sourceKind: "independent" | "crop" | "shared_box" | "shared";
};

export type PoseMaskSummary = {
  poseIndex: number;
  poseImage: string;
  maskPath?: string;
  maskHash?: string;
  areaRatio?: number;
  visible: boolean;
};

/**
 * 唯一有效的逐区域配色条目。
 * 优先级严格固定：人工锁定部位色 > 人工部位色 > 人工主体色(仅作用于body) > 实拍像素取色 > AI自动估色。
 */
export type RecolorRegionPlanItem = {
  /** 稳定的区域唯一ID（不以模糊位置文字做唯一定位）。 */
  regionId: string;
  part: PartRecolorKey;
  /** 部位组键，便于界面折叠同色重复部位（如 领口/袖口/下摆）。 */
  groupKey?: string;
  /** 所属图案或条纹编号（如 胸部提花底带#1 / 下摆雪人#2 / 袖子）。 */
  bandOrStripeIndex?: string;
  location?: string;
  originalColor: RecolorRegionSwatch;
  targetColor: RecolorRegionSwatch;
  /** 实际从原图取样的归一化坐标框及样点（3~7个有效中间调点）。 */
  sampleBox?: BoundingBox;
  samplePoints?: RecolorSamplePoint[];
  referenceVersion?: RecolorReferenceVersion;
  poseMasks?: Record<string, PoseMaskSummary>;
  colorSource: RegionColorSource;
  confirmed: boolean;
  locked: boolean;
  enabled: boolean;
  visibility: RegionVisibility;
  evidenceQuality: RegionEvidenceQuality;
  needsReview: boolean;
  reviewReason?: string;
  /** 综合可见度、有效像素数、簇稳定性、边界清晰度与AI判断的校准置信度 (0~1)。 */
  confidence: number;
  /** 相近色歧义候选（如 纯黑 vs 深藏青、米白 vs 浅杏）。 */
  candidateSwatches?: Array<{ hex: string; name: string }>;
};

export type RecolorExecutionMode =
  | "part_only"
  | "body_and_parts"
  | "uniform_body";

export type RecolorVariantPlan = {
  version: 2;
  colorId: string;
  mode: RecolorExecutionMode;
  referenceVersion?: RecolorReferenceVersion;
  detectedAt?: string;
  unchangedDescriptions?: string[];
  regions: RecolorRegionPlanItem[];
};

const PRIORITY_RANK: Record<RegionColorSource, number> = {
  manual_region: 4,
  manual_main: 3,
  pixel_sample: 2,
  ai_estimate: 1,
};

export function sourcePriorityRank(source: RegionColorSource, locked = false): number {
  return (locked ? 10 : 0) + PRIORITY_RANK[source];
}

export function makeSwatch(name: string, hex?: string): RecolorRegionSwatch {
  const normalizedHex = normalizeHexColor(hex) || undefined;
  return {
    name: name.trim() || normalizedHex || "未命名",
    ...(normalizedHex ? { hex: normalizedHex, lab: hexToLab(normalizedHex) } : {}),
  };
}

export function stableRegionId(
  part: PartRecolorKey,
  bandOrStripeIndex?: string,
  location?: string,
  fallbackIndex = 0,
): string {
  const raw = [part, bandOrStripeIndex, location]
    .map((v) => (v || "").trim().toLowerCase())
    .filter(Boolean)
    .join("_");
  if (!raw) return `${part}_${fallbackIndex + 1}`;
  // Deterministic ascii-safe slug + stable hash tail for CJK labels
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36);
  const ascii = raw.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
  return ascii ? `${part}_${ascii}_${suffix}` : `${part}_${suffix}`;
}

/**
 * 自动判定本轮复色执行模式（无需用户选择多余表单）：
 * - 不包含 body 时：仅局部改色（锁定主体面料与未选中部位）
 * - 同时包含 body 与非 body 部位时：主体按指定色 + 局部各自按对应配色（解除“主体不变”矛盾）
 * - 仅包含 body 时：整件主体统一换色
 */
export function deriveRecolorExecutionMode(
  regions: RecolorRegionPlanItem[],
): RecolorExecutionMode {
  const active = regions.filter((r) => r.enabled);
  const hasBody = active.some((r) => r.part === "body");
  const hasNonBody = active.some((r) => r.part !== "body");
  if (!hasBody && hasNonBody) return "part_only";
  if (hasBody && hasNonBody) return "body_and_parts";
  return "uniform_body";
}

/**
 * 计算综合校准置信度（严禁盲信 AI 自身返回的固定百分比）。
 */
export function computeCalibratedRegionConfidence(input: {
  visibility: RegionVisibility;
  validPixelCount: number;
  clusterStdDev: number;
  refShortestSide: number;
  aiConfidence: number;
  ambiguous?: boolean;
}): {
  confidence: number;
  evidenceQuality: RegionEvidenceQuality;
  needsReview: boolean;
  reviewReason?: string;
} {
  if (input.visibility === "occluded") {
    return {
      confidence: 0.25,
      evidenceQuality: "occluded",
      needsReview: true,
      reviewReason: "参考图中该部位被遮挡，仅作暂定预览，请人工核对或补图",
    };
  }
  const visScore = input.visibility === "visible" ? 1 : 0.72;
  const pixelScore =
    input.validPixelCount >= 80 ? 1 : input.validPixelCount >= 24 ? 0.78 : input.validPixelCount >= 8 ? 0.56 : 0.3;
  const stabilityScore =
    input.clusterStdDev <= 5 ? 1 : input.clusterStdDev <= 11 ? 0.85 : input.clusterStdDev <= 18 ? 0.65 : 0.45;
  const resScore =
    input.refShortestSide >= 420 ? 1 : input.refShortestSide >= 260 ? 0.82 : 0.6;
  const aiScore = Math.max(0.2, Math.min(1, input.aiConfidence));
  let score =
    visScore * 0.25 +
    pixelScore * 0.25 +
    stabilityScore * 0.2 +
    resScore * 0.15 +
    aiScore * 0.15;
  if (input.ambiguous) score = Math.min(score, 0.62);
  score = Number(Math.max(0.15, Math.min(0.98, score)).toFixed(2));

  let evidenceQuality: RegionEvidenceQuality = "high";
  const reasons: string[] = [];
  if (input.refShortestSide > 0 && input.refShortestSide < 260) {
    evidenceQuality = "low";
    reasons.push(`参考图尺寸偏小(${input.refShortestSide}px)`);
  }
  if (input.validPixelCount < 24) {
    evidenceQuality = "low";
    reasons.push("有效面料像素偏少");
  }
  if (input.clusterStdDev > 14) {
    if (evidenceQuality === "high") evidenceQuality = "medium";
    reasons.push("区域内色差波动偏大（可能混入相邻色或强反光）");
  }
  if (input.visibility === "partial") {
    if (evidenceQuality === "high") evidenceQuality = "medium";
    reasons.push("部位仅部分可见");
  }
  if (score < 0.72 && reasons.length === 0 && !input.ambiguous) {
    reasons.push("取样稳定度偏低");
  }
  const needsReview = Boolean(input.ambiguous) || score < 0.72 || evidenceQuality === "low";
  return {
    confidence: score,
    evidenceQuality,
    needsReview,
    ...(reasons.length ? { reviewReason: reasons.join("；") } : {}),
  };
}

/**
 * 合并自动检测到的新区域与已有区域，严格遵守：
 * - 用户已锁定 (`locked`) 或已人工部位设色 (`manual_region` + `confirmed`) 或明确取消 (`enabled=false` + `locked=true`) 的区域绝对保留，不被自动识别覆盖！
 * - 用户在色卡里人工指定的主体色 (`userConfirmedHex`) 仅作用于 `part === "body"`，不会覆盖条纹、提花、领口等独立区域！
 */
export function mergeDetectedRegionsWithExisting(
  color: Pick<TargetColor, "id" | "name" | "hex" | "baseHex" | "userConfirmedName" | "userConfirmedHex" | "regionPlan" | "partRecolor">,
  detected: RecolorRegionPlanItem[],
  referenceVersion?: RecolorReferenceVersion,
  unchangedDescriptions?: string[],
): RecolorVariantPlan {
  const existingById = new Map<string, RecolorRegionPlanItem>();
  for (const r of color.regionPlan?.regions || []) {
    existingById.set(r.regionId, r);
  }

  const manualMainHex = normalizeHexColor(color.userConfirmedHex || color.hex);
  const manualMainName = (color.userConfirmedName || color.name || "").trim();

  const merged: RecolorRegionPlanItem[] = [];
  const seenIds = new Set<string>();

  for (const item of detected) {
    seenIds.add(item.regionId);
    const prev = existingById.get(item.regionId);
    // 1. 保留用户锁定或人工修改确认的独立区域
    if (prev && (prev.locked || (prev.colorSource === "manual_region" && prev.confirmed))) {
      merged.push({
        ...item,
        targetColor: prev.targetColor,
        colorSource: prev.colorSource,
        confirmed: prev.confirmed,
        locked: prev.locked,
        enabled: prev.enabled,
        needsReview: false,
        reviewReason: undefined,
      });
      continue;
    }
    // 2. 如果是 body 且用户在色卡确认了主色，人工主色优先于像素采样和 AI 估色（但不碰其他局部！）
    if (item.part === "body" && isValidHex6(manualMainHex)) {
      const preservedDisabled = prev && !prev.enabled && prev.locked;
      merged.push({
        ...item,
        targetColor: makeSwatch(manualMainName || item.targetColor.name, manualMainHex),
        colorSource: "manual_main",
        confirmed: Boolean(color.userConfirmedHex),
        locked: prev?.locked ?? false,
        enabled: preservedDisabled ? false : true,
        needsReview: item.needsReview && !color.userConfirmedHex,
      });
      continue;
    }
    // 3. 若用户之前明确取消该部位并保留原色，也不被重新覆盖
    if (prev && prev.enabled === false) {
      merged.push({
        ...item,
        enabled: false,
        confirmed: prev.confirmed,
        locked: prev.locked,
      });
      continue;
    }
    merged.push(item);
  }

  // 保留纯手工追加的自定义区域（不在本次 AI 清单内但用户锁定/确认过的）
  for (const prev of color.regionPlan?.regions || []) {
    if (!seenIds.has(prev.regionId) && (prev.locked || prev.colorSource === "manual_region")) {
      merged.push(prev);
    }
  }

  return {
    version: 2,
    colorId: color.id,
    mode: deriveRecolorExecutionMode(merged),
    referenceVersion,
    detectedAt: new Date().toISOString(),
    unchangedDescriptions,
    regions: merged,
  };
}

/**
 * 将 `RecolorVariantPlan` 同步回 `PartColorOverride[]`（兼容现有 `partRecolor`、接口、质检与前端编辑器）。
 * 当只有 `body` 时不强行启用 partRecolor；包含多局部或局部不含主体时导出启用区域。
 */
export function planRegionsToPartOverrides(
  regions: RecolorRegionPlanItem[],
): PartColorOverride[] {
  return regions
    .filter((r) => r.enabled && (r.targetColor.hex || r.targetColor.name))
    .map((r) => ({
      part: r.part,
      ...(r.location || r.bandOrStripeIndex
        ? {
            location: [r.bandOrStripeIndex, r.location]
              .filter(Boolean)
              .join("·")
              .slice(0, 80),
          }
        : {}),
      colorName: r.targetColor.name,
      ...(r.targetColor.hex ? { hex: r.targetColor.hex } : {}),
      ...(r.originalColor.name ? { baseColorName: r.originalColor.name } : {}),
      ...(r.originalColor.hex ? { baseHex: r.originalColor.hex } : {}),
      confidence: r.confidence,
      source:
        r.colorSource === "manual_region" || r.colorSource === "manual_main"
          ? ("manual" as const)
          : ("ai" as const),
      confirmed: r.confirmed,
    }))
    .slice(0, 12);
}

/**
 * 从旧版 `TargetColor`（尚未运行 V2 识别的历史数据，例如 ZM11829 / R19589）惰性构建一份规范的 `RecolorVariantPlan`，
 * 同时修复“人工主色 vs AI 局部识别 body HEX 冲突”。
 */
export function ensureColorVariantPlan(color: TargetColor): RecolorVariantPlan {
  if (color.regionPlan?.regions?.length) {
    // 若用户更新了人工主体色，只同步 body，绝不覆盖条纹/提花等其他部位
    const manualMainHex = normalizeHexColor(color.userConfirmedHex || color.hex);
    const manualMainName = (color.userConfirmedName || color.name || "").trim();
    const updatedRegions = color.regionPlan.regions.map((region) => {
      if (
        region.part === "body" &&
        !region.locked &&
        region.colorSource !== "manual_region" &&
        isValidHex6(manualMainHex) &&
        region.targetColor.hex !== manualMainHex
      ) {
        return {
          ...region,
          targetColor: makeSwatch(manualMainName || region.targetColor.name, manualMainHex),
          colorSource: "manual_main" as const,
          confirmed: Boolean(color.userConfirmedHex),
          needsReview: false,
        };
      }
      return region;
    });
    return {
      ...color.regionPlan,
      mode: deriveRecolorExecutionMode(updatedRegions),
      regions: updatedRegions,
    };
  }

  const manualMainHex = normalizeHexColor(color.userConfirmedHex || color.hex || color.baseHex);
  const manualMainName = (color.userConfirmedName || color.name || "").trim();
  const regions: RecolorRegionPlanItem[] = [];

  if (color.partRecolor?.parts?.length) {
    color.partRecolor.parts.forEach((p, idx) => {
      const isBody = p.part === "body";
      const overrideWithMain = isBody && Boolean(color.userConfirmedHex) && isValidHex6(manualMainHex);
      const targetHex = overrideWithMain ? manualMainHex : normalizeHexColor(p.hex);
      const targetName = overrideWithMain ? manualMainName || p.colorName : p.colorName;
      regions.push({
        regionId: stableRegionId(p.part, undefined, p.location, idx),
        part: p.part,
        location: p.location,
        originalColor: makeSwatch(p.baseColorName || "底图原色", p.baseHex),
        targetColor: makeSwatch(targetName, targetHex || undefined),
        colorSource: overrideWithMain
          ? "manual_main"
          : p.source === "manual"
            ? "manual_region"
            : "ai_estimate",
        confirmed: overrideWithMain ? true : Boolean(p.confirmed),
        locked: false,
        enabled: true,
        visibility: "visible",
        evidenceQuality: "medium",
        needsReview: !(overrideWithMain || p.confirmed || p.confidence >= 0.72),
        confidence: overrideWithMain ? 1 : p.confidence,
      });
    });
  } else {
    if (isValidHex6(manualMainHex) || manualMainName) {
      regions.push({
        regionId: "body",
        part: "body",
        location: "衣身主体面料",
        originalColor: makeSwatch("底图原色", color.baseHex),
        targetColor: makeSwatch(manualMainName || manualMainHex, manualMainHex || undefined),
        colorSource: color.userConfirmedHex ? "manual_main" : "ai_estimate",
        confirmed: Boolean(color.userConfirmedHex),
        locked: false,
        enabled: true,
        visibility: "visible",
        evidenceQuality: color.cropImage || color.referenceImages?.length ? "medium" : "low",
        needsReview: !color.userConfirmedHex,
        confidence: color.userConfirmedHex ? 1 : 0.75,
      });
    }
    const refAnalysis = color.referenceRegionAnalysis;
    const activeRefPath =
      color.referenceImages?.find((r) => r.isPrimary)?.path ||
      color.referenceImages?.[0]?.path ||
      color.cropImage;
    const useObservedProfile = Boolean(
      refAnalysis &&
        (!activeRefPath || refAnalysis.image === activeRefPath) &&
        (refAnalysis.profile.trimColors?.length ||
          refAnalysis.profile.secondaryColors?.length ||
          refAnalysis.profile.printColors?.length),
    );
    const legacyRegions = useObservedProfile
      ? [
          ...(refAnalysis!.profile.trimColors || []),
          ...(refAnalysis!.profile.secondaryColors || []),
          ...(refAnalysis!.profile.printColors || []),
        ].map((entry) => ({
          part: entry.part,
          colorName: entry.colorName,
          hex: entry.hex,
          confidence: refAnalysis!.profile.confidence ?? 0.9,
        }))
      : color.colorRegions || [];
    legacyRegions.forEach((cr, idx) => {
      const hex = normalizeHexColor(cr.hex);
      regions.push({
        regionId: stableRegionId("panel", cr.part, cr.part, idx + 1),
        part: /条纹|stripe/i.test(cr.part)
          ? "stripe"
          : /领/i.test(cr.part)
            ? "collar"
            : /袖/i.test(cr.part)
              ? "cuff"
              : /摆|裤脚/i.test(cr.part)
                ? "hem"
                : /门襟/i.test(cr.part)
                  ? "placket"
                  : /包边|滚边|trim/i.test(cr.part)
                    ? "trim"
                    : /图案|印花|雪|鹿|圣诞/i.test(cr.part)
                      ? "print"
                      : "panel",
        location: cr.part,
        originalColor: makeSwatch("底图原色"),
        targetColor: makeSwatch(cr.colorName || hex || cr.part, hex || undefined),
        colorSource: "ai_estimate",
        confirmed: (cr.confidence ?? 0.8) >= 0.85,
        locked: false,
        enabled: true,
        visibility: "visible",
        evidenceQuality: "medium",
        needsReview: (cr.confidence ?? 0.7) < 0.72,
        confidence: cr.confidence ?? 0.75,
      });
    });
  }

  return {
    version: 2,
    colorId: color.id,
    mode: deriveRecolorExecutionMode(regions),
    regions,
  };
}

export type DisplayRegionGroup = {
  groupId: string;
  label: string;
  items: RecolorRegionPlanItem[];
  isGrouped: boolean;
  primaryItem: RecolorRegionPlanItem;
};

/**
 * 界面精简展示：当多个非主体饰边（如 领口、袖口、下摆）具有完全相同的原色与目标色时，
 * 合并显示为一组（例如「领口 · 袖口 · 下摆」），展开后仍可逐一单独调整、锁定或取消。
 */
export function groupRegionsForDisplay(
  regions: RecolorRegionPlanItem[],
): DisplayRegionGroup[] {
  const groups = new Map<string, RecolorRegionPlanItem[]>();
  const order: string[] = [];

  for (const item of regions) {
    const canMerge =
      item.enabled &&
      ["collar", "cuff", "hem", "trim"].includes(item.part) &&
      !item.needsReview;
    const signature = canMerge
      ? `trim:${item.originalColor.hex || item.originalColor.name}->${item.targetColor.hex || item.targetColor.name}:${item.confirmed ? 1 : 0}:${item.locked ? 1 : 0}`
      : `single:${item.regionId}`;
    if (!groups.has(signature)) {
      groups.set(signature, []);
      order.push(signature);
    }
    groups.get(signature)!.push(item);
  }

  return order.map((sig) => {
    const items = groups.get(sig)!;
    const isGrouped = items.length > 1;
    const label = isGrouped
      ? items
          .map((item) => item.location || partRecolorLabel(item.part))
          .join(" · ")
      : items[0].bandOrStripeIndex
        ? `${partRecolorLabel(items[0].part)}（${items[0].bandOrStripeIndex}${items[0].location ? ` · ${items[0].location}` : ""}）`
        : items[0].location || partRecolorLabel(items[0].part);
    return {
      groupId: sig,
      label,
      items,
      isGrouped,
      primaryItem: items[0],
    };
  });
}
