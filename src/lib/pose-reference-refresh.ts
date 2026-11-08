import type { PoseReferenceAnalysis } from "./db";

export const NEUTRAL_POSE_INSTRUCTION =
  "姿势、景别、裁切与相机机位完全以本张姿势参考图为准，逐关节复刻，不得凭文字推测。";

type RefreshProject = {
  assets: { poseReferenceImages?: string[] };
  poseTemplateSnapshot?: { poses: Array<{ referenceImagePath: string }> };
  settings: { pose?: { referenceAnalyses?: PoseReferenceAnalysis[] } };
};

/**
 * 单张重新生成会复用旧任务冻结的载荷。用户之后替换了某张姿势参考图时，
 * 旧文件已被移入回收站，旧文字描述也不再对应新图，所以必须按项目当前的
 * 参考图重新取值；参考图没变的槽位保持原描述，变了的槽位只在有对应识别结果时
 * 才用识别描述，否则退回中性描述，由参考图本身决定姿势。
 */
export function refreshPoseReferencePayload(
  payload: { poseReferenceImages?: unknown; poseInstructions?: unknown; referenceMode?: unknown },
  project: RefreshProject,
) {
  const frozen = Array.isArray(payload.poseReferenceImages)
    ? (payload.poseReferenceImages as string[])
    : [];
  const current =
    payload.referenceMode === "library"
      ? project.poseTemplateSnapshot?.poses.map((pose) => pose.referenceImagePath)
      : project.assets.poseReferenceImages;
  if (!current) return {};
  if (current.length !== 3 || current.some((image) => !image))
    throw new Error("请先准备完整的3张已持久化姿势参考图，再重新生成");
  const frozenInstructions = Array.isArray(payload.poseInstructions)
    ? (payload.poseInstructions as string[])
    : [];
  const analyses = project.settings.pose?.referenceAnalyses || [];
  const instructions = current.map((image, index) => {
    if (frozen[index] === image && frozenInstructions[index]) return frozenInstructions[index];
    return (
      analyses.find((analysis) => analysis.referenceImage === image)?.instruction ||
      NEUTRAL_POSE_INSTRUCTION
    );
  });
  return { poseReferenceImages: current, poseInstructions: instructions };
}
