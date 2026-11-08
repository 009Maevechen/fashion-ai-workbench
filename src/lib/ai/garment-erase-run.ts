import "server-only";
import { z } from "zod";
import type { GenerationMode } from "./types";
import { generateImage } from "./generate";
import { downloadImage, localImage, saveOutput, storedOutputExists, toDataUrl } from "./storage";
import { prepareProviderInput } from "./validators";
import { requestMultiVisionJson } from "./vision-chat";
import { resolveQcModel } from "./provider-settings";
import type { ProviderRuntimeConfig } from "./provider-settings-types";
import { runTryOnVisionAnalysis } from "./tryon-vision-retry";
import { computeTargetSize, resolveSizeTier, checkOutputDimensions } from "../generation-size";
import { normalizeToSize, padToRatio, resizeToJpeg, rotatedDimensions } from "../image-limits";
import { optimizeFinalImage } from "../image-optimize";
import { checkCorrectionQuality } from "../correction-quality";
import { randomGenerationSeed } from "../generation-seed";
import type { EraseFit } from "../garment-erase-fit";
import { appendModelRunRecord } from "../model-runs";
import { billingExposureForStage, type BillingFailureStage } from "../billing-exposure";
import {
  evaluateGarmentErase,
  garmentEraseCacheKey,
  garmentErasePrompt,
  GARMENT_ERASE_PROMPT_VERSION,
  type GarmentEraseVisionCheck,
} from "../garment-erase";
import { measureEraseChange, type EraseMeasure } from "../garment-erase-measure";

const visionSchema = z.object({
  garmentRemoved: z.boolean(),
  residualOriginalFeatures: z.boolean(),
  identityPreserved: z.boolean(),
  poseAndBackgroundPreserved: z.boolean(),
  skinDetailPreserved: z.boolean(),
  accessoriesPreserved: z.boolean(),
  overExposed: z.boolean(),
  summary: z.string().max(2000).optional().default(""),
  issues: z.array(z.string().max(300)).max(10).optional().default([]),
});

async function compact(url: string, maxEdge = 1280) {
  return toDataUrl(await resizeToJpeg(await localImage(url), maxEdge, 88), "image/jpeg");
}

/** 第1张=原模特图，第2张=抹除后的图。逐项核对：只有衣服变了，其他必须一样。 */
async function checkErasedImage(originalUrl: string, erasedUrl: string): Promise<GarmentEraseVisionCheck> {
  const runtime = await resolveQcModel();
  const raw = await runTryOnVisionAnalysis(async () =>
    requestMultiVisionJson(
      runtime,
      await Promise.all([compact(originalUrl), compact(erasedUrl)]),
      "你是严格的图像编辑质检员。只根据可见证据判断，不得猜测。",
      `图片顺序：第1张是原始模特图，第2张是把模特身上的服装抹除、换成中性底衣之后的图。\n` +
        `逐项判断第2张：\n` +
        `先在心里分别描述两张图里躯干上那件衣服：颜色、面料是粗是细、有没有明显的针织纹路或罗纹、领口袖口下摆是什么样、整体是宽松还是合身，然后再逐项判断。\n` +
        `1. garmentRemoved：第1张里那件原服装是否已经被整件换掉，第2张躯干上变成了一件平滑、没有设计的中性底衣。\n` +
        `2. residualOriginalFeatures：只有当第2张的底衣仍带着第1张那件衣服的颜色、清晰可辨的针织纹路、图案，或者明显的罗纹收边带（领口一圈厚罗纹、袖口或下摆一条宽罗纹带）时才填 true。底衣可能是紧贴身体的薄打底（合体款），也可能是不贴身、没有腰线的直筒底衣（宽松款），所以它合身、没有体积，或者宽松、没有腰线，都是对的，不算残留。` +
        `底衣自己的领口缝线、袖口自然的褶皱、衣身正常的小褶皱，都是任何一件平滑上衣本来就有的，不算残留，不要因此填 true。\n` +
        `3. identityPreserved：人物的脸（如可见）、发型、身体比例是否与第1张一致。\n` +
        `4. poseAndBackgroundPreserved：姿势、手的位置、画面裁切、构图和背景是否与第1张一致。\n` +
        `5. skinDetailPreserved：皮肤的细腻质感、毛孔、肤色是否与第1张一致，没有被磨平、变灰或变假。\n` +
        `6. accessoriesPreserved：项链、手表、耳环等配饰是否与第1张一致。\n` +
        `7. overExposed：第2张露出的皮肤范围是否明显多于第1张原服装覆盖后的样子。\n` +
        `返回 JSON：{"garmentRemoved":boolean,"residualOriginalFeatures":boolean,"identityPreserved":boolean,"poseAndBackgroundPreserved":boolean,"skinDetailPreserved":boolean,"accessoriesPreserved":boolean,"overExposed":boolean,"summary":"中文结论","issues":["具体问题"]}\n【回答长度】issues 最多 6 条，每条不超过 40 个字；summary 不超过 80 个字。`,
    ),
  );
  return visionSchema.parse(raw);
}

export type EraseResult = {
  /** 抹除后的图，只作为换装的生成底图；质检仍然对照原始模特图。 */
  url: string;
  cached: boolean;
};

/**
 * 先把模特原服装抹成中性底衣。结果按“模特图内容 + 模型 + 提示词版本”缓存。
 * 画质或视觉校验不通过时抛错并说明真实原因：不会退回原图继续换装，也不会保存不合格的抹除图。
 */
export async function eraseModelGarment(input: {
  sku: string;
  modelImage: string;
  productType?: string;
  /** 由服装锁定里的松紧决定；缺省为合体底衣。 */
  fit?: EraseFit;
  mode: GenerationMode;
  choice: ProviderRuntimeConfig;
}): Promise<EraseResult> {
  const startedAt = new Date().toISOString();
  const tracker: { stage: BillingFailureStage } = { stage: "not_submitted" };
  const record = (success: boolean, errorMessage?: string) =>
    appendModelRunRecord({
      workflowType: "tryon",
      providerId: input.choice.id,
      providerName: input.choice.name,
      modelId: input.choice.model,
      startedAt,
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - new Date(startedAt).getTime(),
      success,
      retryCount: 0,
      qcResult: success ? "passed" : "failed",
      errorMessage,
      promptVersion: GARMENT_ERASE_PROMPT_VERSION,
      generationMode: input.mode,
      billing: billingExposureForStage(tracker.stage),
      parameters: { step: "garment-erase", sku: input.sku, fit: input.fit || "fitted" },
    }).catch(() => {});
  try {
    const result = await runErase(input, tracker);
    // 命中缓存没有发生任何服务商调用，不记录。
    if (!result.cached) await record(true);
    return result;
  } catch (error) {
    // 请求还没发出（含缓存读取、文件读取失败）不会扣费，也不写“可能已扣费”记录。
    if (tracker.stage !== "not_submitted")
      await record(false, error instanceof Error ? error.message : "抹除失败");
    throw error;
  }
}

async function runErase(
  input: {
    sku: string;
    modelImage: string;
    productType?: string;
    mode: GenerationMode;
    fit?: EraseFit;
    choice: ProviderRuntimeConfig;
  },
  tracker: { stage: BillingFailureStage },
): Promise<EraseResult> {
  const sourceBuffer = await localImage(input.modelImage);
  const key = garmentEraseCacheKey({
    imageBuffer: sourceBuffer,
    model: input.choice.model,
    productType: input.productType,
    fit: input.fit,
  });
  const folder = "tryon-erased";
  const filename = `model-erased-${key}.jpg`;
  const expectedUrl = `/api/files/${input.sku}/${folder}/${filename}`;
  if (await storedOutputExists(expectedUrl)) return { url: expectedUrl, cached: true };

  const prepared = await prepareProviderInput(sourceBuffer);
  const baseDimensions = await rotatedDimensions(sourceBuffer);
  const targetSize = computeTargetSize(
    baseDimensions.width,
    baseDimensions.height,
    resolveSizeTier(input.mode),
  );
  tracker.stage = "submitted";
  const generated = await generateImage(
    {
      workflow: "tryon",
      provider: input.choice.type,
      model: input.choice.model,
      images: [toDataUrl(prepared.buffer, prepared.mime)],
      prompt: garmentErasePrompt(input.productType, input.fit),
      options: {
        mode: input.mode,
        sku: input.sku,
        seed: randomGenerationSeed(),
        size: { width: targetSize.width, height: targetSize.height },
      },
    },
    input.choice,
  );
  const downloaded = generated.imageBase64
    ? { buffer: Buffer.from(generated.imageBase64, "base64"), mime: generated.mimeType || "image/jpeg" }
    : await downloadImage(generated.temporaryImageUrl!, undefined, generated.trustedImageHost);

  tracker.stage = "result_received";
  const outputDimensions = await rotatedDimensions(downloaded.buffer);
  const dimensionCheck = checkOutputDimensions(outputDimensions.width, outputDimensions.height, targetSize);
  let working: Buffer = downloaded.buffer;
  if (dimensionCheck.decision === "normalize")
    working = await normalizeToSize(downloaded.buffer, targetSize.width, targetSize.height).catch(() => downloaded.buffer);
  else if (dimensionCheck.decision === "pad")
    working = await padToRatio(downloaded.buffer, targetSize.width, targetSize.height).catch(() => downloaded.buffer);
  const optimized = await optimizeFinalImage(working, { preserveQuality: true });

  const quality = await checkCorrectionQuality(sourceBuffer, optimized.buffer);
  // 先保存到带随机后缀的临时位置做视觉校验，通过后才写入正式缓存文件名。
  const stagedName = `model-erased-staging-${key}-${Date.now()}.jpg`;
  const stagedUrl = await saveOutput(input.sku, folder, stagedName, optimized.buffer);
  let vision: GarmentEraseVisionCheck;
  try {
    vision = await checkErasedImage(input.modelImage, stagedUrl);
  } catch (error) {
    throw new Error(
      `抹除模特原服装后的视觉校验失败，已停止换装：${error instanceof Error ? error.message : "校验模型无响应"}。${GARMENT_ERASE_PROMPT_VERSION}；抹除图已保存在 ${stagedUrl}，可手动检查，但不会被使用`,
    );
  }
  // 像素对比：衣服换了没有、衣服以外有没有被动，用数据核实，不只靠视觉模型一句话。
  // 对比本身出错时退回原来更严格的整图规则，不会因此放宽。
  let measure: EraseMeasure | undefined;
  try {
    measure = await measureEraseChange(sourceBuffer, optimized.buffer);
  } catch {
    measure = undefined;
  }
  const verdict = evaluateGarmentErase({ quality, vision, measure });
  if (!verdict.passed)
    throw new Error(
      `抹除模特原服装没有通过校验，已停止换装（不会退回原图继续）：${verdict.issues.join("；")}。抹除图已保存在 ${stagedUrl}，可手动检查，但不会被使用`,
    );
  const url = await saveOutput(input.sku, folder, filename, optimized.buffer);
  return { url, cached: false };
}
