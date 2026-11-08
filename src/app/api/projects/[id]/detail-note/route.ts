import { NextResponse } from "next/server";
import sharp from "sharp";
import { z } from "zod";
import { getProject, type ProductDetailAssetKey } from "@/lib/db";
import { resolveProductAnalysisModel } from "@/lib/ai/provider-settings";
import { localImage, toDataUrl } from "@/lib/ai/storage";
import { prepareProviderInput } from "@/lib/ai/validators";
import { requestMultiVisionText } from "@/lib/ai/vision-chat";
import {
  DETAIL_NOTE_PART_LABELS,
  DETAIL_NOTE_SYSTEM,
  cleanDetailNoteDraft,
  detailNotePrompt,
} from "@/lib/ai/prompts/detail-note";
import { normalizeGarmentDetailNote } from "@/lib/garment-detail-note";
import { MAX_INPUT_PIXELS, rotateAndExtract, rotatedDimensions } from "@/lib/image-limits";

const KEYS = Object.keys(DETAIL_NOTE_PART_LABELS) as [ProductDetailAssetKey, ...ProductDetailAssetKey[]];
const schema = z.object({
  assetKey: z.enum(KEYS),
  boundingBox: z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.01).max(1),
    height: z.number().min(0.01).max(1),
  }),
});

/** 太小的框选放大后再给识别模型看，只为看清，不写回项目素材。 */
async function enlargeForVision(buffer: Buffer) {
  const meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  const longest = Math.max(meta.width || 0, meta.height || 0);
  if (!longest || longest >= 768) return buffer;
  return sharp(buffer)
    .resize({ width: Math.round(((meta.width || 0) * 768) / longest), kernel: "lanczos3" })
    .jpeg({ quality: 94 })
    .toBuffer();
}

/**
 * 只生成一条可编辑的“细节要求”草稿，不保存任何数据。识别调用会计费，
 * 所以只在用户点击按钮时调用一次，失败时把真实原因返回给用户，不自动重试。
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const input = schema.parse(await request.json());
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const source = project.assets.garmentEnhancedImage || project.assets.garmentImage;
    if (!source) throw new Error("请先上传并保存产品主图");
    const runtime = await resolveProductAnalysisModel();
    const original = await localImage(source);
    const { width, height } = await rotatedDimensions(original);
    const left = Math.min(width - 1, Math.max(0, Math.round(input.boundingBox.x * width)));
    const top = Math.min(height - 1, Math.max(0, Math.round(input.boundingBox.y * height)));
    const box = {
      left,
      top,
      width: Math.min(width - left, Math.max(10, Math.round(input.boundingBox.width * width))),
      height: Math.min(height - top, Math.max(10, Math.round(input.boundingBox.height * height))),
    };
    const crop = await enlargeForVision(await rotateAndExtract(original, box, 94));
    const full = await prepareProviderInput(original);
    const text = await requestMultiVisionText(
      runtime,
      [toDataUrl(crop, "image/jpeg"), toDataUrl(full.buffer, full.mime)],
      DETAIL_NOTE_SYSTEM,
      detailNotePrompt(input.assetKey),
    );
    const note = normalizeGarmentDetailNote(cleanDetailNoteDraft(text));
    if (!note) throw new Error("识别模型没有给出可用的细节要求，请手动填写");
    return NextResponse.json({ note, model: runtime.model });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "生成细节要求失败" },
      { status: 400 },
    );
  }
}
