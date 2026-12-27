import {
  encodeLosslessRgbaPng,
  normalizeAndValidateMask,
  normalizeImageToRgba,
} from "./external-repair";
import {
  RECOLOR_ZONES,
  RECOLOR_ZONE_KEYS,
  isBodyZone,
  normalizeHex6,
  sourceKindLabel,
  type CalibratedVariantPalette,
  type PoseAcceptanceCheck,
  type PoseZoneOverride,
  type RecolorAcceptanceReport,
  type RecolorZoneKey,
  type ZoneCrossPoseCheck,
  type ZoneSamplePoint,
  type ZoneTargetColorCheck,
  type ZoneTargetColorSpec,
  type ZoneTextureCheck,
} from "./recolor-calibration-types";
import type { TargetColor } from "./db";

export {
  RECOLOR_ZONES,
  RECOLOR_ZONE_KEYS,
  isBodyZone,
  normalizeHex6,
  sourceKindLabel,
  zoneLabel,
  type CalibratedVariantPalette,
  type PoseAcceptanceCheck,
  type PoseCalibrationState,
  type PoseZoneOverride,
  type RecolorAcceptanceReport,
  type RecolorZoneKey,
  type ZoneColorSourceKind,
  type ZoneColorStatus,
  type ZoneCrossPoseCheck,
  type ZoneSamplePoint,
  type ZoneTargetColorCheck,
  type ZoneTargetColorSpec,
  type ZoneTextureCheck,
} from "./recolor-calibration-types";

// ── sRGB ↔ CIE Lab (D65) 精确转换 ─────────────────────────────────────────────

export type Lab = { L: number; a: number; b: number };
export type Rgb = { r: number; g: number; b: number };

export function hexToRgb(hex: string): Rgb {
  const clean = normalizeHex6(hex, "#808080").slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((c) => c.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const v =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

export function rgbToLab(r: number, g: number, b: number): Lab {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175) / 1.0;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const f = (t: number) =>
    t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

export function labToRgb(L: number, a: number, b: number): Rgb {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const inv = (t: number) =>
    t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787;
  const x = inv(fx) * 0.95047;
  const y = inv(fy) * 1.0;
  const z = inv(fz) * 1.08883;
  const rl = x * 3.2404542 + y * -1.5371385 + z * -0.4985314;
  const gl = x * -0.969266 + y * 1.8760108 + z * 0.041556;
  const bl = x * 0.0556434 + y * -0.2040259 + z * 1.0572252;
  return {
    r: linearToSrgb(rl),
    g: linearToSrgb(gl),
    b: linearToSrgb(bl),
  };
}

export function hexToLab(hex: string): Lab {
  const { r, g, b } = hexToRgb(hex);
  return rgbToLab(r, g, b);
}

export function deltaELab(lab1: Lab, lab2: Lab): number {
  return Math.hypot(lab1.L - lab2.L, lab1.a - lab2.a, lab1.b - lab2.b);
}

export function applyZoneLabAdjustments(
  baseHex: string,
  adjust: { luminanceShift?: number; saturationShift?: number; hueShift?: number },
): Lab {
  const lab = hexToLab(baseHex);
  const dL = adjust.luminanceShift || 0;
  const dSat = adjust.saturationShift || 0;
  const dHueDeg = adjust.hueShift || 0;

  const C = Math.hypot(lab.a, lab.b);
  const h = Math.atan2(lab.b, lab.a) + (dHueDeg * Math.PI) / 180;
  const nextC = Math.max(0, C * (1 + dSat / 100));
  return {
    L: Math.max(4, Math.min(96, lab.L + dL)),
    a: Math.cos(h) * nextC,
    b: Math.sin(h) * nextC,
  };
}

// ── 易混色检测与初始多部位目标色构建 ──────────────────────────────────────────

export function detectZoneColorAmbiguity(
  hex: string,
  colorName?: string,
): string | undefined {
  const lab = hexToLab(hex);
  const name = (colorName || "").trim();

  // 米白 vs 浅卡其 / 浅杏：高明度偏暖区间极易受灯光白平衡混淆
  if (
    lab.L >= 70 &&
    lab.L <= 93 &&
    lab.b >= 3.5 &&
    lab.b <= 21 &&
    lab.a >= -4 &&
    lab.a <= 8
  ) {
    return "米白与浅卡其/浅杏在灯光下容易混淆，已标记待确认，请对照标准色卡或实拍确认";
  }

  // 藏蓝 vs 黑色：低明度微冷区极易在暗部混淆
  if (
    lab.L <= 30 &&
    lab.b >= -30 &&
    lab.b <= 3 &&
    lab.a >= -8 &&
    lab.a <= 14
  ) {
    if (name.includes("蓝") || name.includes("黑") || lab.b < -1.5) {
      return "藏蓝与黑色明度接近，已标记待确认，请对照实拍或手动取色确认";
    }
  }
  return undefined;
}

function findRegionHex(
  color: TargetColor,
  patterns: RegExp[],
): { hex?: string; name?: string } {
  for (const region of color.colorRegions || []) {
    const part = region.part || "";
    if (patterns.some((p) => p.test(part)) && region.hex) {
      return { hex: normalizeHex6(region.hex), name: region.colorName };
    }
  }
  return {};
}

export function buildInitialCalibratedPalette(
  color: TargetColor,
  confirmedPoseUrls: string[] = [],
): CalibratedVariantPalette {
  const existing = color.calibratedPalette;
  const mainHex = normalizeHex6(
    color.userConfirmedHex || color.hex || color.baseHex,
    "#DCDAD1",
  );
  const mainName = (color.userConfirmedName || color.name || "目标色").trim();
  const mainLocked = Boolean(color.userConfirmedHex || color.manualReviewConfirmed);

  const stripeFromRegion = findRegionHex(color, [/胸.*条纹|条纹/]);
  const necklineFromRegion = findRegionHex(color, [/领口|领/]);
  const placketFromRegion = findRegionHex(color, [/门襟/]);
  const hemFromRegion = findRegionHex(color, [/裤脚|下摆/]);

  const fallbackStripeHex = normalizeHex6(
    color.sampledStripe?.hex ||
      stripeFromRegion.hex ||
      color.trimHex ||
      (hexToLab(mainHex).L > 68 ? "#1E222B" : "#F3F2EE"),
  );
  const fallbackStripeName =
    color.sampledStripe?.name ||
    stripeFromRegion.name ||
    color.trimColorName ||
    (hexToLab(fallbackStripeHex).L < 35 ? "深色条纹" : "浅色条纹");

  const defaultHexFor = (zone: RecolorZoneKey): { hex: string; name: string } => {
    if (zone === "top_body" || zone === "bottom_body") {
      return { hex: mainHex, name: mainName };
    }
    if (zone === "chest_stripe") {
      return {
        hex: stripeFromRegion.hex || fallbackStripeHex,
        name: stripeFromRegion.name || fallbackStripeName,
      };
    }
    if (zone === "neckline_trim") {
      return {
        hex: necklineFromRegion.hex || fallbackStripeHex,
        name: necklineFromRegion.name || fallbackStripeName,
      };
    }
    if (zone === "placket") {
      return {
        hex: placketFromRegion.hex || fallbackStripeHex,
        name: placketFromRegion.name || fallbackStripeName,
      };
    }
    return {
      hex: hemFromRegion.hex || fallbackStripeHex,
      name: hemFromRegion.name || fallbackStripeName,
    };
  };

  const zones = {} as Record<RecolorZoneKey, ZoneTargetColorSpec>;
  for (const zone of RECOLOR_ZONE_KEYS) {
    const prev = existing?.zones?.[zone];
    if (prev && prev.manualLocked) {
      zones[zone] = prev;
      continue;
    }
    const def = defaultHexFor(zone);
    const ambiguityWarning = detectZoneColorAmbiguity(def.hex, def.name);
    const locked = mainLocked && isBodyZone(zone);
    const sourceKind = locked
      ? "manual_confirmed"
      : existing?.referenceStandardKind === "color_card"
        ? "color_card"
        : "hanging_photo_estimate";
    zones[zone] = {
      zone,
      label: RECOLOR_ZONES[zone],
      targetHex: prev?.targetHex || def.hex,
      estimatedHex: def.hex,
      colorName: prev?.colorName || def.name,
      sourceKind: prev?.sourceKind || sourceKind,
      sourceLabel: prev?.sourceLabel || sourceKindLabel(sourceKind),
      status:
        prev?.status ||
        (locked ? "confirmed" : ambiguityWarning ? "needs_confirm" : "needs_confirm"),
      ambiguityWarning,
      samplePoints: prev?.samplePoints,
      luminanceShift: prev?.luminanceShift ?? 0,
      saturationShift: prev?.saturationShift ?? 0,
      hueShift: prev?.hueShift ?? 0,
      manualLocked: prev?.manualLocked ?? locked,
      inferredFrom: prev?.inferredFrom,
    };
  }

  const poses: Record<number, CalibratedVariantPalette["poses"][number]> = {
    ...(existing?.poses || {}),
  };
  confirmedPoseUrls.forEach((url, idx) => {
    const slot = idx + 1;
    if (!url) return;
    if (!poses[slot] || poses[slot].baseUrl !== url) {
      poses[slot] = {
        slot,
        baseUrl: url,
        zoneMasks: poses[slot]?.baseUrl === url ? poses[slot].zoneMasks : {},
        protectMaskUrl:
          poses[slot]?.baseUrl === url ? poses[slot].protectMaskUrl : undefined,
        zoneOverrides: poses[slot]?.zoneOverrides || {},
      };
    }
  });

  return {
    referenceStandardKind:
      existing?.referenceStandardKind || "hanging_photo_estimate",
    referenceSignature: existing?.referenceSignature,
    zones,
    poses,
    calibrationSlot: existing?.calibrationSlot || 1,
    lockedAt: existing?.lockedAt,
    lastAcceptance: existing?.lastAcceptance,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 重新估色时保留人工已锁定的部位目标色，只更新未锁定的部位。
 */
export function mergeReestimatedZoneSpecs(
  current: Record<RecolorZoneKey, ZoneTargetColorSpec>,
  estimates: Partial<
    Record<
      RecolorZoneKey,
      {
        hex: string;
        colorName?: string;
        samplePoints?: ZoneSamplePoint[];
        sourceKind?: ZoneTargetColorSpec["sourceKind"];
      }
    >
  >,
): Record<RecolorZoneKey, ZoneTargetColorSpec> {
  const next = { ...current };
  for (const zone of RECOLOR_ZONE_KEYS) {
    const est = estimates[zone];
    if (!est) continue;
    const prev = current[zone];
    const hex = normalizeHex6(est.hex, prev?.targetHex || "#DCDAD1");
    if (prev?.manualLocked) {
      // 保留人工确认锁定值，仅记录最新预估值作参考
      next[zone] = {
        ...prev,
        estimatedHex: hex,
        samplePoints: est.samplePoints || prev.samplePoints,
      };
      continue;
    }
    const ambiguityWarning = detectZoneColorAmbiguity(
      hex,
      est.colorName || prev?.colorName,
    );
    const sourceKind = est.sourceKind || "hanging_photo_estimate";
    next[zone] = {
      ...prev,
      zone,
      label: RECOLOR_ZONES[zone],
      targetHex: hex,
      estimatedHex: hex,
      colorName: est.colorName || prev?.colorName || hex,
      sourceKind,
      sourceLabel: sourceKindLabel(sourceKind),
      status:
        sourceKind === "color_card" && !ambiguityWarning
          ? "confirmed"
          : "needs_confirm",
      ambiguityWarning,
      samplePoints: est.samplePoints,
      luminanceShift: prev?.luminanceShift ?? 0,
      saturationShift: prev?.saturationShift ?? 0,
      hueShift: prev?.hueShift ?? 0,
      manualLocked: false,
    };
  }
  return next;
}

// ── 多点中间调实拍取样（避开高光、重阴影与边缘） ─────────────────────────────────

export async function sampleReferenceMidtoneAtPoints(input: {
  referenceBuffer: Buffer;
  cropRegion?: { x: number; y: number; width: number; height: number };
  points: Array<{ x: number; y: number }>;
  patchRadius?: number;
}): Promise<{ hex: string; samplePoints: ZoneSamplePoint[]; lab: Lab }> {
  const decoded = await normalizeImageToRgba(input.referenceBuffer, "色款参考图");
  const crop = input.cropRegion || { x: 0, y: 0, width: 1, height: 1 };
  const rx = Math.max(0, Math.floor(crop.x * decoded.width));
  const ry = Math.max(0, Math.floor(crop.y * decoded.height));
  const rw = Math.max(8, Math.min(decoded.width - rx, Math.round(crop.width * decoded.width)));
  const rh = Math.max(8, Math.min(decoded.height - ry, Math.round(crop.height * decoded.height)));
  const radius = Math.max(2, Math.min(14, input.patchRadius ?? 5));

  const allSamples: Array<{ r: number; g: number; b: number; L: number }> = [];
  const samplePoints: ZoneSamplePoint[] = [];

  for (const pt of input.points) {
    const cx = Math.max(rx, Math.min(rx + rw - 1, Math.round(rx + pt.x * rw)));
    const cy = Math.max(ry, Math.min(ry + rh - 1, Math.round(ry + pt.y * rh)));
    const local: Array<{ r: number; g: number; b: number; L: number }> = [];

    for (let dy = -radius; dy <= radius; dy++) {
      const y = cy + dy;
      if (y < ry || y >= ry + rh) continue;
      for (let dx = -radius; dx <= radius; dx++) {
        const x = cx + dx;
        if (x < rx || x >= rx + rw) continue;
        const o = (y * decoded.width + x) * 4;
        if (decoded.data[o + 3] < 200) continue;
        const r = decoded.data[o];
        const g = decoded.data[o + 1];
        const b = decoded.data[o + 2];
        const lab = rgbToLab(r, g, b);
        local.push({ r, g, b, L: lab.L });
      }
    }

    if (!local.length) continue;
    local.sort((a, b) => a.L - b.L);
    // 取 25%..75% 中间调，避开强反光和重阴影
    const lo = Math.floor(local.length * 0.25);
    const hi = Math.max(lo + 1, Math.ceil(local.length * 0.75));
    const midSlice = local.slice(lo, hi);
    const mid = midSlice[Math.floor(midSlice.length / 2)];
    samplePoints.push({
      x: (cx - rx) / rw,
      y: (cy - ry) / rh,
      hex: rgbToHex(mid.r, mid.g, mid.b),
    });
    for (const s of midSlice) allSamples.push(s);
  }

  if (!allSamples.length) {
    throw new Error("所选区域缺少有效不透明面料像素，请重新取色");
  }
  allSamples.sort((a, b) => a.L - b.L);
  const lo = Math.floor(allSamples.length * 0.2);
  const hi = Math.max(lo + 1, Math.ceil(allSamples.length * 0.8));
  const core = allSamples.slice(lo, hi);
  const rs = core.map((s) => s.r).sort((a, b) => a - b);
  const gs = core.map((s) => s.g).sort((a, b) => a - b);
  const bs = core.map((s) => s.b).sort((a, b) => a - b);
  const m = Math.floor(core.length / 2);
  const hex = rgbToHex(rs[m], gs[m], bs[m]);
  return { hex, samplePoints, lab: hexToLab(hex) };
}

export function computeReferenceSignature(
  referenceUrl: string | undefined,
  cropRegion?: { x: number; y: number; width: number; height: number },
): string {
  const url = (referenceUrl || "").trim();
  if (!cropRegion) return `url:${url}`;
  return `url:${url}|crop:${cropRegion.x.toFixed(4)},${cropRegion.y.toFixed(4)},${cropRegion.width.toFixed(4)},${cropRegion.height.toFixed(4)}`;
}

/**
 * 批量提交门禁：单张预览允许使用暂定推测色，但批量应用前必须先人工确认暂定色。
 */
export function provisionalZonesBlockingBatch(
  zones: Record<RecolorZoneKey, ZoneTargetColorSpec>,
): ZoneTargetColorSpec[] {
  return RECOLOR_ZONE_KEYS.map((k) => zones[k]).filter(
    (spec) => spec && spec.status === "provisional" && !spec.manualLocked,
  );
}

/**
 * 从当前色款的主参考图或叠挂合照框选区内，自动分 6 大部位提取多点面料中间调：
 * - 避开顶部衣架、底部地面与左右边缘混色
 * - 区分主体色簇与对比条纹/包边色簇
 * - 计算多点离散度（sampleSpreadDeltaE），离散度高或易混色仅标对应部位待核对
 * - 遮挡部位若有同款可见对比部位证据则标为 provisional（暂定推测），否则标待核对
 */
export async function autoSampleVariantZonesFromReference(input: {
  referenceBuffer: Buffer;
  cropRegion?: { x: number; y: number; width: number; height: number };
  currentZones: Record<RecolorZoneKey, ZoneTargetColorSpec>;
  sourceKind?: ZoneTargetColorSpec["sourceKind"];
}): Promise<{
  zones: Record<RecolorZoneKey, ZoneTargetColorSpec>;
  sampledZones: RecolorZoneKey[];
}> {
  const decoded = await normalizeImageToRgba(input.referenceBuffer, "色款参考图");
  const crop = input.cropRegion || { x: 0, y: 0, width: 1, height: 1 };
  const rx = Math.max(0, Math.floor(crop.x * decoded.width));
  const ry = Math.max(0, Math.floor(crop.y * decoded.height));
  const rw = Math.max(
    12,
    Math.min(decoded.width - rx, Math.round(crop.width * decoded.width)),
  );
  const rh = Math.max(
    12,
    Math.min(decoded.height - ry, Math.round(crop.height * decoded.height)),
  );

  // 安全内缩：避开顶部衣架 (14%)、底部边缘 (4%) 及左右相邻衣服边缘混色 (12%)
  const safeX0 = rx + Math.round(rw * 0.12);
  const safeX1 = rx + Math.round(rw * 0.88);
  const safeY0 = ry + Math.round(rh * 0.14);
  const safeY1 = ry + Math.round(rh * 0.96);

  type PxSample = { x: number; y: number; r: number; g: number; b: number; lab: Lab };
  const interior: PxSample[] = [];
  const stepX = Math.max(1, Math.round((safeX1 - safeX0) / 48));
  const stepY = Math.max(1, Math.round((safeY1 - safeY0) / 72));

  for (let y = safeY0; y < safeY1; y += stepY) {
    for (let x = safeX0; x < safeX1; x += stepX) {
      const o = (y * decoded.width + x) * 4;
      if (decoded.data[o + 3] < 220) continue;
      const r = decoded.data[o];
      const g = decoded.data[o + 1];
      const b = decoded.data[o + 2];
      const lab = rgbToLab(r, g, b);
      // 排除强反光过曝和极端黑洞
      if (lab.L > 97 || lab.L < 3) continue;
      interior.push({
        x: (x - rx) / rw,
        y: (y - ry) / rh,
        r,
        g,
        b,
        lab,
      });
    }
  }

  if (interior.length < 16) {
    return { zones: input.currentZones, sampledZones: [] };
  }

  // 先用下身/中段大面积面料估测主体色簇（避开胸前条纹密集区）
  const lowerBodyPool = interior.filter((p) => p.y >= 0.56 && p.y <= 0.85);
  const bodyPool = lowerBodyPool.length >= 12 ? lowerBodyPool : interior;
  const sortedL = [...bodyPool].sort((a, b) => a.lab.L - b.lab.L);
  const bodySeed = sortedL[Math.floor(sortedL.length * 0.5)].lab;

  const isNearBody = (lab: Lab) => deltaELab(lab, bodySeed) < 22;
  const contrastPool = interior.filter((p) => deltaELab(p.lab, bodySeed) >= 24);

  const summarizeBand = (
    pool: PxSample[],
  ): { hex: string; points: ZoneSamplePoint[]; spread: number } | null => {
    if (pool.length < 4) return null;
    const sorted = [...pool].sort((a, b) => a.lab.L - b.lab.L);
    const lo = Math.floor(sorted.length * 0.25);
    const hi = Math.max(lo + 1, Math.ceil(sorted.length * 0.75));
    const mid = sorted.slice(lo, hi);
    const rs = mid.map((s) => s.r).sort((a, b) => a - b);
    const gs = mid.map((s) => s.g).sort((a, b) => a - b);
    const bs = mid.map((s) => s.b).sort((a, b) => a - b);
    const m = Math.floor(mid.length / 2);
    const hex = rgbToHex(rs[m], gs[m], bs[m]);
    const medLab = hexToLab(hex);

    // 挑选最多 4 个分布均匀的中间调样点用于界面标注
    const picks: ZoneSamplePoint[] = [];
    const pickCount = Math.min(4, mid.length);
    for (let i = 0; i < pickCount; i++) {
      const idx = Math.floor((i * (mid.length - 1)) / Math.max(1, pickCount - 1));
      const p = mid[idx];
      picks.push({
        x: Number(p.x.toFixed(3)),
        y: Number(p.y.toFixed(3)),
        hex: rgbToHex(p.r, p.g, p.b),
      });
    }
    const spread = Math.max(
      ...picks.map((pt) => deltaELab(medLab, hexToLab(pt.hex))),
    );
    return { hex, points: picks, spread: Number(spread.toFixed(1)) };
  };

  const topBody = summarizeBand(
    interior.filter((p) => p.y >= 0.2 && p.y <= 0.54 && isNearBody(p.lab)),
  );
  const bottomBody = summarizeBand(
    interior.filter((p) => p.y >= 0.56 && p.y <= 0.86 && isNearBody(p.lab)),
  );
  const chestStripe = summarizeBand(
    contrastPool.filter((p) => p.y >= 0.24 && p.y <= 0.54),
  );
  const necklineTrim = summarizeBand(
    contrastPool.filter((p) => p.y >= 0.14 && p.y <= 0.27),
  );
  const placket = summarizeBand(
    contrastPool.filter(
      (p) => p.y >= 0.24 && p.y <= 0.54 && p.x >= 0.36 && p.x <= 0.64,
    ),
  );
  const hemStripe = summarizeBand(
    contrastPool.filter((p) => p.y >= 0.84 && p.y <= 0.96),
  );

  const visibleContrastFallback =
    chestStripe || hemStripe || necklineTrim || placket;

  const bandMap: Record<
    RecolorZoneKey,
    { hex: string; points: ZoneSamplePoint[]; spread: number } | null
  > = {
    top_body: topBody || bottomBody,
    bottom_body: bottomBody || topBody,
    chest_stripe: chestStripe,
    neckline_trim: necklineTrim,
    placket,
    hem_stripe: hemStripe,
  };

  const next = { ...input.currentZones };
  const sampledZones: RecolorZoneKey[] = [];
  const sourceKind = input.sourceKind || "hanging_photo_estimate";

  for (const zone of RECOLOR_ZONE_KEYS) {
    const prev = input.currentZones[zone];
    const direct = bandMap[zone];

    if (prev?.manualLocked) {
      // 重新识别必须严格保留人工确认值，仅更新预估值与取样点供参考
      next[zone] = {
        ...prev,
        estimatedHex: direct?.hex || prev.estimatedHex,
        samplePoints: direct?.points || prev.samplePoints,
      };
      continue;
    }

    if (direct) {
      sampledZones.push(zone);
      const ambiguity = detectZoneColorAmbiguity(direct.hex, prev?.colorName);
      const spreadWarn =
        direct.spread > 12
          ? `多点取样色差偏大（ΔE ${direct.spread}），请核对或手动取色`
          : undefined;
      const warn = spreadWarn || ambiguity;
      next[zone] = {
        ...prev,
        zone,
        label: RECOLOR_ZONES[zone],
        targetHex: direct.hex,
        estimatedHex: direct.hex,
        sourceKind,
        sourceLabel: sourceKindLabel(sourceKind),
        samplePoints: direct.points,
        sampleSpreadDeltaE: direct.spread,
        ambiguityWarning: warn,
        status:
          sourceKind === "color_card" && !warn ? "confirmed" : "needs_confirm",
        manualLocked: false,
      };
    } else if (!isBodyZone(zone) && visibleContrastFallback) {
      // 叠挂遮挡部位：有同款其他可见条纹证据时标记暂定推测色（可供单张预览，批量需人工确认）
      next[zone] = {
        ...prev,
        zone,
        label: RECOLOR_ZONES[zone],
        targetHex: visibleContrastFallback.hex,
        estimatedHex: visibleContrastFallback.hex,
        sourceKind: "inferred_same_variant",
        sourceLabel: sourceKindLabel("inferred_same_variant"),
        inferredFrom: "同款可见条纹暂定推测（该部位在合照中被部分遮挡）",
        ambiguityWarning:
          "该部位在实拍中部分遮挡，已按同款可见条纹暂定配色；可用于单张预览，批量生成前请确认",
        status: "provisional",
        manualLocked: false,
      };
    }
  }

  return { zones: next, sampledZones };
}

// ── 自动分区蒙版识别（保留原条纹数量/间距/宽度，扣除皮肤、背景、包、纽扣） ───────────

export async function autoDetectGarmentZoneMasks(input: {
  baseBuffer: Buffer;
  sourceBodyHintHex?: string;
  sourceStripeHintHex?: string;
}): Promise<{
  width: number;
  height: number;
  masks: Partial<Record<RecolorZoneKey, Buffer>>;
  pixelCounts: Partial<Record<RecolorZoneKey, number>>;
}> {
  const base = await normalizeImageToRgba(input.baseBuffer, "姿势底图");
  const { width, height, data } = base;
  const total = width * height;

  // 在中心服饰区域自动估测主体色（默认偏向当前服装主体，如酒红）
  let bodyLab: Lab;
  if (input.sourceBodyHintHex) {
    bodyLab = hexToLab(input.sourceBodyHintHex);
  } else {
    // 扫描中心 32%..68% X, 20%..75% Y 的高饱和面料像素作为主色锚点
    const samples: Lab[] = [];
    const step = Math.max(2, Math.round(Math.min(width, height) / 180));
    for (let y = Math.round(height * 0.2); y < Math.round(height * 0.75); y += step) {
      for (let x = Math.round(width * 0.32); x < Math.round(width * 0.68); x += step) {
        const o = (y * width + x) * 4;
        const lab = rgbToLab(data[o], data[o + 1], data[o + 2]);
        const C = Math.hypot(lab.a, lab.b);
        // 排除肤色（暖黄中等饱和）、灰白背景、纯黑头发
        const isSkin = lab.L > 48 && lab.L < 86 && lab.a > 5 && lab.a < 26 && lab.b > 8 && lab.b < 32;
        if (!isSkin && C > 14 && lab.L > 12 && lab.L < 82) {
          samples.push(lab);
        }
      }
    }
    if (samples.length >= 10) {
      const Ls = samples.map((s) => s.L).sort((a, b) => a - b);
      const As = samples.map((s) => s.a).sort((a, b) => a - b);
      const Bs = samples.map((s) => s.b).sort((a, b) => a - b);
      const m = Math.floor(samples.length / 2);
      bodyLab = { L: Ls[m], a: As[m], b: Bs[m] };
    } else {
      bodyLab = hexToLab("#6B2538");
    }
  }

  const stripeLab = input.sourceStripeHintHex
    ? hexToLab(input.sourceStripeHintHex)
    : { L: 86, a: 0, b: 3 };

  const bodyMask = new Uint8Array(total);
  const bodySeed = new Uint8Array(total);
  const stripeCand = new Uint8Array(total);

  const bodyHue = Math.atan2(bodyLab.b, bodyLab.a);
  const bodyChroma = Math.hypot(bodyLab.a, bodyLab.b);
  const isCrimsonBody = bodyLab.a > 12 && bodyLab.b < bodyLab.a * 0.75;

  // 第一遍：严格按色相+彩度区分服装主体与木墙/地板/肤色（不再用 yn<0.08/yn>0.94 硬切肩部和裤脚）
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const o = idx * 4;
      const lab = rgbToLab(data[o], data[o + 1], data[o + 2]);
      const chroma = Math.hypot(lab.a, lab.b);

      // 保护金色/黄铜纽扣（明显暖黄高彩度）
      if (lab.b > 17 && lab.a > -4 && lab.a < 18 && lab.L > 40 && lab.L < 86) {
        continue;
      }

      // 排除木质墙面/地板与暖棕背景：偏暖黄棕（b* >= a* * 0.95 且 b* > 5）
      const isWarmWoodOrBrown =
        isCrimsonBody && lab.b > 5 && lab.b >= lab.a * 0.92;
      const isSkin =
        lab.L > 46 &&
        lab.L < 88 &&
        lab.a > 4 &&
        lab.a < 26 &&
        lab.b > 8 &&
        lab.b < 34;

      if (!isWarmWoodOrBrown && !isSkin) {
        const dBody = deltaELab(lab, bodyLab);
        const dHue = Math.abs(
          Math.atan2(
            Math.sin(Math.atan2(lab.b, lab.a) - bodyHue),
            Math.cos(Math.atan2(lab.b, lab.a) - bodyHue),
          ),
        );
        // 高置信度种子：接近主色且色相角一致
        if (
          dBody < 24 &&
          (bodyChroma < 10 || (chroma > 8 && dHue < 0.55)) &&
          x >= width * 0.18 &&
          x <= width * 0.82
        ) {
          bodySeed[idx] = 1;
          bodyMask[idx] = 1;
          continue;
        }
        // 含深褶皱/暗部在内的同色系服装像素（放宽明度差，但严守色相角，防止染到木墙/灰墙）
        const chromaDist = Math.hypot(lab.a - bodyLab.a, lab.b - bodyLab.b);
        const darkFoldMatch =
          lab.L >= 3 &&
          lab.L <= bodyLab.L + 22 &&
          chroma > 5 &&
          dHue < 0.62 &&
          chromaDist < 28;
        if ((dBody < 32 && dHue < 0.58) || darkFoldMatch) {
          bodyMask[idx] = 1;
          continue;
        }
      }

      // 潜在条纹/包边/门襟候选（浅色中性织物，排除肤色）
      const dStripe = deltaELab(lab, stripeLab);
      if (!isSkin && dStripe < 24 && chroma < 16) {
        stripeCand[idx] = 1;
      }
    }
  }

  // 连通域过滤：只保留从服装中心高置信度种子出发连通的服装主体，彻底剔除背景墙面与地板误选块
  const connectedBody = new Uint8Array(total);
  const bfsQueue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;
  for (let i = 0; i < total; i++) {
    if (bodySeed[i]) {
      connectedBody[i] = 1;
      bfsQueue[qTail++] = i;
    }
  }
  while (qHead < qTail) {
    const idx = bfsQueue[qHead++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0 && bodyMask[idx - 1] && !connectedBody[idx - 1]) {
      connectedBody[idx - 1] = 1;
      bfsQueue[qTail++] = idx - 1;
    }
    if (x < width - 1 && bodyMask[idx + 1] && !connectedBody[idx + 1]) {
      connectedBody[idx + 1] = 1;
      bfsQueue[qTail++] = idx + 1;
    }
    if (y > 0 && bodyMask[idx - width] && !connectedBody[idx - width]) {
      connectedBody[idx - width] = 1;
      bfsQueue[qTail++] = idx - width;
    }
    if (y < height - 1 && bodyMask[idx + width] && !connectedBody[idx + width]) {
      connectedBody[idx + width] = 1;
      bfsQueue[qTail++] = idx + width;
    }
  }
  bodyMask.set(connectedBody);

  // 计算主体面料的包围盒与腰线（用于区分上衣/裤身，以及筛选贴近服装的条纹）
  let minY = height;
  let maxY = 0;
  let sumX = 0;
  let bodyCount = 0;
  const rowCounts = new Int32Array(height);
  const rowMinX = new Int32Array(height).fill(width);
  const rowMaxX = new Int32Array(height).fill(0);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!bodyMask[idx]) continue;
      bodyCount++;
      sumX += x;
      rowCounts[y]++;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x < rowMinX[y]) rowMinX[y] = x;
      if (x > rowMaxX[y]) rowMaxX[y] = x;
    }
  }

  if (bodyCount < 200) {
    return { width, height, masks: {}, pixelCounts: {} };
  }

  const centerX = sumX / bodyCount;
  const garmentHeight = Math.max(1, maxY - minY);
  // 套装腰线大约在服饰纵向 38% 处
  const waistY = minY + Math.round(garmentHeight * 0.38);
  const necklineEndY = minY + Math.round(garmentHeight * 0.16);
  const hemStartY = minY + Math.round(garmentHeight * 0.86);

  const zoneBits: Record<RecolorZoneKey, Uint8Array> = {
    top_body: new Uint8Array(total),
    bottom_body: new Uint8Array(total),
    chest_stripe: new Uint8Array(total),
    neckline_trim: new Uint8Array(total),
    placket: new Uint8Array(total),
    hem_stripe: new Uint8Array(total),
  };

  for (let y = minY; y <= maxY; y++) {
    const rMinX = rowMinX[y];
    const rMaxX = rowMaxX[y];
    const hasRowBody = rowCounts[y] > 4;

    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (bodyMask[idx]) {
        if (y <= waistY) zoneBits.top_body[idx] = 1;
        else zoneBits.bottom_body[idx] = 1;
        continue;
      }
      if (!stripeCand[idx] || !hasRowBody) continue;
      // 仅保留位于当前行服装水平轮廓内部的条纹/包边像素（自然排除墙面与背景！）
      const margin = Math.max(4, Math.round((rMaxX - rMinX) * 0.04));
      if (x < rMinX - margin || x > rMaxX + margin) continue;

      if (y >= hemStartY) {
        zoneBits.hem_stripe[idx] = 1;
      } else if (y <= waistY) {
        const distToCenter = Math.abs(x - centerX);
        const placketHalfW = Math.max(6, Math.round((rMaxX - rMinX) * 0.075));
        if (y <= necklineEndY) {
          zoneBits.neckline_trim[idx] = 1;
        } else if (distToCenter <= placketHalfW) {
          zoneBits.placket[idx] = 1;
        } else {
          zoneBits.chest_stripe[idx] = 1;
        }
      }
    }
  }

  const masks: Partial<Record<RecolorZoneKey, Buffer>> = {};
  const pixelCounts: Partial<Record<RecolorZoneKey, number>> = {};

  for (const zone of RECOLOR_ZONE_KEYS) {
    const bits = zoneBits[zone];
    let count = 0;
    const rgba = Buffer.alloc(total * 4);
    for (let i = 0; i < total; i++) {
      if (bits[i]) {
        count++;
        const o = i * 4;
        rgba[o] = 255;
        rgba[o + 1] = 255;
        rgba[o + 2] = 255;
        rgba[o + 3] = 255;
      }
    }
    if (count > 24) {
      masks[zone] = await encodeLosslessRgbaPng(rgba, width, height);
      pixelCounts[zone] = count;
    }
  }

  return { width, height, masks, pixelCounts };
}

// ── 向内边缘过渡距离计算（过渡严格限制在各蒙版内部，绝不串色、绝不越界） ──────────

function computeInwardDistance(
  binaryMask: Uint8Array,
  width: number,
  height: number,
  maxRadius: number,
): Uint8Array {
  const dist = new Uint8Array(width * height);
  if (maxRadius <= 0) {
    for (let i = 0; i < binaryMask.length; i++) if (binaryMask[i]) dist[i] = 1;
    return dist;
  }
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!binaryMask[idx]) continue;
      const edge =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        !binaryMask[idx - 1] ||
        !binaryMask[idx + 1] ||
        !binaryMask[idx - width] ||
        !binaryMask[idx + width];
      if (edge) {
        dist[idx] = 1;
        queue[tail++] = idx;
      }
    }
  }
  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    if (d >= maxRadius) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const nextD = d + 1;
    if (x > 0 && binaryMask[idx - 1] && dist[idx - 1] === 0) {
      dist[idx - 1] = nextD;
      queue[tail++] = idx - 1;
    }
    if (x < width - 1 && binaryMask[idx + 1] && dist[idx + 1] === 0) {
      dist[idx + 1] = nextD;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && binaryMask[idx - width] && dist[idx - width] === 0) {
      dist[idx - width] = nextD;
      queue[tail++] = idx - width;
    }
    if (y < height - 1 && binaryMask[idx + width] && dist[idx + width] === 0) {
      dist[idx + width] = nextD;
      queue[tail++] = idx + width;
    }
  }
  const deep = Math.min(255, maxRadius + 1);
  for (let i = 0; i < binaryMask.length; i++) {
    if (binaryMask[i] && dist[i] === 0) dist[i] = deep;
  }
  return dist;
}

/**
 * 在蒙版内部做局部均值平滑，用来分离大面光影（L_blur）与针织/布纹高频细节（L - L_blur）。
 * 绝不跨出蒙版边界采样，避免背景或深色条纹渗入浅色主体。
 */
function maskedLocalMeanL(
  L: Float32Array,
  mask: Uint8Array,
  width: number,
  height: number,
  radius = 2,
): Float32Array {
  const out = new Float32Array(L.length);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!mask[idx]) continue;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      let sum = 0;
      let count = 0;
      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          const nIdx = row + nx;
          if (mask[nIdx]) {
            sum += L[nIdx];
            count++;
          }
        }
      }
      out[idx] = count > 0 ? sum / count : L[idx];
    }
  }
  return out;
}

// ── 分区保质感无损复色合成核心 ────────────────────────────────────────────────

export type ZonedRecolorRenderResult = {
  pngBuffer: Buffer;
  width: number;
  height: number;
  outsideDiffPixels: number;
  outsideMaxDelta: number;
  editedPixelCount: number;
  activeZones: RecolorZoneKey[];
};

export async function renderZonedTexturePreservingRecolor(input: {
  baseBuffer: Buffer;
  zoneMasks: Partial<Record<RecolorZoneKey, Buffer>>;
  protectMaskBuffer?: Buffer;
  zones: Record<RecolorZoneKey, ZoneTargetColorSpec>;
  poseOverrides?: Partial<Record<RecolorZoneKey, PoseZoneOverride>>;
  featherRadius?: number;
}): Promise<ZonedRecolorRenderResult> {
  const base = await normalizeImageToRgba(input.baseBuffer, "复色底图");
  const { width, height, data } = base;
  const total = width * height;

  // 解码保护蒙版（头发、手、手机、包、皮肤、背景、纽扣五金）
  let protectBits: Uint8Array | null = null;
  if (input.protectMaskBuffer) {
    const decodedProtect = await normalizeImageToRgba(
      input.protectMaskBuffer,
      "保护区蒙版",
      { allowedFormats: new Set(["png"]) },
    );
    if (decodedProtect.width === width && decodedProtect.height === height) {
      protectBits = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        if (decodedProtect.data[i * 4 + 3] > 0) protectBits[i] = 1;
      }
    }
  }

  // 预计算底图每个像素的 L* 通道（供各分区提取褶皱光影与针织纹理）
  const baseL = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    baseL[i] = rgbToLab(data[o], data[o + 1], data[o + 2]).L;
  }

  // 从原图逐字节拷贝：所有蒙版外像素保持 100% 原图
  const out = Buffer.from(data);
  const unionEditable = new Uint8Array(total);
  const activeZones: RecolorZoneKey[] = [];
  const feather = Math.max(0, Math.min(4, Math.round(input.featherRadius ?? 2)));

  for (const zone of RECOLOR_ZONE_KEYS) {
    const spec = input.zones[zone];
    const maskBuf = input.zoneMasks[zone];
    if (
      !spec ||
      !maskBuf ||
      spec.status === "skipped" ||
      spec.sourceKind === "keep_original" ||
      spec.sourceKind === "occluded_skip"
    ) {
      continue;
    }

    const { binaryMask } = await normalizeAndValidateMask(
      maskBuf,
      width,
      height,
    );

    // 扣除保护区像素（绝不修改手、头发、包、纽扣等）
    let zonePixelCount = 0;
    for (let i = 0; i < total; i++) {
      if (binaryMask[i]) {
        if (protectBits && protectBits[i]) {
          binaryMask[i] = 0;
        } else {
          zonePixelCount++;
          unionEditable[i] = 1;
        }
      }
    }
    if (zonePixelCount === 0) continue;
    activeZones.push(zone);

    // 统计本分区原图的中间调明度与自然明暗跨度
    const zoneLs: number[] = [];
    const stride = zonePixelCount > 40000 ? 4 : 1;
    let seen = 0;
    for (let i = 0; i < total; i++) {
      if (!binaryMask[i]) continue;
      if (seen % stride === 0) zoneLs.push(baseL[i]);
      seen++;
    }
    zoneLs.sort((a, b) => a - b);
    const p10 = zoneLs[Math.floor(zoneLs.length * 0.1)] ?? 20;
    const p50 = zoneLs[Math.floor(zoneLs.length * 0.5)] ?? 45;
    const p90 = zoneLs[Math.floor(zoneLs.length * 0.9)] ?? 75;
    const halfSpan = Math.max(8, (p90 - p10) * 0.5);

    const smoothL = maskedLocalMeanL(baseL, binaryMask, width, height, 2);
    const inwardDist =
      feather > 0
        ? computeInwardDistance(binaryMask, width, height, feather)
        : null;

    const override = input.poseOverrides?.[zone];
    const effectiveHex = override?.targetHex || spec.targetHex;
    const targetLab = applyZoneLabAdjustments(effectiveHex, {
      luminanceShift: spec.luminanceShift + (override?.luminanceShift || 0),
      saturationShift: spec.saturationShift + (override?.saturationShift || 0),
      hueShift: spec.hueShift + (override?.hueShift || 0),
    });

    const isDarkToOffWhite = p50 < 52 && targetLab.L > 70;
    const isLightToDark = p50 > 62 && targetLab.L < 40;

    for (let i = 0; i < total; i++) {
      if (!binaryMask[i]) continue;
      const o = i * 4;
      const lBase = smoothL[i];
      const detailL = baseL[i] - lBase; // 针织罗纹/布纹高频细节
      const rel = Math.tanh((lBase - p50) / (halfSpan * 1.15));

      let nextL: number;
      let nextA: number;
      let nextB: number;

      if (isDarkToOffWhite) {
        // 深色转米白：抬高主体中间调，保留褶皱阴影与针织凹槽，严防残留酒红、灰雾和过曝平白
        const shadowRange = Math.min(24, Math.max(14, (targetLab.L - 42) * 0.45));
        const highlightRange = Math.min(11, Math.max(5, 95.5 - targetLab.L));
        const shadedL =
          rel >= 0
            ? targetLab.L + rel * highlightRange
            : targetLab.L + rel * shadowRange;
        // 增强微弱的针织高频细节，但不引入人工噪点
        nextL = Math.max(36, Math.min(95.5, shadedL + detailL * 1.12));
        // 暗部轻微降低彩度避免发黄发脏，绝不残留原酒红 a*
        const chromaScale = rel < 0 ? 1 + rel * 0.22 : 1 - rel * 0.12;
        nextA = targetLab.a * chromaScale;
        nextB = targetLab.b * chromaScale;
      } else if (isLightToDark) {
        // 浅条纹转深色：压低中间调的同时托住暗部底线，保留织纹和自然光影，避免压成死黑一片
        const floorL = Math.max(7, targetLab.L - 13);
        const darkSpanDown = Math.max(4, targetLab.L - floorL);
        const darkSpanUp = Math.min(18, Math.max(8, 55 - targetLab.L));
        const shadedL =
          rel >= 0
            ? targetLab.L + rel * darkSpanUp
            : targetLab.L + rel * darkSpanDown;
        nextL = Math.max(floorL, Math.min(72, shadedL + detailL * 0.9));
        const chromaScale = rel < 0 ? 0.85 : 1.05;
        nextA = targetLab.a * chromaScale;
        nextB = targetLab.b * chromaScale;
      } else {
        // 常规色相/明度迁移（如酒红 → 藏蓝）：保褶皱、保针织纹理、不串色偏紫
        const spanDown = Math.min(22, Math.max(8, targetLab.L - 6));
        const spanUp = Math.min(22, Math.max(8, 95 - targetLab.L));
        const shadedL =
          rel >= 0
            ? targetLab.L + rel * spanUp
            : targetLab.L + rel * spanDown;
        nextL = Math.max(6, Math.min(95.5, shadedL + detailL * 1.05));
        const chromaScale = rel < 0 ? Math.max(0.65, 1 + rel * 0.3) : Math.max(0.75, 1 - rel * 0.2);
        nextA = targetLab.a * chromaScale;
        nextB = targetLab.b * chromaScale;
      }

      const rgb = labToRgb(nextL, nextA, nextB);

      let weight = 1;
      if (inwardDist && feather > 0) {
        const d = inwardDist[i];
        if (d <= feather) weight = d / (feather + 1);
      }

      if (weight >= 1) {
        out[o] = rgb.r;
        out[o + 1] = rgb.g;
        out[o + 2] = rgb.b;
        out[o + 3] = data[o + 3];
      } else {
        const inv = 1 - weight;
        out[o] = Math.round(data[o] * inv + rgb.r * weight);
        out[o + 1] = Math.round(data[o + 1] * inv + rgb.g * weight);
        out[o + 2] = Math.round(data[o + 2] * inv + rgb.b * weight);
        out[o + 3] = data[o + 3];
      }
    }
  }

  const pngBuffer = await encodeLosslessRgbaPng(out, width, height);

  // 保存后立即以同一管线重新解码，逐像素检查蒙版外与底图完全一致（0 差异）
  const reloaded = await normalizeImageToRgba(pngBuffer, "复色无损成片", {
    allowedFormats: new Set(["png"]),
  });
  let outsideDiffPixels = 0;
  let outsideMaxDelta = 0;
  let editedPixelCount = 0;
  for (let i = 0; i < total; i++) {
    if (unionEditable[i]) {
      editedPixelCount++;
      continue;
    }
    const o = i * 4;
    const d = Math.max(
      Math.abs(reloaded.data[o] - data[o]),
      Math.abs(reloaded.data[o + 1] - data[o + 1]),
      Math.abs(reloaded.data[o + 2] - data[o + 2]),
      Math.abs(reloaded.data[o + 3] - data[o + 3]),
    );
    if (d > 0) {
      outsideDiffPixels++;
      if (d > outsideMaxDelta) outsideMaxDelta = d;
    }
  }

  return {
    pngBuffer,
    width,
    height,
    outsideDiffPixels,
    outsideMaxDelta,
    editedPixelCount,
    activeZones,
  };
}

// ── 色差与质感可验收检查（目标色还原 + 三姿一致性 + 质感/保护区完整性） ──────────

export const ZONE_TARGET_DELTA_E_THRESHOLD = 9.5;
export const ZONE_CROSS_POSE_DELTA_E_THRESHOLD = 6.5;

function zoneMidtoneLab(
  rgba: Buffer,
  mask: Uint8Array,
  width: number,
  height: number,
): { lab?: Lab; hex?: string; sampleCount: number } {
  // 收缩 1px 避开蒙版边缘混合像素
  const samples: Array<{ r: number; g: number; b: number; L: number }> = [];
  const step = Math.max(1, Math.round(Math.min(width, height) / 360));
  for (let y = 1; y < height - 1; y += step) {
    for (let x = 1; x < width - 1; x += step) {
      const idx = y * width + x;
      if (
        !mask[idx] ||
        !mask[idx - 1] ||
        !mask[idx + 1] ||
        !mask[idx - width] ||
        !mask[idx + width]
      ) {
        continue;
      }
      const o = idx * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const L = rgbToLab(r, g, b).L;
      samples.push({ r, g, b, L });
    }
  }
  if (samples.length < 12) return { sampleCount: samples.length };
  samples.sort((a, b) => a.L - b.L);
  // 取 25%..75% 面料中间调，避开高光与深阴影
  const lo = Math.floor(samples.length * 0.25);
  const hi = Math.max(lo + 1, Math.ceil(samples.length * 0.75));
  const mid = samples.slice(lo, hi);
  const rs = mid.map((s) => s.r).sort((a, b) => a - b);
  const gs = mid.map((s) => s.g).sort((a, b) => a - b);
  const bs = mid.map((s) => s.b).sort((a, b) => a - b);
  const m = Math.floor(mid.length / 2);
  const hex = rgbToHex(rs[m], gs[m], bs[m]);
  return { lab: hexToLab(hex), hex, sampleCount: mid.length };
}

function zoneTextureMetrics(
  baseRgba: Buffer,
  outRgba: Buffer,
  mask: Uint8Array,
  width: number,
  height: number,
): {
  textureRetentionRatio: number;
  highlightClipRatio: number;
  shadowCrushRatio: number;
} {
  let baseEnergy = 0;
  let outEnergy = 0;
  let clipped = 0;
  let crushed = 0;
  let count = 0;
  const step = Math.max(1, Math.round(Math.min(width, height) / 420));

  for (let y = 1; y < height - 1; y += step) {
    for (let x = 1; x < width - 1; x += step) {
      const idx = y * width + x;
      if (
        !mask[idx] ||
        !mask[idx - 1] ||
        !mask[idx + 1] ||
        !mask[idx - width] ||
        !mask[idx + width]
      ) {
        continue;
      }
      count++;
      const lumAt = (buf: Buffer, i: number) => {
        const o = i * 4;
        return 0.299 * buf[o] + 0.587 * buf[o + 1] + 0.114 * buf[o + 2];
      };
      const bC = lumAt(baseRgba, idx);
      const bGrad =
        Math.abs(lumAt(baseRgba, idx + 1) - lumAt(baseRgba, idx - 1)) +
        Math.abs(lumAt(baseRgba, idx + width) - lumAt(baseRgba, idx - width));
      const oC = lumAt(outRgba, idx);
      const oGrad =
        Math.abs(lumAt(outRgba, idx + 1) - lumAt(outRgba, idx - 1)) +
        Math.abs(lumAt(outRgba, idx + width) - lumAt(outRgba, idx - width));

      baseEnergy += bGrad;
      outEnergy += oGrad;
      if (oC >= 250 && bC < 246) clipped++;
      if (oC <= 10 && bC > 14) crushed++;
    }
  }
  if (count === 0) {
    return {
      textureRetentionRatio: 1,
      highlightClipRatio: 0,
      shadowCrushRatio: 0,
    };
  }
  const textureRetentionRatio =
    baseEnergy > 1e-3 ? outEnergy / baseEnergy : 1;
  return {
    textureRetentionRatio: Number(textureRetentionRatio.toFixed(2)),
    highlightClipRatio: Number((clipped / count).toFixed(3)),
    shadowCrushRatio: Number((crushed / count).toFixed(3)),
  };
}

export async function evaluatePoseRecolorAcceptance(input: {
  slot: number;
  outputUrl: string;
  baseBuffer: Buffer;
  outputBuffer: Buffer;
  zoneMasks: Partial<Record<RecolorZoneKey, Buffer>>;
  protectMaskBuffer?: Buffer;
  zones: Record<RecolorZoneKey, ZoneTargetColorSpec>;
  poseOverrides?: Partial<Record<RecolorZoneKey, PoseZoneOverride>>;
}): Promise<PoseAcceptanceCheck> {
  const base = await normalizeImageToRgba(input.baseBuffer, "底图");
  const out = await normalizeImageToRgba(input.outputBuffer, "复色成片");
  const { width, height } = base;
  const total = width * height;

  let protectBits: Uint8Array | null = null;
  if (input.protectMaskBuffer) {
    const decodedProtect = await normalizeImageToRgba(
      input.protectMaskBuffer,
      "保护区蒙版",
      { allowedFormats: new Set(["png"]) },
    );
    if (decodedProtect.width === width && decodedProtect.height === height) {
      protectBits = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        if (decodedProtect.data[i * 4 + 3] > 0) protectBits[i] = 1;
      }
    }
  }

  const unionEditable = new Uint8Array(total);
  const targetChecks: ZoneTargetColorCheck[] = [];
  const textureChecks: ZoneTextureCheck[] = [];
  const issues: string[] = [];

  for (const zone of RECOLOR_ZONE_KEYS) {
    const spec = input.zones[zone];
    const maskBuf = input.zoneMasks[zone];
    if (
      !spec ||
      !maskBuf ||
      spec.status === "skipped" ||
      spec.sourceKind === "keep_original" ||
      spec.sourceKind === "occluded_skip"
    ) {
      continue;
    }
    const { binaryMask } = await normalizeAndValidateMask(maskBuf, width, height);
    let visiblePixels = 0;
    for (let i = 0; i < total; i++) {
      if (binaryMask[i]) {
        if (protectBits && protectBits[i]) {
          binaryMask[i] = 0;
        } else {
          unionEditable[i] = 1;
          visiblePixels++;
        }
      }
    }
    if (visiblePixels === 0) continue;

    const override = input.poseOverrides?.[zone];
    const targetLab = applyZoneLabAdjustments(
      override?.targetHex || spec.targetHex,
      {
        luminanceShift: spec.luminanceShift + (override?.luminanceShift || 0),
        saturationShift: spec.saturationShift + (override?.saturationShift || 0),
        hueShift: spec.hueShift + (override?.hueShift || 0),
      },
    );
    const targetRgb = labToRgb(targetLab.L, targetLab.a, targetLab.b);
    const expectedHex = rgbToHex(targetRgb.r, targetRgb.g, targetRgb.b);

    const sampled = zoneMidtoneLab(out.data, binaryMask, width, height);
    const zoneIssues: string[] = [];
    if (!sampled.lab || !sampled.hex) {
      zoneIssues.push(`${spec.label} 可比中间调像素不足，标记待复核`);
      targetChecks.push({
        zone,
        label: spec.label,
        targetHex: expectedHex,
        deltaE: 0,
        sampleCount: sampled.sampleCount,
        passed: false,
        status: "needs_review",
        issues: zoneIssues,
      });
      issues.push(...zoneIssues);
    } else {
      const dE = Number(deltaELab(targetLab, sampled.lab).toFixed(1));
      if (dE > ZONE_TARGET_DELTA_E_THRESHOLD) {
        zoneIssues.push(
          `姿势 ${input.slot} 的${spec.label}与锁定目标色偏差偏大（目标 ${expectedHex}，实测 ${sampled.hex}，ΔE ${dE}）`,
        );
      }
      // 专项拦截：米白残留酒红或偏黄灰
      if (targetLab.L > 72 && sampled.lab.a > targetLab.a + 6) {
        zoneIssues.push(`姿势 ${input.slot} 的${spec.label}存在残留酒红/偏红`);
      }
      if (
        targetLab.L > 72 &&
        (sampled.lab.b > targetLab.b + 5.5 || sampled.lab.L < targetLab.L - 9)
      ) {
        zoneIssues.push(`姿势 ${input.slot} 的${spec.label}米白偏黄或发灰`);
      }
      // 专项拦截：藏蓝变黑紫
      if (
        targetLab.L < 38 &&
        targetLab.b < -6 &&
        (sampled.lab.a > targetLab.a + 6 || sampled.lab.L < 10)
      ) {
        zoneIssues.push(`姿势 ${input.slot} 的${spec.label}藏蓝发黑或偏紫`);
      }

      const passed = zoneIssues.length === 0;
      targetChecks.push({
        zone,
        label: spec.label,
        targetHex: expectedHex,
        outputHex: sampled.hex,
        deltaE: dE,
        sampleCount: sampled.sampleCount,
        passed,
        status: passed ? "passed" : "needs_review",
        issues: zoneIssues,
      });
      issues.push(...zoneIssues);
    }

    const tex = zoneTextureMetrics(base.data, out.data, binaryMask, width, height);
    const texIssues: string[] = [];
    if (tex.textureRetentionRatio < 0.55) {
      texIssues.push(
        `姿势 ${input.slot} 的${spec.label}布纹细节明显糊化（纹理保留率 ${Math.round(tex.textureRetentionRatio * 100)}%）`,
      );
    }
    if (tex.highlightClipRatio > 0.18) {
      texIssues.push(
        `姿势 ${input.slot} 的${spec.label}亮部过曝成平面（过曝占比 ${Math.round(tex.highlightClipRatio * 100)}%）`,
      );
    }
    if (tex.shadowCrushRatio > 0.22) {
      texIssues.push(
        `姿势 ${input.slot} 的${spec.label}暗部细节压没（压黑占比 ${Math.round(tex.shadowCrushRatio * 100)}%）`,
      );
    }
    textureChecks.push({
      zone,
      label: spec.label,
      ...tex,
      passed: texIssues.length === 0,
      issues: texIssues,
    });
    issues.push(...texIssues);
  }

  // 保护区逐像素检查
  let outsideDiffPixels = 0;
  let outsideMaxDelta = 0;
  if (out.width === width && out.height === height) {
    for (let i = 0; i < total; i++) {
      if (unionEditable[i]) continue;
      const o = i * 4;
      const d = Math.max(
        Math.abs(out.data[o] - base.data[o]),
        Math.abs(out.data[o + 1] - base.data[o + 1]),
        Math.abs(out.data[o + 2] - base.data[o + 2]),
        Math.abs(out.data[o + 3] - base.data[o + 3]),
      );
      if (d > 0) {
        outsideDiffPixels++;
        if (d > outsideMaxDelta) outsideMaxDelta = d;
      }
    }
  } else {
    outsideDiffPixels = total;
    outsideMaxDelta = 255;
  }

  if (outsideDiffPixels > 0) {
    issues.push(
      `姿势 ${input.slot} 的保护区像素发生变化（${outsideDiffPixels} 像素，最大差值 ${outsideMaxDelta}）`,
    );
  }

  const hasRepairIssue =
    outsideDiffPixels > 0 || textureChecks.some((t) => !t.passed);
  const hasReviewIssue = targetChecks.some((t) => !t.passed);
  const status = hasRepairIssue
    ? "needs_repair"
    : hasReviewIssue
      ? "needs_review"
      : "passed";

  return {
    slot: input.slot,
    outputUrl: input.outputUrl,
    outsideDiffPixels,
    outsideMaxDelta,
    targetChecks,
    textureChecks,
    passed: status === "passed",
    status,
    issues,
  };
}

export function evaluateCrossPoseConsistency(
  poses: PoseAcceptanceCheck[],
): ZoneCrossPoseCheck[] {
  const checks: ZoneCrossPoseCheck[] = [];
  for (const zone of RECOLOR_ZONE_KEYS) {
    const items = poses
      .map((pose) => {
        const hit = pose.targetChecks.find((c) => c.zone === zone && c.outputHex);
        return hit?.outputHex
          ? { slot: pose.slot, hex: hit.outputHex, lab: hexToLab(hit.outputHex) }
          : null;
      })
      .filter((x): x is { slot: number; hex: string; lab: Lab } => Boolean(x));

    if (items.length < 2) continue;

    const anchor = items.reduce((best, cand) => {
      const total = items.reduce((s, o) => s + deltaELab(cand.lab, o.lab), 0);
      return !best || total < best.total ? { ...cand, total } : best;
    }, undefined as ({ slot: number; hex: string; lab: Lab; total: number } | undefined))!;

    const perSlot = items.map((item) => {
      const dE = Number(deltaELab(anchor.lab, item.lab).toFixed(1));
      const notes: string[] = [];
      if (dE > ZONE_CROSS_POSE_DELTA_E_THRESHOLD) {
        if (item.lab.b - anchor.lab.b > 3.5) notes.push("偏暖/偏黄");
        else if (anchor.lab.b - item.lab.b > 3.5) notes.push("偏冷");
        if (anchor.lab.L - item.lab.L > 4.5) notes.push("偏深");
        else if (item.lab.L - anchor.lab.L > 4.5) notes.push("偏浅");
      }
      return {
        slot: item.slot,
        outputHex: item.hex,
        deltaE: dE,
        driftNote: notes.length ? notes.join("、") : undefined,
      };
    });

    const outlierSlots = perSlot
      .filter((p) => p.deltaE > ZONE_CROSS_POSE_DELTA_E_THRESHOLD)
      .map((p) => p.slot);
    const maxDeltaE = Math.max(...perSlot.map((p) => p.deltaE));
    const issues = perSlot
      .filter((p) => p.deltaE > ZONE_CROSS_POSE_DELTA_E_THRESHOLD)
      .map(
        (p) =>
          `姿势 ${p.slot} 的${RECOLOR_ZONES[zone]}${p.driftNote || "出现色偏"}（与基准 ${anchor.hex} 色差 ΔE ${p.deltaE}），建议单独微调该姿势的${RECOLOR_ZONES[zone]}`,
      );

    checks.push({
      zone,
      label: RECOLOR_ZONES[zone],
      anchorHex: anchor.hex,
      maxDeltaE,
      outlierSlots,
      perSlot,
      passed: outlierSlots.length === 0,
      issues,
    });
  }
  return checks;
}

export function buildRecolorAcceptanceReport(input: {
  referenceStandardKind: CalibratedVariantPalette["referenceStandardKind"];
  hasManualLocks: boolean;
  poses: PoseAcceptanceCheck[];
}): RecolorAcceptanceReport {
  const crossPoseChecks = evaluateCrossPoseConsistency(input.poses);
  const issues = [
    ...input.poses.flatMap((p) => p.issues),
    ...crossPoseChecks.flatMap((c) => c.issues),
  ];

  const hasRepair = input.poses.some((p) => p.status === "needs_repair");
  const hasReview =
    input.poses.some((p) => p.status === "needs_review") ||
    crossPoseChecks.some((c) => !c.passed);

  const overallStatus = hasRepair
    ? "needs_repair"
    : hasReview
      ? "needs_review"
      : "passed";

  const standardKind =
    input.referenceStandardKind === "color_card"
      ? "color_card"
      : input.hasManualLocks
        ? "manual_confirmed_photo"
        : "estimated_photo";
  const standardLabel =
    standardKind === "color_card"
      ? "按标准商品色卡验收"
      : standardKind === "manual_confirmed_photo"
        ? "按人工确认目标色验收（实拍参考）"
        : "按实拍自动预估色验收（建议人工确认锁定）";

  return {
    referenceStandardKind: standardKind,
    referenceStandardLabel: standardLabel,
    poses: input.poses,
    crossPoseChecks,
    overallStatus,
    issues,
    checkedAt: new Date().toISOString(),
  };
}
