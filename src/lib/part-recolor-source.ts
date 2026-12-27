import "server-only";
import type { Project, TargetColor } from "./db";
import { activeIndependentReference } from "./recolor-reference-source";

type CropBox = NonNullable<TargetColor["cropRegion"]>;

/**
 * 解析局部差异色对比所需的「底图」与「该色款参考图 + 可选裁切框」。
 * 优先使用色款独立参考图，其次使用已裁好的色款裁图，再次用共享颜色参考图 + cropRegion。
 */
export function resolvePartComparisonTarget(
  project: Project,
  color: TargetColor,
): {
  baseImage: string;
  colorReferenceImage: string;
  cropRegion?: CropBox;
  sourceKind: "independent" | "crop" | "shared_box" | "shared";
} {
  const baseImage =
    project.confirmedPoseImages?.find(Boolean) ||
    project.assets.standaloneRecolorPoseImages?.find(Boolean);
  if (!baseImage) {
    throw new Error("请先确认三姿势底图，再识别不同的部位");
  }

  const independent = activeIndependentReference(color);
  if (independent?.path) {
    return {
      baseImage,
      colorReferenceImage: independent.path,
      sourceKind: "independent",
    };
  }

  if (color.cropImage) {
    return {
      baseImage,
      colorReferenceImage: color.cropImage,
      sourceKind: "crop",
    };
  }

  const sharedRef =
    project.assets.colorReferenceCropImage || project.assets.colorReferenceImage;
  if (sharedRef) {
    return {
      baseImage,
      colorReferenceImage: sharedRef,
      cropRegion: color.cropRegion,
      sourceKind: color.cropRegion ? "shared_box" : "shared",
    };
  }

  throw new Error("请先上传颜色参考图或该色款独立参考图，再识别局部差异色");
}
