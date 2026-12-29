import "server-only";
import { analyzePoseGeometry, formatStructuredPoseConstraints, type StructuredPoseAnalysis } from "../pose-geometry-analysis";
import { retargetPoseSkeleton, type RetargetedPoseResult } from "../pose-retargeting";
import { verifyPoseSkeletonMatch, type PoseSkeletonVerification } from "../pose-skeleton-verification";
import type { PoseDetectionRecord } from "../pose-skeleton";
import { detectPoseSkeleton, dwposeModelStatus } from "./pose-skeleton-detector";

export type PoseSkeletonGuidance = {
  referenceRecord: PoseDetectionRecord;
  sourceRecord?: PoseDetectionRecord;
  geometry: StructuredPoseAnalysis | null;
  retargeted?: RetargetedPoseResult;
  constraintsText: string;
};

/**
 * 为三姿势生成链路准备真实骨骼几何约束（带内容哈希缓存，绝不重复推理同一张图）。
 * 若本地 ONNX 模型未就绪或图片无人，返回 null 并由上层平滑回退到现有链路。
 */
export async function preparePoseSkeletonGuidance(
  sourceModelImage: string | undefined,
  poseReferenceImage: string,
  savedReferenceSkeleton?: PoseDetectionRecord | null,
): Promise<PoseSkeletonGuidance | null> {
  if (!dwposeModelStatus().ready) return null;
  try {
    const useSaved =
      savedReferenceSkeleton &&
      savedReferenceSkeleton.sourceImage === poseReferenceImage &&
      savedReferenceSkeleton.manuallyAdjusted &&
      savedReferenceSkeleton.primaryPerson;
    const [referenceRecord, sourceRecord] = await Promise.all([
      useSaved ? Promise.resolve(savedReferenceSkeleton) : detectPoseSkeleton(poseReferenceImage),
      sourceModelImage && sourceModelImage !== poseReferenceImage
        ? detectPoseSkeleton(sourceModelImage).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    const geometry = analyzePoseGeometry(referenceRecord);
    const retargeted =
      sourceRecord?.primaryPerson && referenceRecord.primaryPerson
        ? retargetPoseSkeleton(
            sourceRecord.primaryPerson,
            referenceRecord.primaryPerson,
            referenceRecord.width,
            referenceRecord.height,
          )
        : undefined;
    const constraintsText = geometry ? formatStructuredPoseConstraints(geometry) : "";
    return {
      referenceRecord,
      sourceRecord,
      geometry,
      retargeted,
      constraintsText,
    };
  } catch {
    return null;
  }
}

/**
 * 生成后真实骨骼精准验收：对生成结果再次执行 DWPose 133 点检测，
 * 优先与“重定向后的目标骨骼”比对（无原模特骨骼时与参考骨骼比对），
 * 独立计算动作匹配度与构图匹配度，执行关键错误否决并生成针对性修正建议。
 */
export async function verifyGeneratedPoseSkeleton(
  sourceModelImage: string | undefined,
  poseReferenceImage: string,
  outputImage: string,
  savedReferenceSkeleton?: PoseDetectionRecord | null,
  referenceAnalysis?: {
    cameraAngle?: "high_angle" | "eye_level" | "low_angle" | "unknown";
    perspectiveForeshortening?: "strong" | "moderate" | "minimal" | "unknown";
    outOfFrameParts?: string[];
  },
): Promise<PoseSkeletonVerification | undefined> {
  if (!dwposeModelStatus().ready) return undefined;
  const useSaved =
    savedReferenceSkeleton &&
    savedReferenceSkeleton.sourceImage === poseReferenceImage &&
    savedReferenceSkeleton.manuallyAdjusted &&
    savedReferenceSkeleton.primaryPerson;
  const [targetRecord, outputRecord, sourceRecord] = await Promise.all([
    useSaved ? Promise.resolve(savedReferenceSkeleton) : detectPoseSkeleton(poseReferenceImage),
    detectPoseSkeleton(outputImage),
    sourceModelImage && sourceModelImage !== poseReferenceImage
      ? detectPoseSkeleton(sourceModelImage).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  const retargeted =
    sourceRecord?.primaryPerson && targetRecord.primaryPerson
      ? retargetPoseSkeleton(
          sourceRecord.primaryPerson,
          targetRecord.primaryPerson,
          targetRecord.width,
          targetRecord.height,
        )
      : undefined;

  return verifyPoseSkeletonMatch({
    targetRecord,
    outputRecord,
    targetSkeletonOverride: retargeted?.skeleton || null,
    retargetedComparison: Boolean(retargeted),
    referenceAnalysis,
  });
}
