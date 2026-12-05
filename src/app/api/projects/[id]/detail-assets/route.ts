import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getProject,
  updateProjectWith,
  type ProductDetailAssetKey,
} from "@/lib/db";
import { cropAndUpscaleRegion } from "@/lib/ai/product-visual-regions";
import { moveFileToTrash } from "@/lib/ai/storage";
import { invalidateForAssetChange } from "@/lib/workflow";
import { confirmGarmentDetailEvidence, normalizeGarmentDetailNote } from "@/lib/garment-detail-lock";

const DETAIL_CROP_KEYS = [
  "productFrontImage",
  "productBackImage",
  "productSideImage",
  "productDetailImage",
  "printCloseupImage",
  "buttonCloseupImage",
  "pocketCloseupImage",
  "necklineCloseupImage",
  "sleeveCloseupImage",
  "hemCloseupImage",
  "stitchingCloseupImage",
  "fabricTextureImage",
  "colorReferenceImage",
] as const satisfies readonly ProductDetailAssetKey[];

const assetKeySchema = z.enum(DETAIL_CROP_KEYS);
const cropSchema = z.object({
  assetKey: assetKeySchema,
  sourceImage: z.string().startsWith("/api/files/").optional(),
  boundingBox: z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.01).max(1),
    height: z.number().min(0.01).max(1),
  }),
  note: z.string().max(1000).optional(),
});
const confirmSchema = z.union([
  z.object({ assetKey: assetKeySchema }),
  z.object({ assetKeys: z.array(assetKeySchema).min(1) }),
]);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const input = cropSchema.parse(await request.json());
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const source = project.assets.garmentEnhancedImage || project.assets.garmentImage;
    if (!source) throw new Error("请先上传并保存产品主图");
    if (input.sourceImage && input.sourceImage !== source)
      throw new Error("产品主图已更新，请刷新页面后重新框选");
    const previous = project.assets[input.assetKey];
    const note = normalizeGarmentDetailNote(input.note);
    const cropped = await cropAndUpscaleRegion(project.sku, source, input.boundingBox);
    const now = new Date().toISOString();
    const updated = await updateProjectWith(id, (current) => {
      if ((current.assets.garmentEnhancedImage || current.assets.garmentImage) !== source)
        throw new Error("裁剪期间产品主图已更新，请刷新页面后重新框选");
      if (current.assets[input.assetKey] !== previous)
        throw new Error("裁剪期间该特写已更新，请刷新页面后重新框选");
      return {
        assets: { ...current.assets, [input.assetKey]: cropped.upscalePath },
        assetEvidence: {
          ...(current.assetEvidence || {}),
          [input.assetKey]: {
            source: "manual_crop",
            sourceImage: source,
            confidence: 1,
            boundingBox: input.boundingBox,
            needsReview: false,
            confirmed: true,
            reason: "用户从产品主图手动框选并确认",
            ...(note ? { note } : {}),
            createdAt: now,
            reviewedAt: now,
          },
        },
        garmentDetailLock: undefined,
      };
    });
    await invalidateForAssetChange(id, input.assetKey);
    if (previous && previous !== cropped.upscalePath) await moveFileToTrash(previous, id);
    return NextResponse.json({ project: updated, url: cropped.upscalePath, evidence: updated.assetEvidence?.[input.assetKey] });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "保存人工细节裁图失败" }, { status: 400 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const input = confirmSchema.parse(await request.json());
    const assetKeys = "assetKeys" in input ? [...new Set(input.assetKeys)] : [input.assetKey];
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const now = new Date().toISOString();
    const updated = await updateProjectWith(id, (current) => ({
      assetEvidence: confirmGarmentDetailEvidence(current, assetKeys, now),
      garmentDetailLock: undefined,
    }));
    for (const assetKey of assetKeys) await invalidateForAssetChange(id, assetKey);
    return NextResponse.json({
      project: updated,
      evidence: assetKeys.length === 1 ? updated.assetEvidence?.[assetKeys[0]] : undefined,
      evidences: Object.fromEntries(assetKeys.map((assetKey) => [assetKey, updated.assetEvidence?.[assetKey]])),
      confirmedCount: assetKeys.length,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "确认补充素材失败" }, { status: 400 });
  }
}
