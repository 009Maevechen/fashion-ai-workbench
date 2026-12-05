import type { NormalizedCropRegion, Project } from "./db";
import { assertFormalImageSource, imageSourceVersions } from "./image-sources";

export const poseCropSourceKeys = ["garmentImage", "productFrontImage", "productSideImage", "productBackImage"] as const;
export type PoseCropSourceKey = (typeof poseCropSourceKeys)[number];
export type PoseCropSlot = 1 | 2 | 3;

export function assertPoseReferenceCropSource(project: Project, poseIndex: PoseCropSlot, sourceAssetKey: PoseCropSourceKey, sourceImage: string) {
  if (project.assets[sourceAssetKey] !== sourceImage)
    throw new Error("商品图已更换，请刷新页面后重新框选");
  assertFormalImageSource(sourceImage, "框选商品图");
  const group = project.sheinPoseReference;
  if (group?.templateType === "production_4" && group.slotLocks?.[poseIndex])
    throw new Error(`姿势参考图 ${poseIndex} 已锁定，请先解锁`);
}

export function poseReferenceCropPixels(region: NormalizedCropRegion, width: number, height: number) {
  const left = Math.floor(region.x * width);
  const top = Math.floor(region.y * height);
  const right = Math.min(width, Math.ceil((region.x + region.width) * width));
  const bottom = Math.min(height, Math.ceil((region.y + region.height) * height));
  if (right - left < 2 || bottom - top < 2) throw new Error("框选范围太小，请重新框选完整姿势");
  return { left, top, width: right - left, height: bottom - top };
}

type SheinReference = NonNullable<Project["sheinPoseReference"]>;

function syncExistingCohort(project: Project, poseIndex: PoseCropSlot, images: string[]) {
  const group = project.sheinPoseReference;
  if (!group) return {};
  const index = poseIndex - 1;
  const isProduction = group.templateType === "production_4";
  if (!isProduction && group.savedImagePaths[index] !== project.assets.poseReferenceImages?.[index]) return {};
  const sources = group.sourceImageUrls.slice();
  sources[index] = "";
  const descriptions = group.poseDescriptions.slice();
  descriptions[index] = `姿势 ${String(poseIndex).padStart(2, "0")}`;
  const updated: SheinReference = {
    ...group, savedImagePaths: images, sourceImageUrls: sources, poseDescriptions: descriptions,
    version: (group.version || 0) + 1, confirmedAt: undefined,
  };
  if (isProduction) {
    const modelReference = project.assets.modelReferenceImage || group.modelReferencePath || "";
    const productionSources = Array.from({ length: 4 }, (_, slot) => group.slotSources?.[slot]?.sourceUrl || group.productionSourceImageUrls?.[slot] || "");
    productionSources[poseIndex] = "";
    updated.productionImagePaths = [modelReference, ...images];
    updated.productionSourceImageUrls = productionSources;
    updated.slotSources = productionSources.map((sourceUrl, slot) => {
      if (slot === poseIndex) return { kind: "manual", rightsNote: "用户从本项目商品图手动框选，作为姿势参考。" };
      return group.slotSources?.[slot] || (sourceUrl
        ? { kind: "shein", sourceUrl, productUrl: group.productUrl, rightsNote: group.usageRights || "外部商品图仅作为姿势参考。" }
        : { kind: "manual", rightsNote: "用户手动上传素材。" });
    });
  }
  return { sheinPoseReference: updated };
}

export function poseReferenceCropPatch(project: Project, poseIndex: PoseCropSlot, url: string, id: string, now: string): Partial<Project> {
  const index = poseIndex - 1;
  const images = Array.from({ length: 3 }, (_, slot) => slot === index ? url : project.assets.poseReferenceImages?.[slot] || "");
  const pose = project.settings.pose;
  const previous = (project.poseReferenceInputs || []).find(reference => reference.poseIndex === poseIndex);
  const versions = project.assetImageVersions?.poseReferenceImages;
  const referenceVersions = Array.isArray(versions) ? [...versions] : [];
  referenceVersions[index] = imageSourceVersions(url, url);
  return {
    assets: { ...project.assets, poseReferenceImages: images },
    assetImageVersions: { ...project.assetImageVersions, poseReferenceImages: referenceVersions },
    poseReferenceInputs: [
      ...(project.poseReferenceInputs || []).filter(reference => reference.poseIndex !== poseIndex),
      { id: previous?.id || id, poseIndex, imagePath: url, createdAt: previous?.createdAt || now, updatedAt: now },
    ].sort((a, b) => a.poseIndex - b.poseIndex),
    poseReviewStates: { ...project.poseReviewStates, [String(poseIndex)]: "pending" },
    ...(!project.confirmedPoseImages?.length ? { stepStatuses: { ...project.stepStatuses, "3": "ready" } } : {}),
    selectedPoseTemplateGroupId: undefined,
    poseTemplateSnapshot: undefined,
    settings: { ...project.settings, pose: {
      ...(pose || { mode: "standard", shotType: "全身", face: false, background: true, detailRequirements: "",
        sourceMode: project.confirmedTryonImage ? "confirmed" : "standalone" }),
      referenceMode: "upload",
      poseInstructions: images.map((_, slot) => slot === index ? "" : pose?.poseInstructions?.[slot] || ""),
      referenceAnalyses: pose?.referenceAnalyses?.filter(analysis => images.includes(analysis.referenceImage)),
    } },
    ...syncExistingCohort(project, poseIndex, images),
  };
}
