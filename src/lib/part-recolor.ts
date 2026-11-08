import type { PartColorOverride, TargetColor } from "./db";

export const PART_RECOLOR_PARTS = {
  stripe: "条纹",
  collar: "领口/领子",
  cuff: "袖口",
  hem: "下摆",
  placket: "门襟",
  trim: "包边/滚边",
  pocket: "口袋",
  panel: "拼接/色块",
  belt: "腰带/系带",
  hood: "帽子",
  button: "纽扣/五金",
  print: "印花/图案",
  body: "衣身主体",
  other: "其他部位",
} as const;

export type PartRecolorKey = keyof typeof PART_RECOLOR_PARTS;

export const PART_RECOLOR_KEYS = Object.keys(PART_RECOLOR_PARTS) as PartRecolorKey[];

export const PART_CONFIDENCE_CONFIRM_THRESHOLD = 0.7;

const HEX = /^#[0-9A-F]{6}$/;

export function partRecolorLabel(part: string) {
  return PART_RECOLOR_PARTS[part as PartRecolorKey] || PART_RECOLOR_PARTS.other;
}

function normalizedHex(value: unknown) {
  if (typeof value !== "string") return undefined;
  const compact = value.trim().toUpperCase().replace(/^0X/, "");
  const withHash = compact.startsWith("#") ? compact : `#${compact}`;
  return HEX.test(withHash) ? withHash : undefined;
}

/** 把识别结果或用户输入整理成可保存的部位颜色；缺少目标颜色名和色号的条目直接丢弃。 */
export function normalizePartOverrides(value: unknown): PartColorOverride[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: PartColorOverride[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const part = PART_RECOLOR_KEYS.includes(record.part as PartRecolorKey)
      ? (record.part as PartRecolorKey)
      : "other";
    const colorName = typeof record.colorName === "string" ? record.colorName.trim().slice(0, 40) : "";
    const hex = normalizedHex(record.hex);
    if (!colorName && !hex) continue;
    const location = typeof record.location === "string" ? record.location.trim().slice(0, 80) : "";
    const key = `${part}|${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const baseHex = normalizedHex(record.baseHex);
    const baseColorName = typeof record.baseColorName === "string" ? record.baseColorName.trim().slice(0, 40) : "";
    const confidence = Number(record.confidence);
    result.push({
      part,
      ...(location ? { location } : {}),
      colorName: colorName || hex!,
      ...(hex ? { hex } : {}),
      ...(baseColorName ? { baseColorName } : {}),
      ...(baseHex ? { baseHex } : {}),
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.5,
      source: record.source === "manual" ? "manual" : "ai",
      confirmed: record.confirmed === true || record.source === "manual",
    });
  }
  return result.slice(0, 12);
}

/** 只改指定部位的模式：开启且至少有一个部位颜色。 */
export function usesPartRecolor(color: Pick<TargetColor, "partRecolor"> | undefined) {
  return Boolean(color?.partRecolor?.enabled && color.partRecolor.parts.length > 0);
}

/** AI 识别且置信度偏低、用户还没确认的部位，生成前必须先确认。 */
export function unconfirmedPartOverrides(color: Pick<TargetColor, "partRecolor"> | undefined) {
  return (color?.partRecolor?.parts || []).filter(
    (item) => !item.confirmed && item.confidence < PART_CONFIDENCE_CONFIRM_THRESHOLD,
  );
}

export function describePartOverride(item: PartColorOverride) {
  const where = item.location ? `${partRecolorLabel(item.part)}（${item.location}）` : partRecolorLabel(item.part);
  const from = item.baseColorName || item.baseHex ? `${item.baseColorName || ""}${item.baseHex ? `(${item.baseHex})` : ""}` : "底图原色";
  const to = `${item.colorName}${item.hex ? `(${item.hex})` : ""}`;
  return `${where}：${from} → ${to}`;
}
