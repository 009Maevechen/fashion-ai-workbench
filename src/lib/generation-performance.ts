import type { ApiProviderType } from "./ai/provider-settings-types";
import type { GenerationMode } from "./ai/types";

/**
 * 生图服务并发策略。
 * SYC 中转站历史上在并发请求时会返回 499，因此继续严格串行；直连且支持
 * 稳定并发的服务按模式放宽到 2~3 张，让三姿势和复色真正并行完成。
 */
export function generationProviderConcurrency(
  provider: ApiProviderType,
  mode: GenerationMode,
) {
  if (provider === "syc-openai-compatible") return 1;
  if (provider === "fashn" || provider === "bfl") return 2;
  return mode === "fast" ? 3 : 2;
}

/**
 * SYC 的 CDN 只等源站约 75 秒，期间源站不回任何字节，超时直接返回空的 499。
 * 4K（精细）在 SYC 上从未在 75 秒内完成过，所以 SYC 一律按 2K（标准）提交。
 * 局部重绘、咒语修改和重新生成会强制使用精细档，也由这里统一降级。
 */
export function providerSafeGenerationMode(
  provider: ApiProviderType,
  mode: GenerationMode,
): GenerationMode {
  return provider === "syc-openai-compatible" && mode === "quality"
    ? "standard"
    : mode;
}
