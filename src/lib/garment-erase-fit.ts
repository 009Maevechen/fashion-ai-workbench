/**
 * 抹除模特原服装时，占位底衣要贴合还是宽松，取决于要换上去的产品是宽松款还是合体款：
 * - 产品是宽松款：底衣如果紧贴身体，生成时模型会沿着这条收腰的轮廓画，宽松款就被画成了合体款。
 * - 产品是合体款：底衣贴身即可，保持原来的做法。
 * 判断依据是服装细节锁定里的“版型”和“廓形”，只在证据可信时才改成宽松底衣；
 * 拿不准时一律保持原来的合体底衣，不凭猜测改变。
 */
export type EraseFit = "fitted" | "loose";

export type FitFieldLike = {
  value: string;
  confidence: number;
  visibility: "visible" | "not_visible" | "not_applicable";
};

/** 低于这个置信度的松紧判断不用：穿着照上的松紧本来就容易判错。 */
export const ERASE_FIT_MIN_CONFIDENCE = 0.7;

const LOOSE = /宽松|oversize|oversized|落肩|直筒|H型|h型|廓形宽|蓬松|宽大|直线型|茧型/i;
const FITTED = /修身|合体|贴身|收腰|紧身|显身|X型|x型|鱼尾/i;
/** “不宽松”“不是宽松”“非宽松”这类否定写法，不能当成宽松。 */
const NEGATED_LOOSE = /(不|非|没有|并非|不是)\s*(太)?\s*(宽松|宽大|直筒|落肩)/;
const NEGATED_FITTED = /(不|非|没有|并非|不是)\s*(太)?\s*(修身|合体|贴身|收腰|紧身)/;

function classify(text: string): EraseFit | "unknown" {
  const value = text.trim();
  if (!value || /无法|不确定|待确认|未知/.test(value)) return "unknown";
  const loose = LOOSE.test(value) && !NEGATED_LOOSE.test(value);
  const fitted = FITTED.test(value) && !NEGATED_FITTED.test(value);
  // 同一段话里既说宽松又说合体（例如“上松下紧”）时无法判断，不改变做法。
  if (loose && fitted) return "unknown";
  if (loose) return "loose";
  if (fitted) return "fitted";
  // 只有“否定了合体”而没有说别的，也不能直接当宽松。
  return "unknown";
}

export type EraseFitDecision = {
  fit: EraseFit;
  /** 是否因为证据可信而改成了宽松底衣；false 表示沿用默认的合体底衣。 */
  fromLock: boolean;
  reason: string;
};

/**
 * 从锁定的 fit / silhouette 字段决定底衣类型。
 * 只有可见、置信度达标、且判断一致为宽松时才返回 loose。
 */
export function decideEraseFit(fields: {
  fit?: FitFieldLike;
  silhouette?: FitFieldLike;
} | undefined): EraseFitDecision {
  const usable = [fields?.fit, fields?.silhouette].filter(
    (field): field is FitFieldLike =>
      Boolean(field) &&
      field!.visibility === "visible" &&
      field!.confidence >= ERASE_FIT_MIN_CONFIDENCE,
  );
  if (!usable.length)
    return { fit: "fitted", fromLock: false, reason: "锁定里没有可信的版型或廓形判断，沿用合体底衣" };
  const kinds = usable.map((field) => classify(field.value));
  if (kinds.includes("fitted"))
    return { fit: "fitted", fromLock: true, reason: "产品是合体款，使用合体底衣" };
  if (kinds.includes("loose") && !kinds.includes("unknown"))
    return { fit: "loose", fromLock: true, reason: "产品是宽松款，使用不贴身、没有腰线的底衣" };
  // 一个说宽松、另一个看不出来：只凭一项宽松的证据，宁可保守，用合体底衣。
  if (kinds.includes("loose"))
    return { fit: "fitted", fromLock: false, reason: "松紧证据不一致，沿用合体底衣" };
  return { fit: "fitted", fromLock: false, reason: "松紧无法判断，沿用合体底衣" };
}
