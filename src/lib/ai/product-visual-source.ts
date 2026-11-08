import type { ProjectAssets } from "@/lib/db";
import type { NormalizedProductVisualDetection } from "./product-visual-regions-normalize";

/**
 * 细节定位应从已经框选出的服装主体开始。商品原图经常同时包含模特、裤子、
 * 文字和多色拼图；在已有主体裁图时继续使用整图，会让视觉模型把人体或搭配
 * 单品误当成目标服装细节。
 */
export function selectProductVisualSource(
  assets: Pick<
    ProjectAssets,
    "garmentCropImage" | "garmentEnhancedImage" | "garmentImage"
  >,
) {
  return assets.garmentCropImage
    || assets.garmentEnhancedImage
    || assets.garmentImage;
}

/**
 * 拼版图只有在模型明确给出完整、正面且主体覆盖足够的服装框时，才允许先
 * 裁成聚焦主体。右侧模特小图、局部细节和低置信度框都不能进入这条路径。
 */
export function selectReliableFrontFocus(
  candidates: NormalizedProductVisualDetection,
) {
  return candidates.regions.find((region) => {
    const area = region.boundingBox.width * region.boundingBox.height;
    return region.type === "frontView"
      && region.usableForGeneration
      && region.confidence >= 0.82
      && region.viewDirection === "front"
      && region.targetCoverage >= 0.65
      && region.boundingBox.width >= 0.16
      && region.boundingBox.height >= 0.4
      && area >= 0.08;
  });
}

/**
 * garmentCropImage 已经是用户或上游流程真实框选并持久化的服装主体。
 * 它可以可靠承担“完整正面”的来源，但不能仅凭固定位置推断领口、袖口、
 * 下摆、车线或面料。语义细节必须来自视觉模型实际定位并通过裁片二次审核；
 * 模型没有可靠证据时宁可留空，让用户手动框选或上传。
 */
export function ensureFocusedGarmentRegions(
  detection: NormalizedProductVisualDetection,
  hasFocusedGarmentSource: boolean,
): NormalizedProductVisualDetection {
  if (!hasFocusedGarmentSource) return detection;
  const regions = [...detection.regions];
  const present = new Set(regions.map((region) => region.type));
  if (!present.has("frontView")) {
    regions.push({
      type: "frontView",
      label: "已框选服装主体正面",
      confidence: 0.9,
      boundingBox: { x: 0, y: 0, width: 1, height: 1 },
      needsReview: true,
      reason: "复用已保存的真实服装主体裁图；只确认完整正面，不从固定坐标猜测任何局部细节",
      usableForGeneration: true,
      visibleEvidence: "裁图来自已保存的真实服装主体图片",
      viewDirection: "front",
      targetCoverage: 1,
    });
  }
  const acceptedTypes = new Set(regions.map((region) => region.type));
  return {
    regions,
    missing: detection.missing.filter((item) => !acceptedTypes.has(item.type)),
  };
}
