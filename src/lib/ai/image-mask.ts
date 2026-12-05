import type { ProviderRuntimeConfig } from "./provider-settings-types";
import { buttonProtectionMask, type ButtonRegions } from "../recolor-button-regions";

type MaskProvider = Pick<ProviderRuntimeConfig, "type" | "model">;

/** This SYC channel rejects even one mask. Other models retain their existing behavior. */
export function supportsProviderImageMask(provider: MaskProvider) {
  return !(provider.type === "syc-openai-compatible" &&
    provider.model.trim().toLowerCase() === "gpt-image-2.5-sunburst");
}

export function assertProviderImageMask(provider: MaskProvider, mask?: string) {
  if (mask && !supportsProviderImageMask(provider)) {
    throw new Error("SYC 当前模型不支持蒙版（通道限制最多 0 张），无法执行指定选区的局部重绘；请改用支持蒙版的模型。尚未提交生图请求。");
  }
}

/** Automatic button protection can use the existing local restoration instead of an API mask. */
export async function recolorProviderMask(
  provider: MaskProvider,
  regions: ButtonRegions | undefined,
  width: number,
  height: number,
  source: Buffer,
  explicitMask?: string,
  currentSource?: Buffer,
) {
  assertProviderImageMask(provider, explicitMask);
  if (!regions?.buttons.length || !supportsProviderImageMask(provider) ||
    !["openai-compatible", "syc-openai-compatible"].includes(provider.type)) {
    return explicitMask;
  }
  const mask = await buttonProtectionMask(source, regions, width, height, currentSource);
  return `data:image/png;base64,${mask.toString("base64")}`;
}
