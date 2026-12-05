import type { GarmentDetailLock, ProductProfile } from "./db";
import { parseChineseCount } from "./correction-actions";

const COUNT = "[0-9零一二两三四五六七八九十]+";
const BUTTON_WORD = /纽扣|钮扣|扣子|排扣|功能扣|装饰扣|门襟/;
const COUNT_WITH_UNIT = new RegExp(`${COUNT}\\s*[颗粒枚个]|\\b\\d+\\s*buttons?\\b`, "i");
const NAMED_COUNT = new RegExp(`(?:纽扣|钮扣|扣子)(?:总数|数量)\\s*[:：=]?\\s*${COUNT}`);

export function getConfirmedButtonCount(profile?: ProductProfile): number | undefined {
  if (!profile?.manualAttributeKeys?.includes("buttonCount")) return undefined;
  const text = profile.attributes?.buttonCount?.trim() || "";
  const match = text.match(new RegExp(`^(?:整件|总共|一共)?\\s*(${COUNT})\\s*(?:颗|粒|枚|个)?\\s*(?:纽扣|钮扣|扣子)?$`));
  const count = match ? parseChineseCount(match[1]) : undefined;
  return count !== undefined && Number.isSafeInteger(count) && count >= 0 && count <= 999 ? count : undefined;
}

export function assertConfirmedButtonCount(profile?: ProductProfile) {
  const count = getConfirmedButtonCount(profile);
  if (profile?.manualAttributeKeys?.includes("buttonCount") && count === undefined)
    throw new Error("人工确认的纽扣总数格式不明确，请在商品资料的“纽扣数量”中填写单个总数，例如5；未提交生图");
  return count;
}

export function confirmedButtonCountPrompt(count: number) {
  return `【人工确认整件纽扣总数：${count}颗】这是用户核实的本商品总数，优先于AI识别、旧资料和局部备注中的计数。必须恰好${count}颗，不得多画或少画；保留产品图中的扣子形状、大小、材质、间距和位置关系。遮挡或背面不能凭空补出看不见的扣子。`;
}

/** 移除旧计数语句，不把局部数量替换成整件数量；其余描述仍保留。 */
export function stripButtonCountText(text: string, buttonContext = false) {
  return text.split(/(?<=[，,；;。\n])/).filter((clause) =>
    !((buttonContext || BUTTON_WORD.test(clause)) && (COUNT_WITH_UNIT.test(clause) || NAMED_COUNT.test(clause))),
  ).join("").trim();
}

export function lockConfirmedButtonCount(lock: GarmentDetailLock): number | undefined {
  const field = lock.fields.buttonCount;
  return field?.sourceRoles.includes("manual_confirmed_profile") && /^\d+$/.test(field.value)
    ? Number(field.value) : undefined;
}

/** 为当前商品建立唯一计数基准，不修改传入对象、原图或历史任务。 */
export function applyConfirmedButtonCount(lock: GarmentDetailLock, profile?: ProductProfile): GarmentDetailLock {
  const count = assertConfirmedButtonCount(profile);
  if (count === undefined) return lock;
  const fields = { ...lock.fields };
  for (const [key, field] of Object.entries(fields)) {
    if (key === "buttonCount") continue;
    const value = stripButtonCountText(field.value, key === "buttonPosition");
    if (value !== field.value) fields[key as keyof typeof fields] = value
      ? { ...field, value }
      : { ...field, value: "按产品图核对该部位，不沿用旧数量描述", visibility: "not_visible", confidence: 0 };
  }
  fields.buttonCount = { value: String(count), confidence: 1,
    visibility: count === 0 ? "not_applicable" : "visible", sourceRoles: ["manual_confirmed_profile"] };
  return {
    ...lock, fields,
    protectedDetails: [confirmedButtonCountPrompt(count), ...lock.protectedDetails.filter((line) => !line.startsWith("【人工确认整件纽扣总数")).map((line) => stripButtonCountText(line)).filter(Boolean)],
    detailReferences: lock.detailReferences.map((reference) => reference.note
      ? { ...reference, note: stripButtonCountText(reference.note) || undefined } : reference),
    issues: lock.issues.map((line) => stripButtonCountText(line)).filter((line) => line && !/扣子.*数量.*(?:不可见|无法|确认)/.test(line)),
  };
}

export type ButtonCountAudit = { status: "passed" | "needs_review" | "needs_redo"; issue?: string; observed?: number; fullyVisible?: boolean };

/** 数量比较由代码完成；模型只负责报告数到多少，看不清不能默认通过。 */
export function auditConfirmedButtonCount(expected: number | undefined, raw: unknown, fromNewPhoto = false): ButtonCountAudit | undefined {
  if (expected === undefined) return undefined;
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const observed = record.observedButtonCount;
  const fullyVisible = record.buttonCountFullyVisible;
  const source = fromNewPhoto ? "按新产品图识别" : "人工确认";
  if (typeof observed !== "number" || !Number.isInteger(observed) || observed < 0 || typeof fullyVisible !== "boolean")
    return { status: "needs_review", issue: `${source}总数为${expected}颗；质检未明确报告结果中的可见数量及遮挡情况，不能自动判通过` };
  if (observed > expected || (fullyVisible && observed !== expected))
    return { status: "needs_redo", observed, fullyVisible, issue: `纽扣数量不符：${source}${expected}颗，结果数到${observed}颗；${fromNewPhoto ? "请对照本次产品图复核" : "不能改变人工标准或建议补成其他数量"}` };
  if (!fullyVisible)
    return { status: "needs_review", observed, fullyVisible, issue: `${source}总数为${expected}颗，结果仅能核对${observed}颗；存在遮挡或看不清，需人工复核` };
  return { status: "passed", observed, fullyVisible };
}
