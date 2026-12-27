import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getExternalRepairTask,
  getJob,
  getProject,
  listExternalRepairTasks,
  upsertExternalRepairTask,
  type ExternalRepairTask,
} from "@/lib/db";
import { localImage, saveOutput } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { serializeImageWork } from "@/lib/image-limits";
import { assertFormalImageSource } from "@/lib/image-sources";
import { resultWorkflow } from "@/lib/tryon-confirmation";
import {
  buildExternalRepairInstruction,
  collectProjectProductCloseups,
  generateAnnotatedPreview,
  normalizeAndValidateMask,
  normalizeCleanBasePng,
} from "@/lib/external-repair";
import { buildTaskMaterials } from "@/lib/external-repair-server";

const maskDataUrlSchema = z
  .string()
  .max(24 * 1024 * 1024)
  .refine(
    (value) => /^data:image\/png;base64,/.test(value),
    "蒙版必须是 PNG Data URL",
  );

const createSchema = z.object({
  taskId: z.string().uuid().optional(),
  projectId: z.string().uuid(),
  sourceImageId: z.string().min(1),
  sourceStep: z.enum(["tryon", "pose", "recolor", "inpaint"]),
  sourceUrl: z.string().startsWith("/api/files/"),
  maskDataUrl: maskDataUrlSchema.optional(),
  issueDescription: z.string().max(600).default(""),
  targetChange: z.string().max(600).default(""),
  instruction: z.string().max(3000).optional(),
  notes: z.string().max(1000).optional(),
  externalSource: z.enum(["chatgpt", "gemini", "other"]).default("chatgpt"),
});

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const projectId = query.get("projectId") || undefined;
    const sourceImageId = query.get("sourceImageId") || undefined;
    const sourceUrl = query.get("sourceUrl") || undefined;
    const status = query.get("status") as
      | ExternalRepairTask["status"]
      | null;
    const tasks = await listExternalRepairTasks({
      projectId,
      sourceImageId,
      sourceUrl,
      status: status === "draft" || status === "saved" ? status : undefined,
    });
    const project = projectId ? await getProject(projectId) : null;
    const tasksWithMaterials = await Promise.all(
      tasks.map(async (task) => ({
        task,
        materials: await buildTaskMaterials(task, project),
      })),
    );
    return NextResponse.json({ tasks: tasksWithMaterials });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取外部返修任务失败" },
      { status: 400 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const input = createSchema.parse(await request.json());
    const project = await getProject(input.projectId);
    if (!project) throw new Error("商品项目不存在");
    assertFormalImageSource(input.sourceUrl, "外部局部返修底图");
    const sourceJob = await getJob(input.sourceImageId);
    if (
      !sourceJob ||
      sourceJob.projectId !== project.id ||
      !sourceJob.outputImages.includes(input.sourceUrl)
    ) {
      throw new Error("返修底图不属于当前项目的已保存成片");
    }

    const existing = input.taskId
      ? await getExternalRepairTask(input.taskId)
      : undefined;
    if (
      existing &&
      (existing.projectId !== project.id ||
        existing.sourceImageId !== sourceJob.id)
    ) {
      throw new Error("返修任务与当前底图不匹配");
    }

    const closeups = collectProjectProductCloseups(
      project.assets as Record<string, unknown>,
    );
    const instruction =
      (input.instruction || "").trim() ||
      buildExternalRepairInstruction({
        issueDescription: input.issueDescription,
        targetChange: input.targetChange,
        hasProductCloseups: closeups.length > 0,
      });

    let cleanBaseUrl = existing?.cleanBaseUrl || "";
    let maskUrl = existing?.maskUrl || "";
    let annotatedPreviewUrl = existing?.annotatedPreviewUrl || "";
    let baseWidth = existing?.baseWidth || 0;
    let baseHeight = existing?.baseHeight || 0;
    let editedPixelCount = existing?.editedPixelCount || 0;

    if (input.maskDataUrl) {
      const encoded = input.maskDataUrl.slice(
        input.maskDataUrl.indexOf(",") + 1,
      );
      const rawMask = Buffer.from(encoded, "base64");
      if (rawMask.length < 64 || rawMask.length > 16 * 1024 * 1024) {
        throw new Error("蒙版文件大小异常，请重新圈选");
      }

      const prepared = await serializeImageWork(async () => {
        const sourceBuffer = await localImage(input.sourceUrl);
        const cleanBase = await normalizeCleanBasePng(sourceBuffer);
        const validatedMask = await normalizeAndValidateMask(
          rawMask,
          cleanBase.width,
          cleanBase.height,
        );
        const annotatedPng = await generateAnnotatedPreview(
          cleanBase.pngBuffer,
          validatedMask.maskPngBuffer,
        );
        return {
          cleanBasePng: cleanBase.pngBuffer,
          maskPng: validatedMask.maskPngBuffer,
          annotatedPng,
          width: cleanBase.width,
          height: cleanBase.height,
          editedPixelCount: validatedMask.editedPixelCount,
        };
      });

      const prefix = `${safeSegment(sourceJob.id)}-${crypto.randomUUID().slice(0, 8)}`;
      cleanBaseUrl = await saveOutput(
        project.sku,
        "external-repair/base",
        `${prefix}_clean.png`,
        prepared.cleanBasePng,
      );
      maskUrl = await saveOutput(
        project.sku,
        "external-repair/masks",
        `${prefix}_mask.png`,
        prepared.maskPng,
      );
      annotatedPreviewUrl = await saveOutput(
        project.sku,
        "external-repair/annotated",
        `${prefix}_annotated.png`,
        prepared.annotatedPng,
      );
      baseWidth = prepared.width;
      baseHeight = prepared.height;
      editedPixelCount = prepared.editedPixelCount;
    } else if (!existing || !maskUrl || !cleanBaseUrl || !annotatedPreviewUrl) {
      throw new Error("请先用画笔圈选需要修改的区域后再保存返修素材");
    }

    const now = new Date().toISOString();
    const task: ExternalRepairTask = {
      id: existing?.id || crypto.randomUUID(),
      projectId: project.id,
      sku: project.sku,
      sourceImageId: sourceJob.id,
      sourceStep: resultWorkflow(sourceJob),
      sourceUrl: input.sourceUrl,
      cleanBaseUrl,
      maskUrl,
      annotatedPreviewUrl,
      baseWidth,
      baseHeight,
      editedPixelCount,
      issueDescription: input.issueDescription.trim(),
      targetChange: input.targetChange.trim(),
      instruction,
      notes: input.notes?.trim() || undefined,
      externalSource: input.externalSource,
      status: existing?.status === "saved" ? "draft" : existing?.status || "draft",
      savedJobId: existing?.savedJobId,
      savedOutputUrl: existing?.savedOutputUrl,
      importedExternalUrl: existing?.importedExternalUrl,
      pixelVerification: existing?.pixelVerification,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    await upsertExternalRepairTask(task);
    const materials = await buildTaskMaterials(task, project);
    return NextResponse.json({ task, materials });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "保存外部局部返修任务失败",
      },
      { status: 400 },
    );
  }
}
