import { NextResponse } from "next/server";
import sharp from "sharp";
import { getExternalRepairTask } from "@/lib/db";
import { localImage } from "@/lib/ai/storage";
import { MAX_INPUT_PIXELS, serializeImageWork } from "@/lib/image-limits";
import {
  compositeExternalRepair,
  inspectExternalRepairImport,
  normalizeImageToRgba,
} from "@/lib/external-repair";

const MAX_IMPORT_BYTES = 30 * 1024 * 1024;

async function toPreviewDataUrl(buffer: Buffer): Promise<string> {
  const preview = await sharp(buffer, {
    failOn: "error",
    limitInputPixels: MAX_INPUT_PIXELS,
  })
    .rotate()
    .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
    .png({ compressionLevel: 6 })
    .toBuffer();
  return `data:image/png;base64,${preview.toString("base64")}`;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "请先选择要导入的外部修复图（PNG / JPG / WebP）" },
        { status: 400 },
      );
    }
    if (file.size === 0 || file.size > MAX_IMPORT_BYTES) {
      return NextResponse.json(
        { error: "导入图片大小异常（不能为空且不得超过 30MB）" },
        { status: 400 },
      );
    }

    const allowUniformScale =
      String(form.get("allowUniformScale") || "false") === "true";
    const useFullExternalImage =
      String(form.get("useFullExternalImage") || "false") === "true";
    const rawFeather = Number(form.get("featherRadius"));
    const featherRadius = Number.isFinite(rawFeather)
      ? Math.max(0, Math.min(8, Math.round(rawFeather)))
      : 2;

    const externalBuffer = Buffer.from(await file.arrayBuffer());

    const result = await serializeImageWork(async () => {
      const [baseBuffer, maskBuffer] = await Promise.all([
        localImage(task.cleanBaseUrl || task.sourceUrl),
        localImage(task.maskUrl),
      ]);

      const alignment = await inspectExternalRepairImport({
        baseBuffer,
        maskBuffer,
        externalBuffer,
      });

      const normalizedExt = await normalizeImageToRgba(
        externalBuffer,
        "导入的外部修复图",
        { allowedFormats: new Set(["png", "jpeg", "webp"]) },
      );
      const extOrientedPng = await sharp(normalizedExt.data, {
        raw: {
          width: normalizedExt.width,
          height: normalizedExt.height,
          channels: 4,
        },
      })
        .resize({
          width: 1200,
          height: 1200,
          fit: "inside",
          withoutEnlargement: true,
        })
        .png({ compressionLevel: 6 })
        .toBuffer();
      const externalPreviewDataUrl = `data:image/png;base64,${extOrientedPng.toString("base64")}`;

      const canGenerateComposite =
        alignment.dimensionStatus === "exact" ||
        (alignment.dimensionStatus === "same_aspect_scaled" &&
          allowUniformScale);

      let compositePreviewDataUrl: string | undefined;
      let insideChangedPixels = 0;

      if (useFullExternalImage) {
        compositePreviewDataUrl = externalPreviewDataUrl;
        insideChangedPixels = normalizedExt.width * normalizedExt.height;
      } else if (canGenerateComposite) {
        const composed = await compositeExternalRepair({
          baseBuffer,
          maskBuffer,
          externalBuffer,
          allowUniformScale,
          featherRadius,
        });
        compositePreviewDataUrl = await toPreviewDataUrl(composed.pngBuffer);
        insideChangedPixels = composed.insideChangedPixels;
      }

      return {
        alignment,
        externalPreviewDataUrl,
        compositePreviewDataUrl,
        insideChangedPixels,
        basePreviewUrl: task.cleanBaseUrl || task.sourceUrl,
        maskUrl: task.maskUrl,
        annotatedPreviewUrl: task.annotatedPreviewUrl,
      };
    });

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "外部修复图导入检查失败，请确认文件未损坏",
      },
      { status: 400 },
    );
  }
}
