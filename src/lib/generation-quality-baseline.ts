export type GenerationQualityBaseline = {
  url: string;
  usedFallback: boolean;
};

/**
 * 普通生成只与本次正式源图比较，不能继承上游任务已经失效的历史文件。
 * 只有连续咒语修改才需要沿用第一次修改前的画质基线；若该文件已被用户
 * 替换或清理，则在服务商提交前降级为当前源图，避免生成成功后才因本地
 * 质检读不到旧文件而丢失结果。
 */
export async function resolveGenerationQualityBaseline(args: {
  sourceImage: string;
  requestedBaseline?: string;
  inheritedBaseline?: string;
  correction: boolean;
  exists: (url: string) => Promise<boolean>;
}): Promise<GenerationQualityBaseline> {
  if (!args.correction)
    return { url: args.sourceImage, usedFallback: false };

  const candidate =
    args.requestedBaseline || args.inheritedBaseline || args.sourceImage;
  if (candidate === args.sourceImage || (await args.exists(candidate)))
    return { url: candidate, usedFallback: false };

  return { url: args.sourceImage, usedFallback: true };
}
