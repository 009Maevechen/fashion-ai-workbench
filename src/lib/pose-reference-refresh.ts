import type { PoseReferenceAnalysis } from "./db";

export const NEUTRAL_POSE_INSTRUCTION =
  "姿势、景别、裁切与相机机位完全以本张姿势参考图为准，逐关节复刻，不得凭文字推测。";

type RefreshProject = {
  assets: { poseReferenceImages?: string[] };
  poseTemplateSnapshot?: { poses: Array<{ referenceImagePath: string }> };
  settings: { pose?: { referenceMode?: "upload" | "library"; referenceAnalyses?: PoseReferenceAnalysis[]; sceneSource?: "reference" | "base" } };
};
type RefreshedPoseReferences = {
  poseReferenceImages?: string[];
  poseInstructions?: string[];
  referenceMode?: "library" | "upload";
  sceneSource?: "reference" | "base";
};

/**
 * 单张重新生成会复用旧任务冻结的载荷。用户之后替换了某张姿势参考图时，
 * 旧文字描述不再对应新图，所以必须按项目当前的参考方式和
 * 参考图重新取值；参考图没变的槽位保持原描述，变了的槽位只在有对应识别结果时
 * 才用识别描述，否则退回中性描述，由参考图本身决定姿势。
 */
export function refreshPoseReferencePayload(
  payload: { poseReferenceImages?: unknown; poseInstructions?: unknown; referenceMode?: unknown },
  project: RefreshProject,
): RefreshedPoseReferences {
  const frozen = Array.isArray(payload.poseReferenceImages)
    ? (payload.poseReferenceImages as string[])
    : [];
  const referenceMode = project.settings.pose?.referenceMode || payload.referenceMode;
  const libraryCurrent = project.poseTemplateSnapshot?.poses.map((pose) => pose.referenceImagePath);
  const current =
    referenceMode === "library"
      ? (libraryCurrent?.length ? libraryCurrent : project.assets.poseReferenceImages)
      : project.assets.poseReferenceImages;
  if (!current && !project.settings.pose?.referenceMode) return {};
  if (current?.length !== 3 || current.some((image) => !image))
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
  return { poseReferenceImages: current, poseInstructions: instructions,
    ...(project.settings.pose?.sceneSource ? { sceneSource: project.settings.pose.sceneSource } : {}),
    ...(referenceMode === "library" || referenceMode === "upload" ? { referenceMode } : {}) };
}
