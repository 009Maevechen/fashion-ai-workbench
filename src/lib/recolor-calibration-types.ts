export const RECOLOR_ZONES = {
  top_body: "上衣主体",
  bottom_body: "裤身",
  chest_stripe: "胸前条纹",
  neckline_trim: "领口包边",
  placket: "门襟",
  hem_stripe: "裤脚条纹",
} as const;

export type RecolorZoneKey = keyof typeof RECOLOR_ZONES;

export const RECOLOR_ZONE_KEYS = Object.keys(RECOLOR_ZONES) as RecolorZoneKey[];

export type ZoneColorSourceKind =
  | "color_card"
  | "neutral_photo"
  | "hanging_photo_estimate"
  | "manual_confirmed"
  | "inferred_same_variant"
  | "keep_original"
  | "occluded_skip";

export type ZoneColorStatus =
  | "confirmed"
  | "needs_confirm"
  | "provisional"
  | "skipped";

export type ZoneSamplePoint = {
  x: number;
  y: number;
  hex: string;
};

export type ZoneTargetColorSpec = {
  zone: RecolorZoneKey;
  label: string;
  targetHex: string;
  estimatedHex?: string;
  colorName: string;
  sourceKind: ZoneColorSourceKind;
  sourceLabel: string;
  status: ZoneColorStatus;
  ambiguityWarning?: string;
  sampleSpreadDeltaE?: number;
  samplePoints?: ZoneSamplePoint[];
  luminanceShift: number;
  saturationShift: number;
  hueShift: number;
  manualLocked: boolean;
  inferredFrom?: string;
};

export type PoseZoneOverride = {
  luminanceShift?: number;
  saturationShift?: number;
  hueShift?: number;
  targetHex?: string;
  note?: string;
};

export type PoseCalibrationState = {
  slot: number;
  baseUrl: string;
  zoneMasks: Partial<Record<RecolorZoneKey, string>>;
  protectMaskUrl?: string;
  zoneOverrides?: Partial<Record<RecolorZoneKey, PoseZoneOverride>>;
  previewUrl?: string;
  savedOutputUrl?: string;
  updatedAt?: string;
};

export type ZoneTargetColorCheck = {
  zone: RecolorZoneKey;
  label: string;
  targetHex: string;
  outputHex?: string;
  deltaE: number;
  sampleCount: number;
  passed: boolean;
  status: "passed" | "needs_review" | "skipped";
  issues: string[];
};

export type ZoneCrossPoseCheck = {
  zone: RecolorZoneKey;
  label: string;
  anchorHex?: string;
  maxDeltaE: number;
  outlierSlots: number[];
  perSlot: Array<{
    slot: number;
    outputHex?: string;
    deltaE: number;
    driftNote?: string;
  }>;
  passed: boolean;
  issues: string[];
};

export type ZoneTextureCheck = {
  zone: RecolorZoneKey;
  label: string;
  textureRetentionRatio: number;
  highlightClipRatio: number;
  shadowCrushRatio: number;
  passed: boolean;
  issues: string[];
};

export type PoseAcceptanceCheck = {
  slot: number;
  outputUrl: string;
  outsideDiffPixels: number;
  outsideMaxDelta: number;
  targetChecks: ZoneTargetColorCheck[];
  textureChecks: ZoneTextureCheck[];
  passed: boolean;
  status: "passed" | "needs_review" | "needs_repair";
  issues: string[];
};

export type RecolorAcceptanceReport = {
  referenceStandardKind: "color_card" | "manual_confirmed_photo" | "estimated_photo";
  referenceStandardLabel: string;
  poses: PoseAcceptanceCheck[];
  crossPoseChecks: ZoneCrossPoseCheck[];
  overallStatus: "passed" | "needs_review" | "needs_repair";
  issues: string[];
  checkedAt: string;
};

export type CalibratedVariantPalette = {
  referenceStandardKind: "color_card" | "neutral_photo" | "hanging_photo_estimate";
  referenceSignature?: string;
  zones: Record<RecolorZoneKey, ZoneTargetColorSpec>;
  poses: Record<number, PoseCalibrationState>;
  calibrationSlot: number;
  lockedAt?: string;
  lastAcceptance?: RecolorAcceptanceReport;
  updatedAt: string;
};

export function zoneLabel(zone: RecolorZoneKey): string {
  return RECOLOR_ZONES[zone];
}

export function sourceKindLabel(kind: ZoneColorSourceKind): string {
  switch (kind) {
    case "color_card":
      return "标准商品色卡";
    case "neutral_photo":
      return "中性光实拍";
    case "hanging_photo_estimate":
      return "挂拍实拍预估（受白平衡影响）";
    case "manual_confirmed":
      return "人工确认锁定";
    case "inferred_same_variant":
      return "同款可见部位暂定推测";
    case "keep_original":
      return "保留底图原色";
    case "occluded_skip":
      return "完全遮挡跳过";
  }
}

export function normalizeHex6(raw: string | undefined, fallback = "#DCDAD1"): string {
  if (!raw) return fallback;
  const cleaned = raw.trim().toUpperCase().replace(/^0X/, "");
  const withHash = cleaned.startsWith("#") ? cleaned : `#${cleaned}`;
  return /^#[0-9A-F]{6}$/.test(withHash) ? withHash : fallback;
}

export function isBodyZone(zone: RecolorZoneKey): boolean {
  return zone === "top_body" || zone === "bottom_body";
}
