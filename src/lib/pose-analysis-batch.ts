import type { PoseReferenceAnalysis } from "./db";
import { POSE_ANALYSIS_VERSION } from "./pose-analysis-version";

export class PoseAnalysisBatchError extends Error {
  constructor(message: string, readonly analyses: PoseReferenceAnalysis[], cause: unknown) {
    super(message, { cause });
    this.name = "PoseAnalysisBatchError";
  }
}

/** 不预先启动下一张；一张失败就停止，已完成结果由 onProgress 逐张持久化。 */
export async function runPoseAnalysisBatch(
  images: string[],
  analyze: (image: string, index: number) => Promise<PoseReferenceAnalysis>,
  options: {
    model: string;
    providerId: string;
    imageHashes?: Array<string | undefined>;
    previous?: PoseReferenceAnalysis[];
    onProgress?: (analyses: PoseReferenceAnalysis[]) => Promise<void>;
  },
) {
  const completed: PoseReferenceAnalysis[] = [];
  for (const [index, image] of images.entries()) {
    try {
      const currentHash = options.imageHashes?.[index];
      const cached = options.previous?.find((item) => {
        const sameImage =
          item.referenceImage === image ||
          Boolean(currentHash && item.referenceImageHash && item.referenceImageHash === currentHash);
        return (
          sameImage &&
          item.analysisVersion === POSE_ANALYSIS_VERSION &&
          item.recognitionModel === options.model &&
          item.recognitionProviderId === options.providerId
        );
      });
      if (cached) {
        completed.push(cached.referenceImage === image ? cached : { ...cached, referenceImage: image });
        continue;
      }
      const result = await analyze(image, index);
      const next: PoseReferenceAnalysis = {
        ...result,
        ...(currentHash ? { referenceImageHash: currentHash } : {}),
        recognitionModel: options.model,
        recognitionProviderId: options.providerId,
      };
      completed.push(next);
      await options.onProgress?.([...completed]);
    } catch (error) {
      throw new PoseAnalysisBatchError(
        `姿势参考图识别失败：第 ${index + 1} 张；已完成 ${completed.length}/3 张，后续图片未提交。${error instanceof Error ? error.message : "未知错误"}`,
        [...completed], error,
      );
    }
  }
  return completed;
}
