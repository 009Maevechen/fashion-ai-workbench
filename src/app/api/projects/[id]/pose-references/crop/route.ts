import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updatePoseReferenceSlotWith } from "@/lib/db";
import { localImage, moveFileToTrash, saveOutput } from "@/lib/ai/storage";
import { rotateAndExtract, rotatedDimensions } from "@/lib/image-limits";
import { assertPoseReferenceCropSource, poseCropSourceKeys, poseReferenceCropPatch, poseReferenceCropPixels, type PoseCropSlot } from "@/lib/pose-reference-crop";

const schema = z.object({
  poseIndex: z.number().int().min(1).max(3).transform(value => value as PoseCropSlot),
  sourceAssetKey: z.enum(poseCropSourceKeys),
  sourceImage: z.string().startsWith("/api/files/"),
  region: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1),
    width: z.number().min(0.01).max(1), height: z.number().min(0.01).max(1) })
    .refine(box => box.x + box.width <= 1 + 1e-6 && box.y + box.height <= 1 + 1e-6, "框选范围超出商品图"),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let url: string | undefined;
  let committed = false;
  try {
    const { poseIndex, sourceAssetKey, sourceImage, region } = schema.parse(await request.json());
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    assertPoseReferenceCropSource(project, poseIndex, sourceAssetKey, sourceImage);
    const source = await localImage(sourceImage);
    const { width, height } = await rotatedDimensions(source);
    const cropped = await rotateAndExtract(source, poseReferenceCropPixels(region, width, height), 96);
    const saved = await saveOutput(project.sku, "pose-references", `product-pose-crop-${poseIndex}.jpg`, cropped);
    url = saved;
    await updatePoseReferenceSlotWith(id, poseIndex, current => {
      assertPoseReferenceCropSource(current, poseIndex, sourceAssetKey, sourceImage);
      const index = poseIndex - 1;
      if (current.sku !== project.sku || current.assets.poseReferenceImages?.[index] !== project.assets.poseReferenceImages?.[index] ||
        current.selectedPoseTemplateGroupId !== project.selectedPoseTemplateGroupId || current.sheinPoseReference?.groupId !== project.sheinPoseReference?.groupId)
        throw new Error("框选期间姿势参考已更换，请刷新页面后重新框选");
      return poseReferenceCropPatch(current, poseIndex, saved, randomUUID(), new Date().toISOString());
    });
    committed = true;
    return NextResponse.json({ url });
  } catch (error) {
    if (url && !committed) await moveFileToTrash(url, id).catch(() => {});
    return NextResponse.json({ error: error instanceof Error ? error.message : "保存姿势参考裁图失败" }, { status: 400 });
  }
}
