import type { TargetColor } from "./db";
import { colorDistance } from "./color-palette";
import { familyFromHex } from "./color-count-audit";
import { rewriteSurfaceFinishBaseColor } from "./surface-finish";
import {isAutomaticStripeName,stripeVariantName} from "./color-shared-base";
import { isButtonColorPart, isComplexColorPart } from "./ai/color-analysis-normalize";
import { usesPartRecolor } from "./part-recolor";

export type AnalyzedGarmentColor = {
  name: string;
  generationName?: string;
  hex: string;
  trimColorName?: string;
  trimHex?: string;
  trimPart?: string;
  confidence?: number;
  designDetails?: string[];
  materialFeatures?: string;
  colorRegions?: TargetColor["colorRegions"];
  isUniformColor?: boolean;
  uniformColorConfidence?: number;
  occlusion?: TargetColor["occlusion"];
  occlusionPolicy?: TargetColor["occlusionPolicy"];
  occlusionReason?: string;
  styleRelation?: TargetColor["styleRelation"];
  structureMode?: TargetColor["structureMode"];
  structureDifferenceConfidence?: number;
  structureDifferences?: string[];
  needsReview?: boolean;
  reviewReason?: string;
  cropImage?: string;
  cropRegion?: { x: number; y: number; width: number; height: number };
};

const trimEdgeLabel = (trim?: string) => {
  const value = trim?.trim();
  return value?.endsWith("边")
    ? value
    : value?.endsWith("色")
      ? `${value.slice(0, -1)}边`
      : value
        ? `${value}边`
        : "";
};

export function analyzedColorName(
  color: Pick<
    AnalyzedGarmentColor,
    "name" | "trimColorName" | "trimPart" | "generationName"
  >,
) {
  if (
    isButtonColorPart(color.trimPart) ||
    /扣子|纽扣|钮扣/.test(color.generationName || "")
  )
    return color.name.trim();
  if (color.generationName?.trim()) return color.generationName.trim();
  const main = color.name.trim(),
    trimLabel = trimEdgeLabel(color.trimColorName);
  return trimLabel && !main.endsWith(trimLabel) ? `${main}${trimLabel}` : main;
}

/** 将重新识别到的边饰/局部配色写回已有色卡，同时保留已有生成结果。 */
export function mergeAnalyzedColorDetails(
  existing: TargetColor[],
  analyzed: AnalyzedGarmentColor[],
  maximumDistance = 12,
) {
  const claimed = new Set<number>();
  const colors = existing.map((color) => {
    if (!color.hex) return color;
    let match = -1,
      best = Number.POSITIVE_INFINITY;
    analyzed.forEach((candidate, index) => {
      if (claimed.has(index)) return;
      const distance = colorDistance(color.hex!, candidate.hex);
      if (distance < best) {
        best = distance;
        match = index;
      }
    });
    if (match < 0 || best > maximumDistance) return color;
    claimed.add(match);
    const candidate = analyzed[match];
    const preserveManualStructure =
      color.manualReviewConfirmed && Boolean(color.structureMode);
    const buttonOnly = isButtonColorPart(candidate.trimPart);
    return {
      ...color,
      name: analyzedColorName(candidate),
      trimColorName: buttonOnly
        ? undefined
        : candidate.trimColorName || color.trimColorName,
      trimHex: buttonOnly ? undefined : candidate.trimHex || color.trimHex,
      trimPart: buttonOnly ? undefined : candidate.trimPart || color.trimPart,
      designDetails: candidate.designDetails?.length
        ? candidate.designDetails
        : color.designDetails,
      materialFeatures: candidate.materialFeatures || color.materialFeatures,
      colorRegions: candidate.colorRegions?.length
        ? candidate.colorRegions
        : color.colorRegions,
      isUniformColor: candidate.isUniformColor ?? color.isUniformColor,
      uniformColorConfidence:
        candidate.uniformColorConfidence ?? color.uniformColorConfidence,
      occlusion: candidate.occlusion || color.occlusion,
      occlusionPolicy: candidate.occlusionPolicy || color.occlusionPolicy,
      occlusionReason: candidate.occlusionReason || color.occlusionReason,
      styleRelation: preserveManualStructure
        ? color.styleRelation
        : candidate.styleRelation || color.styleRelation,
      structureMode: preserveManualStructure
        ? color.structureMode
        : candidate.structureMode || color.structureMode || "same_style",
      structureDifferenceConfidence: preserveManualStructure
        ? color.structureDifferenceConfidence
        : (candidate.structureDifferenceConfidence ??
          color.structureDifferenceConfidence),
      structureDifferences: preserveManualStructure
        ? color.structureDifferences
        : candidate.structureDifferences?.length
          ? candidate.structureDifferences
          : color.structureDifferences,
      designConfidence: candidate.confidence ?? color.designConfidence,
      designNeedsReview: preserveManualStructure
        ? false
        : Boolean(
            candidate.needsReview ||
            (candidate.confidence ?? 1) < 0.65 ||
            !(color.cropImage || candidate.cropImage),
          ),
      designReviewReason: preserveManualStructure
        ? undefined
        : candidate.reviewReason || color.designReviewReason,
      cropImage: color.cropImage || candidate.cropImage,
      cropRegion: color.cropRegion || candidate.cropRegion,
    };
  });
  return {
    colors,
    unmatched: analyzed.filter((_, index) => !claimed.has(index)),
  };
}

export function normalizedColorName(
  color: Pick<TargetColor, "name" | "userConfirmedName">,
) {
  return (color.userConfirmedName?.trim() || color.name?.trim() || "").trim();
}

/**
 * 用户取色或在色板中改色后，新颜色整体接管当前色款。
 * AI 旧名称、旧 HEX、旧局部配色、旧色彩档案和旧输出名全部失效；
 * 参考图和款式结构仍保留，但参考图不再把旧颜色注入后续生成。
 */
export function userSelectedMainColorPatch(
  color: Pick<TargetColor, "colorMap"> &
    Partial<
      Pick<
        TargetColor,
        | "structureMode"
        | "structureDifferences"
        | "materialFeatures"
        | "designDetails"
        | "colorRegions"
        | "isUniformColor"
        | "hex"
        | "baseHex"
        | "trimColorName"
        | "trimHex"
        | "trimPart"
      >
    >,
  selection: Pick<
    TargetColor,
    "name" | "baseHex" | "hex" | "colorAdjustment"
  >,
): Partial<TargetColor> {
  const name = selection.name.trim();
  const baseHex = selection.baseHex?.trim().toUpperCase() || "";
  const hex = selection.hex?.trim().toUpperCase() || "";
  if (!name) throw new Error("请先填写取色后的颜色名称");
  if (!/^#[0-9A-F]{6}$/.test(hex))
    throw new Error("取色结果不是有效的 6 位 HEX 颜色");
  // 换主色之前的主体色：局部配色里和它同一种颜色的部位（条纹、领口、袖口、下摆）要一起换成新主色。
  const previousMain = (color.colorMap?.mainBody || color.hex || color.baseHex || "").toUpperCase();
  const previousMainHex = /^#[0-9A-F]{6}$/.test(previousMain) ? previousMain : undefined;
  const hasExistingTrim = Boolean(color.trimColorName || color.trimHex || color.trimPart);
  return {
    name,
    userConfirmedName: name,
    outputName: name,
    baseHex: /^#[0-9A-F]{6}$/.test(baseHex) ? baseHex : hex,
    hex,
    userConfirmedHex: hex,
    colorAdjustment: selection.colorAdjustment,
    colorSelectionMode: "uniform_override",
    sampledStripe: undefined,
    colorMap: unifyColorMapToMainColor(color.colorMap, hex, previousMainHex),
    colorProfile: {
      primaryColor: name,
      primaryHex: hex,
      secondaryColors: [],
      trimColors: [],
      buttonColors: [],
      printColors: [],
      confidence: 1,
    },
    // 只替换主体色时，保留该款已有的条纹/包边辅色，不能因为微调主色把黑色/白色条纹抹掉。
    trimColorName: color.trimColorName,
    trimHex: color.trimHex,
    trimPart: color.trimPart,
    // 只替换主色，款式的其余部分保持原样：材质、设计细节、局部配色位置都是这件衣服的一部分，
    // 不能因为换了主色就变成“普通纯色款”。特殊表面工艺（金箔、涂层等）更不能被抹掉。
    colorRegions: unifyRegionsToMainColor(color.colorRegions, name, hex, previousMainHex),
    isUniformColor: hasExistingTrim ? false : (color.isUniformColor ?? true),
    uniformColorConfidence: 1,
    designDetails: color.designDetails ?? [],
    designOverrides: [],
    referenceNeedsReview: false,
    referenceAnalysisSignature: undefined,
    variantConfidence: 1,
    occlusion: "none",
    occlusionPolicy: "extend_uniform",
    occlusionReason: undefined,
    // 材质描述保留（织法、厚薄、光泽、金箔/涂层等），只把其中的“底布颜色”改成新取的颜色。
    materialFeatures: rewriteSurfaceFinishBaseColor(color.materialFeatures, name, hex),
    // 待确认原因和识别置信度是针对旧识别结果写的，取色后不再成立。
    designReviewReason: undefined,
    // “待确认”如果是因为旧颜色的像素色差或遮挡，用户取色后就不成立了；
    // 但款式被标成“明确差异”却没写差异内容时，这是结构问题，吸色不能顺手放行。
    designNeedsReview:
      color.structureMode === "explicit_variant" &&
      !color.structureDifferences?.length,
    designConfidence: undefined,
  };
}

/** 把待确认的颜色款和真实原因一起告诉用户，避免只报“还有1个”却无法定位。 */
export function colorReferenceReviewMessage(
  color: Pick<
    TargetColor,
    | "name"
    | "userConfirmedName"
    | "designReviewReason"
    | "referenceNeedsReview"
    | "occlusion"
    | "occlusionReason"
    | "designConfidence"
  >,
) {
  const name = normalizedColorName(color) || "未命名颜色";
  const reason = color.designReviewReason?.trim() || color.occlusionReason?.trim();
  if (reason) return `${name}：${reason}`;
  if (color.referenceNeedsReview)
    return `${name}：主体色或局部配色证据存在冲突`;
  if (color.occlusion === "heavy") return `${name}：参考图遮挡较重`;
  if (color.occlusion === "partial") return `${name}：参考图存在局部遮挡`;
  // 不显示“识别置信度 X%”：那个数字是模型自报值，并不是识别正确的概率。
  return `${name}：参考规则尚未人工确认`;
}

/** 轻微挂拍遮挡但证据充分的普通同款，可安全沿用原款结构并延展主体色。 */
export function canAutoAcceptPartialColorReference(
  color: Pick<
    TargetColor,
    | "cropImage"
    | "designConfidence"
    | "occlusion"
    | "structureMode"
    | "structureDifferences"
    | "trimPart"
    | "trimColorName"
    | "trimHex"
    | "colorRegions"
    | "referenceNeedsReview"
  >,
) {
  return Boolean(
    color.cropImage &&
      color.occlusion === "partial" &&
      (color.designConfidence ?? 0) >= 0.8 &&
      !color.referenceNeedsReview &&
      (color.structureMode || "same_style") === "same_style" &&
      !color.structureDifferences?.length &&
      !isComplexColorway(color),
  );
}
/**
 * 只有真正经过人工改色/取色的色卡才拥有主体色最高优先级。
 *
 * manualReviewConfirmed 只表示用户确认了“同款结构/裁图范围”，不代表用户
 * 人工选定了 HEX。把它当成色值锁定会将 AI 的拍摄色差识别结果误升级为“用户颜色”，
 * 导致实际参考图失去最高优先级。
 */
export function selectedRecolorMainColor(
  color:
    | Pick<
        TargetColor,
        | "name"
        | "userConfirmedName"
        | "userConfirmedHex"
        | "baseHex"
        | "hex"
        | "colorAdjustment"
        | "manualReviewConfirmed"
      >
    | undefined,
) {
  if (!color) return undefined;
  const manuallySelected = Boolean(
    color.userConfirmedName?.trim() ||
    color.userConfirmedHex?.trim() ||
    color.colorAdjustment,
  );
  if (!manuallySelected) return undefined;
  return {
    name: normalizedColorName(color),
    hex: (
      color.userConfirmedHex?.trim() ||
      color.hex?.trim() ||
      color.baseHex?.trim() ||
      ""
    ).toUpperCase(),
  };
}
export function isComplexColorway(
  color: Pick<
    TargetColor,
    | "trimPart"
    | "trimColorName"
    | "trimHex"
    | "colorRegions"
    | "structureMode"
    | "structureDifferences"
  >,
) {
  return (
    color.structureMode === "explicit_variant" ||
    Boolean(color.structureDifferences?.length) ||
    Boolean(
      isComplexColorPart(color.trimPart) &&
        (color.trimColorName?.trim() || color.trimHex?.trim()),
    ) ||
    Boolean(
      color.colorRegions?.some((region) => isComplexColorPart(region.part)),
    )
  );
}
export function recolorColorName(
  color: Pick<
    TargetColor,
    "name" | "trimColorName" | "trimPart" | "outputName"
  > & Partial<Pick<TargetColor,"sharedBase"|"colorRegions"|"trimHex"|"colorSelectionMode"|"sampledStripe">>,
) {
  const manual = color.outputName?.trim();
  if (color.sampledStripe) return manual || `${color.sampledStripe.name}条纹`;
  const stripeName=color.sharedBase?stripeVariantName(color):undefined;
  const mainName=normalizedColorName(color);
  // 兼容已保存的旧识别名，保留用户另外填写的自定义输出名。
  if(stripeName&&isAutomaticStripeName(manual,mainName,stripeName))return stripeName;
  if (isButtonColorPart(color.trimPart) || /扣子|纽扣|钮扣/.test(manual || ""))
    return normalizedColorName(color);
  if (manual) return manual;
  const main = normalizedColorName(color),
    trim = color.trimColorName?.trim();
  if (!isComplexColorway(color as TargetColor)) return main;
  const trimLabel = trimEdgeLabel(trim);
  return trimLabel && !main.endsWith(trimLabel) ? `${main}${trimLabel}` : main;
}
const MANUAL_TRIM_SUFFIXES = [
  "冷白",
  "米白",
  "纯白",
  "纯黑",
  "深棕",
  "咖啡",
  "巧克力",
  "黑",
  "白",
  "棕",
  "灰",
  "红",
  "粉",
  "蓝",
  "绿",
  "金",
  "银",
];
const MANUAL_TRIM_HEX: Record<string, string> = {
  黑: "#101010",
  纯黑: "#101010",
  白: "#F4F6F5",
  纯白: "#F4F6F5",
  冷白: "#F4F6F5",
  米白: "#EDE8DC",
};

/** 手动输出名称拥有最高优先级，例如“深卡其色黑边”必须覆盖自动识别残留的白色边饰。 */
export function recolorGenerationTrim(
  color: Pick<
    TargetColor,
    | "outputName"
    | "trimColorName"
    | "trimHex"
    | "trimPart"
    | "colorRegions"
    | "structureMode"
    | "structureDifferences"
  >,
) {
  if (
    isButtonColorPart(color.trimPart) ||
    !isComplexColorway(color as TargetColor)
  )
    return { trimColorName: "", trimHex: "" };
  const manual = color.outputName?.trim() || "";
  const suffix = MANUAL_TRIM_SUFFIXES.find((name) =>
    manual.endsWith(`${name}边`),
  );
  if (!suffix)
    return {
      trimColorName: color.trimColorName?.trim() || "",
      trimHex: color.trimHex?.trim() || "",
    };
  return {
    trimColorName: suffix.endsWith("色") ? suffix : `${suffix}色`,
    trimHex: MANUAL_TRIM_HEX[suffix] || "",
  };
}
export function colorResultCount(color: Pick<TargetColor, "poseResults">) {
  return new Set((color.poseResults || []).filter(Boolean)).size;
}
export function expectedColorResultCount(
  color: Pick<TargetColor, "sourceCount">,
) {
  return color.sourceCount && color.sourceCount >= 2 && color.sourceCount <= 4
    ? color.sourceCount
    : 3;
}
export function isColorSetComplete(color: TargetColor) {
  return Boolean(
    normalizedColorName(color) &&
    color.status === "confirmed" &&
    colorResultCount(color) === expectedColorResultCount(color),
  );
}
export function duplicateColorNames(colors: TargetColor[]) {
  const counts = new Map<string, number>();
  for (const color of colors) {
    const name = recolorColorName(color).toLocaleLowerCase();
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return new Set(
    [...counts].filter(([, count]) => count > 1).map(([name]) => name),
  );
}
export function colorSetIssue(
  color: TargetColor,
  duplicates = duplicateColorNames([color]),
) {
  const name = recolorColorName(color);
  if (!name) return "需要命名";
  if (duplicates.has(name.toLocaleLowerCase())) return "名称重复";
  const count = colorResultCount(color);
  const partMode = usesPartRecolor(color);
  if (!partMode && !color.hex && !color.baseHex && !color.cropImage && count === 0)
    return "需要设置颜色";
  if (
    !partMode &&
    !(color.referenceImages?.length || color.cropImage) &&
    isComplexColorway(color) &&
    count === 0
  )
    return "复杂款需要颜色参考图";
  const expected = expectedColorResultCount(color);
  if (count < expected) return `复色结果 ${count}/${expected}`;
  if (color.status !== "confirmed")
    return color.status === "stale" ? "需要重新生成" : "等待确认";
  return "已完成";
}

/**
 * 用户选定（或预设）了主体色之后，衣服上“本来和主体同一种颜色”的部位——条纹、领口、袖口、下摆、
 * 罗纹——必须一起用这个主体色，不能还留着识别时测到的另一个深浅。例如目标是 #6A1022，
 * 条纹和领口罗纹却还写着识别时的 #8B2F3A，模型同时收到两个红色，就会画出深浅不一的衣服。
 *
 * 判断标准：局部颜色与“旧主体色”同色系（或色差很小）才跟着换；白色条纹、黑色包边、
 * 金属扣这类本来就是另一种颜色的部位保持不变。
 */
export function unifyRegionsToMainColor<
  T extends { part: string; colorName: string; hex?: string },
>(
  regions: T[] | undefined,
  mainName: string,
  newMainHex: string,
  previousMainHex?: string,
): T[] {
  const list = regions || [];
  const target = newMainHex.trim().toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(target)) return list;
  const mainFamily = familyFromHex(target);
  const previousFamily = previousMainHex ? familyFromHex(previousMainHex) : undefined;
  const neutral = new Set(["white", "gray", "black"]);
  const mainIsNeutral = Boolean(mainFamily && neutral.has(mainFamily));
  // 找出“和主体色是同一种颜色”的局部：色系相同或接近。
  // 主色是有彩色（红、蓝、卡其……）时，黑白灰的部位是对比色（白条纹、黑包边），不跟随；
  // 主色本身就是黑/白/灰时，同一种灰的领口、袖口、下摆则必须和主色一致。
  const follows = (hex?: string) => {
    if (!hex || !/^#[0-9A-F]{6}$/i.test(hex)) return false;
    const family = familyFromHex(hex);
    if (!family) return false;
    if (neutral.has(family)) {
      // 白色条纹这类对比色：主色是灰色时，只有灰色部位跟随，白、黑仍保持。
      return mainIsNeutral && family === mainFamily && colorDistance(hex, target) < 45;
    }
    if (family === mainFamily || family === previousFamily) return true;
    return colorDistance(hex, target) < 28 || (previousMainHex ? colorDistance(hex, previousMainHex) < 28 : false);
  };
  return list.map((region) =>
    !/纽扣|鈕扣|扣子|buttons?|五金|拉链|zipper|hardware/i.test(region.part) && follows(region.hex)
      ? { ...region, hex: target, colorName: mainName }
      : region,
  );
}

/** 部位颜色映射同样处理：和主体同色系的部位跟着主体色走，其余（白色条纹、黑色包边等）保持原值。 */
export function unifyColorMapToMainColor(
  colorMap: Record<string, string> | undefined,
  newMainHex: string,
  previousMainHex?: string,
): Record<string, string> {
  const target = newMainHex.trim().toUpperCase();
  const map = { ...(colorMap || {}) };
  if (!/^#[0-9A-F]{6}$/.test(target)) return map;
  const unified = unifyRegionsToMainColor(
    Object.entries(map)
      .filter(([part]) => part !== "mainBody" && part !== "buttons")
      .map(([part, hex]) => ({ part, colorName: part, hex })),
    "",
    target,
    previousMainHex,
  );
  for (const item of unified) if (item.hex) map[item.part] = item.hex;
  map.mainBody = target;
  return map;
}
