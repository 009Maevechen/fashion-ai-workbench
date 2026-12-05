import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeGarmentDesign } from "@/lib/ai/garment-detail-lock";
import { resolveWorkflowModel } from "@/lib/ai/provider-settings";
import { confirmedGarmentCurrent, confirmedGarmentSource, confirmedGarmentSourceSignature, confirmedGarmentUsesCurrentPhoto } from "@/lib/confirmed-garment";
import { getProject, listOperations, updateProjectWith } from "@/lib/db";
import { enqueueWorkflow, initializeJobState } from "@/lib/job-runner";
import { resetProductPhotoEvidence, specFromNewProductPhoto } from "@/lib/product-photo-replacement";
import { canonicalStoredImageReference, resolveStoredImageReference } from "@/lib/stored-image-reference";
import { assertContentPolicy, invalidateForAssetChange } from "@/lib/workflow";

const inputSchema = z.object({ sourceImage: z.string().min(1).max(1000) });
const runtime = globalThis as typeof globalThis & { __newPhotoTryon?: Map<string, ReturnType<typeof prepare>> };
const changed = "识别期间产品图或资料已变化，请用当前产品图重新识别。";

async function prepare(id: string, expectedSource: string) {
  await initializeJobState();
  let project = await getProject(id);
  const sourceImage = project && confirmedGarmentSource(project);
  if (!project || !sourceImage || !canonicalStoredImageReference(sourceImage) || sourceImage !== expectedSource) throw new Error(changed);
  if ((await listOperations(id)).some(op => op.status === "queued" || op.status === "running")) {
    throw new Error("当前商品已有任务在排队或生成，请等它结束再重试。");
  }
  if (project.confirmedGarmentSpec && !confirmedGarmentUsesCurrentPhoto(project)) {
    const before = project.confirmedGarmentSpec;
    project = await updateProjectWith(id, current => {
      if (confirmedGarmentSource(current) !== sourceImage ||
          current.confirmedGarmentSpec?.sourceSignature !== before.sourceSignature ||
          current.confirmedGarmentSpec?.revision !== before.revision) throw new Error(changed);
      return resetProductPhotoEvidence(current, true);
    });
    await invalidateForAssetChange(id, "garmentImage");
  }
  const initialSpec = project.confirmedGarmentSpec;
  if (initialSpec && initialSpec.origin !== "new_photo") {
    throw new Error("当前产品图已有人工确认资料，请在换装页直接开始换装。");
  }
  let spec = initialSpec;
  if (!spec) {
    // Send exactly one garment image. Old text, crops, and manual overrides cannot leak into recognition.
    const clean = { ...project, assets: { garmentImage: sourceImage }, assetEvidence: undefined,
      profile: undefined, garmentProfile: undefined, garmentDetailLock: undefined };
    const lock = await analyzeGarmentDesign(clean, resolveStoredImageReference(sourceImage, undefined, "服装产品图"), true);
    if (lock.hasMultipleGarments) {
      await updateProjectWith(id, current => {
        if (confirmedGarmentSource(current) !== sourceImage || current.confirmedGarmentSpec) throw new Error(changed);
        return { status: "需要框选单件服装", garmentDetailLock: lock };
      });
      throw new Error("新图里有多套或多个颜色。请到换装页框选要用的完整一套，保存后会重新识别。");
    }
    project = await updateProjectWith(id, current => {
      if (confirmedGarmentSource(current) !== sourceImage || current.confirmedGarmentSpec) throw new Error(changed);
      const next = specFromNewProductPhoto(current, lock);
      return { confirmedGarmentSpec: next, productType: next.productType, status: "新产品图已识别",
        stepStatuses: { ...current.stepStatuses, "2": "ready" }, garmentDetailLock: undefined };
    });
    spec = project.confirmedGarmentSpec!;
  }
  const modelImage = project.assets.modelReferenceImage || project.assets.modelImage;
  if (!modelImage) return { message: "新产品图已识别。上传模特参考图后会自动开始换装。" };
  const settings = project.settings.tryon;
  const mode = settings?.mode || "standard";
  const choice = await resolveWorkflowModel("tryon", mode, "primary");
  await assertContentPolicy(project, choice, "tryon");
  const current = await getProject(id);
  if (!current || confirmedGarmentSource(current) !== sourceImage || !confirmedGarmentCurrent(current) ||
      current.confirmedGarmentSpec?.revision !== spec.revision ||
      (current.assets.modelReferenceImage || current.assets.modelImage) !== modelImage) throw new Error(changed);
  const idempotencyKey = `new-product-photo:${createHash("sha256").update(JSON.stringify([sourceImage, modelImage, spec.revision])).digest("hex")}`;
  const payload = { projectId: id, productType: spec.productType, garmentImage: sourceImage,
    modelImage: resolveStoredImageReference(modelImage, undefined, "模特参考图"),
    garmentDescription: "", detailRequirements: "使用新产品图识别的服装资料",
    confirmedRevision: spec.revision, confirmedSourceSignature: confirmedGarmentSourceSignature(current, spec.detailKeys),
    mode, face: settings?.face ?? false, faces: settings?.faces, eraseOriginalGarment: settings?.eraseOriginalGarment,
    candidateCount: settings?.candidateCount === 1 ? 1 : 2,
  };
  const operation = await enqueueWorkflow("tryon", payload, idempotencyKey);
  if ((operation.payload as { idempotencyKey?: string }).idempotencyKey !== idempotencyKey) {
    throw new Error("当前商品已有换装任务在排队或生成，请等它结束再重试。");
  }
  return { jobId: operation.id, message: "新产品图已识别，换装已提交。可在换装页查看进度。" };
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const [{ id }, body] = await Promise.all([params, request.json()]);
    const { sourceImage } = inputSchema.parse(body);
    const pending = runtime.__newPhotoTryon ??= new Map();
    if (pending.has(id)) throw new Error("正在识别当前产品图，请等这一步完成。");
    const work = prepare(id, sourceImage);
    pending.set(id, work);
    try {
      const result = await work;
      return NextResponse.json(result, { status: result.jobId ? 202 : 200 });
    } finally { pending.delete(id); }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "新产品图识别失败" }, { status: 400 });
  }
}
