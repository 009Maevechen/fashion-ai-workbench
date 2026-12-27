import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeConfirmedGarmentFast } from "@/lib/ai/confirmed-garment-fast";
import { getProject, updateProjectWith } from "@/lib/db";
import { confirmedGarmentInputSchema, confirmedGarmentSource, confirmedGarmentSourceSignature, confirmGarmentForProject, normalizeGarmentAiDetails, validateConfirmedGarment } from "@/lib/confirmed-garment";
import { localImage, moveFileToTrash, saveOutput } from "@/lib/ai/storage";
import { rotateAndExtract, rotatedDimensions } from "@/lib/image-limits";
import { imageSourceVersions } from "@/lib/image-sources";

const analysisSchema = confirmedGarmentInputSchema.pick({ detailKeys: true }).extend({
  revision: z.number().int().nonnegative(),
  sourceSignature: z.string(),
  crop: z.object({ sourceImage: z.string().startsWith("/api/files/"), region: z.object({
    x: z.number().min(0).max(1), y: z.number().min(0).max(1),
    width: z.number().min(0.01).max(1), height: z.number().min(0.01).max(1),
  }).refine(region => region.x + region.width <= 1.000001 && region.y + region.height <= 1.000001, "框选范围超出产品图") }).optional(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let unsavedCrop: string | undefined;
  try {
    const { detailKeys, revision, sourceSignature, crop } = analysisSchema.parse(await request.json());
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    function assertCurrent(project: NonNullable<Awaited<ReturnType<typeof getProject>>>) {
      if ((project.confirmedGarmentSpec?.revision || 0) !== revision ||
          confirmedGarmentSourceSignature(project, detailKeys) !== sourceSignature ||
          (crop && crop.sourceImage !== (project.assets.garmentEnhancedImage || project.assets.garmentImage))) {
        throw new Error("服装资料或素材已变化，请刷新后重新识别");
      }
      validateConfirmedGarment({ productType: project.productType, detailKeys }, project);
    }
    assertCurrent(project);
    if (crop) {
      const input = await localImage(crop.sourceImage);
      const { width, height } = await rotatedDimensions(input);
      const { x, y, width: w, height: h } = crop.region;
      const left = Math.floor(x * width), top = Math.floor(y * height);
      const cropWidth = Math.min(width, Math.ceil((x + w) * width)) - left;
      const cropHeight = Math.min(height, Math.ceil((y + h) * height)) - top;
      if (cropWidth < 10 || cropHeight < 10) throw new Error("框选区域太小，请框住一件完整服装");
      const buffer = await rotateAndExtract(input, { left, top, width: cropWidth, height: cropHeight }, 96);
      unsavedCrop = await saveOutput(project.sku, "source", "confirmed-garment-crop.jpg", buffer);
    }
    const source = unsavedCrop || confirmedGarmentSource(project)!;
    const detailImages = detailKeys
      .map((key) => ({
        key,
        url: project.assets[key] || "",
        note: project.assetEvidence?.[key]?.note,
      }))
      .filter((item) => Boolean(item.url));
    const effectiveSignature = confirmedGarmentSourceSignature(
      { assets: unsavedCrop ? { ...project.assets, garmentCropImage: unsavedCrop } : project.assets },
      detailKeys,
    );
    const recognition = await analyzeConfirmedGarmentFast({
      primaryImage: source,
      detailImages,
      sourceSignature: effectiveSignature,
    });
    if (recognition.needsManualCrop) throw new Error("图片有多套完全不同的服装，请先框选本次需要的一件完整服装");
    const details = normalizeGarmentAiDetails(recognition.details);
    if (!Object.values(details).some(value => value !== undefined && value !== ""))
      throw new Error("这张图还看不清可填写的服装细节，请框选更清晰的单件服装或选用特写");
    const updated = await updateProjectWith(id, current => {
      assertCurrent(current);
      const newAssets = unsavedCrop && crop ? { ...current.assets, garmentCropImage: unsavedCrop, garmentCropRegion: crop.region } : current.assets;
      return {
        ...(unsavedCrop ? { assets: newAssets, garmentDetailLock: undefined, productVisualAnalysis: undefined,
          assetImageVersions: { ...current.assetImageVersions, garmentCropImage: imageSourceVersions(unsavedCrop) } } : {}),
        confirmedGarmentAiDraft: { revision, detailKeys, details, sourceSignature: confirmedGarmentSourceSignature({ assets: newAssets }, detailKeys) },
      };
    });
    const savedCrop = Boolean(unsavedCrop);
    unsavedCrop = undefined;
    return NextResponse.json({
      details,
      elapsedMs: recognition.elapsedMs,
      cached: recognition.cached,
      ...(savedCrop ? { project: updated } : {}),
    });
  } catch (error) {
    if (unsavedCrop) await moveFileToTrash(unsavedCrop, id).catch(() => {});
    return NextResponse.json({ error: error instanceof Error ? error.message : "服装产品详情识别失败" }, { status: 400 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await request.json();
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const updated = await updateProjectWith(project.id, (current) => {
      const spec = confirmGarmentForProject(current, body);
      return {
        confirmedGarmentSpec: spec,
        confirmedGarmentAiDraft: undefined,
        productType: spec.productType,
      };
    });
    return NextResponse.json({ spec: updated.confirmedGarmentSpec });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "确认资料保存失败" }, { status: 400 });
  }
}
