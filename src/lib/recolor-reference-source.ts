import type { TargetColor } from "./db";
import type { RecolorStructureMode } from "./recolor-structure";
import { hasSpecialSurfaceFinish } from "./surface-finish";
import {sharedStripeRecolorRule} from "./color-shared-base";
import { currentReferenceRegionProfile, needsReferenceRegionAnalysis } from "./recolor-region-evidence";
import {
  buildColorMap,
  isCurrentColorVariantAnalysis,
} from "./color-variant-map";
import {
  isComplexColorway,
  normalizedColorName,
  selectedRecolorMainColor,
  unifyColorMapToMainColor,
} from "./color-sets";

export type RecolorReferenceMode = "independent" | "shared" | "selected";

export type RecolorReferenceEvidence = {
  mode: RecolorReferenceMode;
  images: string[];
  primaryImage?: string;
  promptColorName: string;
  promptHex: string;
  colorMap: Record<string, string>;
  designDetails: string[];
  materialFeatures: string;
  structureMode: RecolorStructureMode;
  structureDifferences: string[];
  structureDifferenceConfidence: number;
  /** 色卡里已经选定基本色时，主体色必须由色卡控制；照片只控制局部色区。 */
  mainColorAuthority: "selected" | "reference";
  /** 复杂款完全没有任何图片颜色依据时禁止只凭名称猜色。 */
  requiresImageReference: boolean;
  regionsAnalyzed?: boolean;
};

const unique = (values: Array<string | undefined>) => [
  ...new Set(values.map((value) => value?.trim()).filter(Boolean) as string[]),
];

/**
 * 一个颜色款同一时间只允许一张独立参考图参与分析和生成。
 * 其余图片保留为历史记录，不得作为补充图混入当前任务。
 */
export function activeIndependentReference(color: TargetColor | undefined) {
  const references = color?.referenceImages || [];
  if (!references.length) return undefined;
  return (
    references.find((image) => image.id === color?.primaryReferenceId) ||
    references.find((image) => image.isPrimary) ||
    references
      .slice()
      .sort((a, b) =>
        String(b.uploadedAt || "").localeCompare(String(a.uploadedAt || "")),
      )[0]
  );
}

/**
 * 为某一个颜色款解析唯一的复色证据来源。
 *
 * 只要用户给该颜色款上传了独立参考图，就完全忽略 SKU 级多色参考图和旧裁图；
 * 没有独立参考图时，才回退到该颜色款从共享参考图得到的裁图。
 */
export function resolveRecolorReferenceEvidence(
  color: TargetColor | undefined,
  sharedCrop?: string,
): RecolorReferenceEvidence {
  // 用户取色后的“统一单色”模式不再提供参考图；但带金箔、涂层等特殊表面工艺的款式
  // 必须继续让模型看到参考图，否则材质只剩一句文字，会被画成普通纯色布。
  const keepsSpecialFinish = hasSpecialSurfaceFinish(color?.materialFeatures);
  const hasMultiRegionEvidence = Boolean(
    color?.partRecolor?.enabled ||
      color?.regionPlan?.regions?.some((region) => region.enabled && region.part !== "body") ||
      (color && isComplexColorway(color)) ||
      (color?.colorRegions && color.colorRegions.length > 0),
  );
  const uniformOverride =
    color?.colorSelectionMode === "uniform_override" &&
    !keepsSpecialFinish &&
    !needsReferenceRegionAnalysis(color) &&
    !hasMultiRegionEvidence;
  const activeIndependent = uniformOverride
    ? undefined
    : activeIndependentReference(color);
  const hasIndependent = Boolean(activeIndependent);
  const images = uniformOverride
    ? []
    : hasIndependent
    ? [activeIndependent!.path]
    : [color?.cropImage || sharedCrop].filter((image): image is string =>
        Boolean(image),
      );

  // 旧版分析曾把白色结构底图误当成当前色款。签名未升级的旧结果不得进入生成。
  const hasCurrentAnalysis = isCurrentColorVariantAnalysis(
    color?.referenceAnalysisSignature,
  );
  const profile =
    hasIndependent && hasCurrentAnalysis ? color?.colorProfile : undefined;
  const observedRegions = currentReferenceRegionProfile(color, images[0]);
  // 用户人工取色/改色永远是主体色最高优先级。
  // 独立参考图仍负责刺绣、包边、条纹等局部配色与位置，但不得把主体改回旧识别色。
  const selectedMain = selectedRecolorMainColor(color);
  const selectedMainName = selectedMain?.name || "";
  const selectedMainHex = selectedMain?.hex || "";
  const sharedStripeRule=!hasIndependent&&color&&(!selectedMain||selectedMainHex===color.sharedBase?.hex.toUpperCase())?sharedStripeRecolorRule(color):"";
  const sharedStripeHex=sharedStripeRule?color!.sharedBase!.hex.toUpperCase():"";
  const mainColorAuthority = selectedMain ? "selected" : "reference";
  const independentObservations = hasCurrentAnalysis
    ? unique([
        ...(color?.designOverrides || []),
        ...(profile?.designDifferences || []),
      ])
    : [];
  // 复色永远不允许参考图改款；复杂款只读取真实颜色布局。
  const structureMode: RecolorStructureMode = "same_style";
  const structureDifferences: string[] = [];
  const requiresImageReference =
    !uniformOverride &&
    !images.length && Boolean(color && isComplexColorway(color));
  const mode: RecolorReferenceMode = hasIndependent
    ? "independent"
    : images.length
      ? "shared"
      : "selected";

  const sharedReferenceColorMap: Record<string, string> = {};
  if (!hasIndependent && images.length && (!selectedMain || sharedStripeRule)) {
    const main = sharedStripeHex || color?.hex?.trim() || color?.baseHex?.trim();
    if (main) sharedReferenceColorMap.mainBody = main.toUpperCase();
    const seen = new Map<string, number>();
    for (const region of color?.colorRegions || []) {
      const part = region.part?.trim();
      const value = region.hex?.trim().toUpperCase() || region.colorName?.trim();
      if (!part || !value) continue;
      const count = seen.get(part) || 0;
      seen.set(part, count + 1);
      sharedReferenceColorMap[count ? `${part}${count + 1}` : part] = value;
    }
  }

  return {
    mode,
    images,
    primaryImage: images[0],
    promptColorName:
      selectedMainName || (sharedStripeRule?color!.name:"") ||
      (hasIndependent
        ? profile?.primaryColor || "以当前唯一参考图为准"
        : (images.length
            ? "当前参考图主体色"
            : normalizedColorName(color || { name: "" })) || ""),
    promptHex:
      selectedMainHex || sharedStripeHex ||
      (hasIndependent
        ? profile?.primaryHex || ""
        : color?.hex || color?.baseHex || ""),
    colorMap:
      observedRegions
        ? buildColorMap(observedRegions, selectedMain)
        : hasIndependent && hasCurrentAnalysis
        ? buildColorMap(profile, selectedMain)
        : selectedMain
          ? {
              ...(sharedStripeRule ? sharedReferenceColorMap : {}),
              // 和主体同色的部位（条纹、领口、袖口、下摆）跟着用户选定的主色，不再留着识别时的另一个深浅。
              ...unifyColorMapToMainColor(
                color?.colorMap,
                selectedMainHex,
                color?.baseHex || color?.hex,
              ),
              mainBody: selectedMainHex || selectedMainName,
            }
          : sharedReferenceColorMap,
    designDetails: hasIndependent
      ? independentObservations
      : [...(color?.designDetails || []),...(sharedStripeRule?[sharedStripeRule]:[])],
    materialFeatures: hasIndependent
      ? profile?.fabricAppearance || ""
      : color?.materialFeatures || "",
    structureMode,
    structureDifferences,
    structureDifferenceConfidence: 0,
    mainColorAuthority,
    requiresImageReference,
    regionsAnalyzed: Boolean(observedRegions),
  };
}
