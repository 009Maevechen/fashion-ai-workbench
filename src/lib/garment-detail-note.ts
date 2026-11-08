export const GARMENT_DETAIL_NOTE_MAX_LENGTH = 200;

/** 备注会原样写进提示词：压成单行、去掉控制字符并限长，空内容视为没有备注。 */
export function normalizeGarmentDetailNote(value: unknown) {
  if (typeof value !== "string") return undefined;
  const note = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, GARMENT_DETAIL_NOTE_MAX_LENGTH);
  return note || undefined;
}
