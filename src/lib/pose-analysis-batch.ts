import type { PoseReferenceAnalysis } from "./db";
import { POSE_ANALYSIS_VERSION } from "./pose-analysis-version";

export const DEFAULT_POSE_ANALYSIS_CONCURRENCY = 2;

export class PoseAnalysisBatchError extends Error {
  constructor(message: string, readonly analyses: PoseReferenceAnalysis[], cause: unknown) {
    super(message, { cause });
    this.name = "PoseAnalysisBatchError";
  }
}

/**
 * 姿势参考图受控并发识别（默认最多并发 2）：
 * - 命中缓存（图片内容/路径 + 模型 + 服务商 + 规则版本）直接复用；
 * - 同一素材并发识别合并为单次请求（in-flight dedupe）；
 * - 保留逐张持久化（onProgress 串行落盘）；
 * - 一旦某张失败，立即停止启动尚未开始的任务，等待已在运行的任务安全收尾并保留已完成结果。
 */
export async function runPoseAnalysisBatch(
  images: string[],
  analyze: (image: string, index: number) => Promise<PoseReferenceAnalysis>,
  options: {
    model: string;
    providerId: string;
    imageHashes?: Array<string | undefined>;
    previous?: PoseReferenceAnalysis[];
    concurrency?: number;
    onProgress?: (analyses: PoseReferenceAnalysis[]) => Promise<void>;
  },
) {
  const maxConcurrency = Math.max(
    1,
    Math.min(2, options.concurrency ?? DEFAULT_POSE_ANALYSIS_CONCURRENCY),
  );
  const completedByIndex = new Map<number, PoseReferenceAnalysis>();
  const inflightByAsset = new Map<string, Promise<PoseReferenceAnalysis>>();
  let persistChain = Promise.resolve();
  let firstFailure: { index: number; error: unknown } | undefined;

  const snapshotCompleted = () =>
    [...completedByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, value]) => value);

  const persistProgress = async () => {
    const snap = snapshotCompleted();
    persistChain = persistChain.then(() => options.onProgress?.(snap));
    await persistChain;
  };

  let cursor = 0;
  const worker = async () => {
    while (true) {
      if (firstFailure) return;
      const index = cursor;
      cursor += 1;
      if (index >= images.length) return;
      const image = images[index];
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
        completedByIndex.set(
          index,
          cached.referenceImage === image ? cached : { ...cached, referenceImage: image },
        );
        continue;
      }

      const assetKey = `${currentHash || image}::${options.providerId}::${options.model}::v${POSE_ANALYSIS_VERSION}`;
      let pending = inflightByAsset.get(assetKey);
      if (!pending) {
        pending = analyze(image, index);
        inflightByAsset.set(assetKey, pending);
      }

      try {
        const result = await pending;
        const next: PoseReferenceAnalysis = {
          ...result,
          referenceImage: image,
          ...(currentHash ? { referenceImageHash: currentHash } : {}),
          recognitionModel: options.model,
          recognitionProviderId: options.providerId,
        };
        completedByIndex.set(index, next);
        await persistProgress();
      } catch (error) {
        if (!firstFailure) {
          firstFailure = { index, error };
        }
        return;
      } finally {
        if (inflightByAsset.get(assetKey) === pending) {
          inflightByAsset.delete(assetKey);
        }
      }
    }
  };

  const workerCount = Math.min(maxConcurrency, Math.max(1, images.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  await persistChain.catch(() => {});

  if (firstFailure) {
    const done = snapshotCompleted();
    throw new PoseAnalysisBatchError(
      `姿势参考图识别失败：第 ${firstFailure.index + 1} 张；已完成 ${done.length}/${images.length} 张，后续图片未提交。${firstFailure.error instanceof Error ? firstFailure.error.message : "未知错误"}`,
      done,
      firstFailure.error,
    );
  }

  return snapshotCompleted();
}
