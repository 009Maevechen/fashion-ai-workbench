/**
 * 特殊表面工艺：金属涂层、烫金/银箔、珠光、闪粉、亮片、漆皮、PU 涂层等。
 * 这类面料的外观是“底布颜色 + 表面涂层颜色与反光”，不能用一个纯色 HEX 代表，
 * 识别、生成和验收都要把它当成必须保留的材质，而不是光线造成的高光。
 */
export type SurfaceFinish =
  | "none"
  | "metallic"
  | "foil"
  | "pearlescent"
  | "glitter"
  | "sequin"
  | "patent"
  | "coated";

export const SURFACE_FINISH_LABELS: Record<Exclude<SurfaceFinish, "none">, string> = {
  metallic: "金属感涂层",
  foil: "烫金/烫银箔面",
  pearlescent: "珠光涂层",
  glitter: "闪粉",
  sequin: "亮片",
  patent: "漆皮/镜面",
  coated: "PU/涂层面",
};

/** 识别结果写入 materialFeatures 的统一前缀，后续环节据此判断。 */
export const SURFACE_FINISH_PREFIX = "表面工艺：";

const FINISH_TEXT =
  /表面工艺：|涂层|烫金|烫银|金箔|银箔|箔面|镭射|珠光|闪粉|亮片|漆皮|镜面|金属感|金属光泽|金属涂|metallic|foil|coated|pearl|glitter|sequin|lam[eé]|patent/i;

export function hasSpecialSurfaceFinish(text: string | undefined | null) {
  return Boolean(text && FINISH_TEXT.test(text));
}

export function surfaceFinishMaterialText(input: {
  surfaceFinish: SurfaceFinish;
  baseColorName?: string;
  baseHex?: string;
  coatingColorName?: string;
  coatingHex?: string;
  coatingCoverage?: string;
  materialFeatures?: string;
}) {
  if (input.surfaceFinish === "none") return input.materialFeatures || "";
  const base = [input.baseColorName, input.baseHex].filter(Boolean).join(" ");
  const coating = [input.coatingColorName, input.coatingHex].filter(Boolean).join(" ");
  const head = `${SURFACE_FINISH_PREFIX}${SURFACE_FINISH_LABELS[input.surfaceFinish]}${base ? `；底布：${base}` : ""}${coating ? `；涂层：${coating}` : ""}${input.coatingCoverage ? `；覆盖方式：${input.coatingCoverage}` : ""}`;
  const rest = (input.materialFeatures || "").trim();
  return rest && !rest.startsWith(SURFACE_FINISH_PREFIX) ? `${head}。${rest}` : head;
}

/**
 * 用户重新选了主色：特殊表面工艺款只替换“底布”颜色，涂层颜色、覆盖方式和织法厚薄原样保留，
 * 这样吸色后仍是“同一块金箔牛仔，只是底布换了颜色”，而不是普通纯色布。
 * 没有特殊工艺的材质描述不含颜色信息，原样返回。
 */
export function rewriteSurfaceFinishBaseColor(
  materialFeatures: string | undefined,
  baseColorName: string,
  baseHex: string,
) {
  const text = (materialFeatures || "").trim();
  if (!text || !hasSpecialSurfaceFinish(text)) return text || undefined;
  const base = [baseColorName.trim(), baseHex.trim().toUpperCase()].filter(Boolean).join(" ");
  const segment = /底布：[^；。]*/;
  if (segment.test(text)) return text.replace(segment, `底布：${base}`);
  const head = text.startsWith(SURFACE_FINISH_PREFIX) ? text.search(/[；。]|$/) : -1;
  return head > 0 ? `${text.slice(0, head)}；底布：${base}${text.slice(head)}` : `${SURFACE_FINISH_PREFIX}特殊表面工艺；底布：${base}。${text}`;
}
