/**
 * “已确认姿势”复色的输入图：确认的姿势图，加上可选的商品模特图，
 * 再去掉用户在复色面板里取消选择的图。
 */
export function resolveConfirmedRecolorSources(input: {
  confirmedPoseImages?: string[];
  confirmedTryonImage?: string;
  withModelImage?: boolean;
  excludedPoseImages?: string[];
}) {
  const excluded = new Set(input.excludedPoseImages || []);
  return [
    ...(input.confirmedPoseImages || []),
    ...(input.withModelImage && input.confirmedTryonImage
      ? [input.confirmedTryonImage]
      : []),
  ].filter((url) => !excluded.has(url));
}
