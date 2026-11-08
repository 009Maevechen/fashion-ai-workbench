import "server-only";
import { generateImage } from "./generate";
import { getProviderRuntime, listApiProviders } from "./provider-settings";
import { downloadImage, localImage, saveOutput, toDataUrl } from "./storage";
import { prepareProviderInput, safeSegment } from "./validators";
import { optimizeFinalImage } from "../image-optimize";

const PROMPT = [
  "Create a clean ecommerce garment-only reference image on a solid white background.",
  "Extract only the single target garment from the input product image.",
  "Remove every person, face, skin, hands, jewelry, trousers, text, size labels, watermark, hanger and mannequin.",
  "Preserve only visible garment evidence: category, silhouette, neckline, sleeves, hem, material, lace or print topology, seams, fasteners and exact color.",
  "Do not invent hidden construction or add decorations. Center one complete garment, front view, no collage, no model.",
].join(" ");

async function compatibleRuntime() {
  const providers = (await listApiProviders())
    .filter(
      (provider) =>
        provider.enabled &&
        provider.hasApiKey &&
        provider.type !== "volcengine" &&
        provider.lastImageTestStatus === "success",
    )
    .sort((left, right) =>
      (right.lastImageTestAt || right.updatedAt).localeCompare(
        left.lastImageTestAt || left.updatedAt,
      ),
    );
  const provider = providers[0];
  if (!provider)
    throw new Error(
      "自动白底转换需要一个已通过图片测试的非火山图片编辑模型；请先在 API 与模型设置中完成图片测试",
    );
  return getProviderRuntime(
    provider.id,
    provider.imageModel || provider.defaultModel,
  );
}

export async function createGarmentSafeReference(args: {
  sku: string;
  source: string;
}) {
  const runtime = await compatibleRuntime();
  const prepared = await prepareProviderInput(await localImage(args.source));
  const generated = await generateImage(
    {
      workflow: "tryon",
      provider: runtime.type,
      model: runtime.model,
      images: [toDataUrl(prepared.buffer, prepared.mime)],
      prompt: PROMPT,
      options: { mode: "standard", sku: args.sku, seed: Date.now() },
    },
    runtime,
  );
  const downloaded = generated.imageBase64
    ? {
        buffer: Buffer.from(generated.imageBase64, "base64"),
        mime: generated.mimeType || "image/jpeg",
      }
    : await downloadImage(
        generated.temporaryImageUrl!,
        undefined,
        generated.trustedImageHost,
      );
  const optimized = await optimizeFinalImage(downloaded.buffer, {
    preserveQuality: true,
  });
  const extension =
    optimized.mime === "image/png"
      ? "png"
      : optimized.mime === "image/webp"
        ? "webp"
        : "jpg";
  const url = await saveOutput(
    args.sku,
    "source",
    `${safeSegment(args.sku)}_garment_white_background.${extension}`,
    optimized.buffer,
  );
  return { url, provider: runtime.name, model: runtime.model };
}
