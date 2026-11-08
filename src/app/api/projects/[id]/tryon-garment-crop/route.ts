import { NextResponse } from "next/server";
import { getProject, updateProject, type ProductDetailAssetKey } from "@/lib/db";
import { localImage, moveFileToTrash, saveOutput } from "@/lib/ai/storage";
import { rotatedDimensions, rotateAndExtract } from "@/lib/image-limits";

type Region = { x: number; y: number; width: number; height: number };
const AI_DETAIL_KEYS = [
  "productFrontImage", "productBackImage", "productDetailImage", "printCloseupImage",
  "buttonCloseupImage", "pocketCloseupImage", "necklineCloseupImage", "sleeveCloseupImage",
  "hemCloseupImage", "stitchingCloseupImage", "fabricTextureImage", "colorReferenceImage",
] as const satisfies readonly ProductDetailAssetKey[];

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const { region } = (await request.json()) as { region: Region };
    const project = await getProject(id);
    if (!project?.assets.garmentImage) throw new Error("请先上传服装产品图");
    if (!region || region.width < 0.01 || region.height < 0.01) throw new Error("请框选完整的整套服装区域");
    const input = await localImage(project.assets.garmentEnhancedImage || project.assets.garmentImage);
    const { width, height } = await rotatedDimensions(input);
    const left = Math.max(0, Math.min(width - 1, Math.round(region.x * width)));
    const top = Math.max(0, Math.min(height - 1, Math.round(region.y * height)));
    const cropWidth = Math.min(width - left, Math.max(10, Math.round(region.width * width)));
    const cropHeight = Math.min(height - top, Math.max(10, Math.round(region.height * height)));
    const output = await rotateAndExtract(input, { left, top, width: cropWidth, height: cropHeight }, 96);
    const url = await saveOutput(project.sku, "source", `garment-crop-${crypto.randomUUID()}.jpg`, output);
    const assets = { ...project.assets, garmentCropImage: url, garmentCropRegion: region };
    const assetEvidence = { ...(project.assetEvidence || {}) };
    const stalePaths = new Set<string>([
      ...(project.assets.garmentCropImage ? [project.assets.garmentCropImage] : []),
      ...(project.productVisualAnalysis?.regions || []).flatMap((item) => [item.cropPath, item.upscalePath]),
    ]);
    for (const assetKey of AI_DETAIL_KEYS) {
      if (assetEvidence[assetKey]?.source !== "ai_crop") continue;
      const oldPath = assets[assetKey];
      if (typeof oldPath === "string") stalePaths.add(oldPath);
      delete assets[assetKey];
      delete assetEvidence[assetKey];
    }
    await updateProject(id, { assets, assetEvidence, productVisualAnalysis: undefined, garmentDetailLock: undefined });
    for (const stalePath of stalePaths) if (stalePath && stalePath !== url)
      await moveFileToTrash(stalePath, id).catch(() => {});
    return NextResponse.json({ url, region });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "保存服装框选区域失败" }, { status: 400 });
  }
}

export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const assets = { ...project.assets };
    delete assets.garmentCropImage;
    delete assets.garmentCropRegion;
    await updateProject(id, { assets, garmentDetailLock: undefined });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "清除服装框选区域失败" }, { status: 400 });
  }
}
