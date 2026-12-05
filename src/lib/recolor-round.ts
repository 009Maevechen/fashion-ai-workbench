import type { Job, Project, TargetColor } from "./db";
import type { ButtonRegions } from "./recolor-button-regions";

export type RecolorRecognitionCheck = {
  image: string; model: string; checkedAt: string; passed: boolean;
  regions?: ButtonRegions; error?: string; sourceHash?: string; manuallyLocated?: true;
};

export type RecolorRound = { id: string; number: number; startedAt: string;
  buttonLocationModel?: import("./ai/provider-settings-types").WorkflowModelSelection;
  recognitionChecks?: RecolorRecognitionCheck[];
};

export function manualRecolorButtonCheck(round: RecolorRound | undefined, roundId: string | undefined, image: string, sourceHash: string) {
  if (round?.id !== roundId) return undefined;
  return round?.recognitionChecks?.find(check => check.passed && check.manuallyLocated &&
    check.image === image && check.sourceHash === sourceHash && check.regions?.buttons.length);
}

export function resetColorForRecolorRound(color: TargetColor, round: RecolorRound): TargetColor {
  return { ...color, recolorRoundId: round.id, status: color.cropImage || color.hex || color.userConfirmedHex ? "ready" : "draft",
    generationStartedAt: round.startedAt, sourceCount: undefined, generationError: undefined,
    poseResults: [], confirmedPoseResults: [], referenceRegionAnalysis: undefined,
    referenceRegionReview: undefined,
    referenceAnalysisSignature: undefined, colorProfile: undefined, colorMap: undefined,
    colorRegions: undefined, designDetails: undefined, designOverrides: undefined,
    isUniformColor: undefined, uniformColorConfidence: undefined,
    referenceNeedsReview: undefined, variantConfidence: undefined,
  };
}

export function jobInRecolorRound(job: Job, roundId?: string) {
  return !roundId || job.recolorRoundId === roundId;
}

export function assertRecolorRound(project: Project, roundId: unknown) {
  if (!project.recolorRound || roundId !== project.recolorRound.id)
    throw new Error("复色轮次已变化，请点击“开始新一轮复色”或刷新当前轮次后再提交；旧轮次不会继续生成");
}
