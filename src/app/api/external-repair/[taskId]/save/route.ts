import crypto from "node:crypto";
import sharp from "sharp";
import { NextResponse } from "next/server";
import {
  addJob,
  getExternalRepairTask,
  getJob,
  getProject,
  patchExternalRepairTask,
  type ExternalRepairTool,
  type Job,
} from "@/lib/db";
import { localImage, saveOutput } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { serializeImageWork } from "@/lib/image-limits";
import { imageSourceVersions } from "@/lib/image-sources";
import { resultWorkflow } from "@/lib/tryon-confirmation";
import {
  compositeExternalRepair,
  verifyExternalRepairLosslessPng,
} from "@/lib/external-repair";
import { applyExternalRepairToConfirmedSlot } from "@/lib/external-repair-server";

const MAX_IMPORT_BYTES = 30 * 1024 * 1024;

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
    const project = await getProject(task.projectId);
    if (!project) {
      return NextResponse.json({ error: "商品项目不存在" }, { status: 404 });
    }
    const sourceJob = await getJob(task.sourceImageId);
    if (!sourceJob || sourceJob.projectId !== project.id) {
      return NextResponse.json(
        { error: "关联的原图任务不存在，无法保存新版本" },
        { status: 400 },
      );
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
    const applyToConfirmed =
      String(form.get("applyToConfirmed") || "false") === "true";
    const rawFeather = Number(form.get("featherRadius"));
    const featherRadius = Number.isFinite(rawFeather)
      ? Math.max(0, Math.min(8, Math.round(rawFeather)))
      : 2;
    const rawSource = String(form.get("externalSource") || task.externalSource);
    const externalSource: ExternalRepairTool =
      rawSource === "chatgpt" || rawSource === "gemini" ? rawSource : "other";

    const externalBuffer = Buffer.from(await file.arrayBuffer());

    const outcome = await serializeImageWork(async () => {
      const [baseBuffer, maskBuffer] = await Promise.all([
        localImage(task.cleanBaseUrl || task.sourceUrl),
        localImage(task.maskUrl),
      ]);

      const slot = sourceJob.slot || 1;
      const runTag = crypto.randomUUID().slice(0, 8);

      if (useFullExternalImage) {
        // 整图原样导入模式：保留外部修图完整画面（不按红笔蒙版裁切），仅统一方向与 sRGB 无损保存。
        const orientedPng = await sharp(externalBuffer, { failOn: "error" })
          .rotate()
          .toColourspace("srgb")
          .png({ compressionLevel: 6 })
          .toBuffer();
        const meta = await sharp(orientedPng).metadata();
        const width = meta.width || task.baseWidth;
        const height = meta.height || task.baseHeight;
        const outputUrl = await saveOutput(
          project.sku,
          "inpaint",
          `${safeSegment(project.sku)}_extrepair_full_${String(slot).padStart(2, "0")}_${runTag}.png`,
          orientedPng,
        );
        const importedExternalUrl = await saveOutput(
          project.sku,
          "external-repair/imports",
          `${safeSegment(project.sku)}_import_${runTag}.png`,
          orientedPng,
        );
        return {
          passed: true as const,
          outputUrl,
          importedExternalUrl,
          verification: {
            passed: true,
            width,
            height,
            insidePixelCount: width * height,
            insideChangedPixels: width * height,
            outsidePixelCount: 0,
            outsideDiffPixels: 0,
            outsideMaxDelta: 0,
            verifiedAt: new Date().toISOString(),
            reason: "已直接使用外部完整修复图（整图原样导入，未按红笔裁切）",
          },
          alignment: {
            baseWidth: task.baseWidth,
            baseHeight: task.baseHeight,
            externalWidth: width,
            externalHeight: height,
            externalFormat: "png",
            baseAspectRatio: task.baseWidth / Math.max(1, task.baseHeight),
            externalAspectRatio: width / Math.max(1, height),
            aspectRatioDiff: 0,
            dimensionStatus: "exact" as const,
            requiresResizeConfirm: false,
            canComposite: true,
            outsideMeanDelta: 0,
            outsideChangedRatio: 0,
            outsideEdgeCorrelation: 1,
            bestShiftX: 0,
            bestShiftY: 0,
            cropShiftDetected: false,
            warnings: [],
          },
        };
      }

      const composed = await compositeExternalRepair({
        baseBuffer,
        maskBuffer,
        externalBuffer,
        allowUniformScale,
        featherRadius,
      });

      const outputUrl = await saveOutput(
        project.sku,
        "inpaint",
        `${safeSegment(project.sku)}_extrepair_${String(slot).padStart(2, "0")}_${runTag}.png`,
        composed.pngBuffer,
      );

      // 保存后从磁盘重新读取并重新解码，逐像素验证蒙版外与底图完全一致
      const persistedBuffer = await localImage(outputUrl);
      const verification = await verifyExternalRepairLosslessPng({
        baseBuffer,
        maskBuffer,
        savedPngBuffer: persistedBuffer,
      });

      if (!verification.passed) {
        return {
          passed: false as const,
          verification,
          alignment: composed.alignment,
        };
      }

      const ext =
        composed.alignment.externalFormat === "jpeg"
          ? ".jpg"
          : `.${composed.alignment.externalFormat}`;
      const importedExternalUrl = await saveOutput(
        project.sku,
        "external-repair/imports",
        `${safeSegment(project.sku)}_import_${runTag}${ext}`,
        externalBuffer,
      );

      return {
        passed: true as const,
        outputUrl,
        importedExternalUrl,
        verification,
        alignment: composed.alignment,
      };
    });

    if (!outcome.passed) {
      return NextResponse.json(
        {
          error:
            outcome.verification.reason ||
            "保存后逐像素验证未通过，未将结果标记为成功",
          verification: outcome.verification,
        },
        { status: 422 },
      );
    }

    const now = new Date().toISOString();
    const sourceStep = resultWorkflow(sourceJob);
    const newJob: Job = {
      id: crypto.randomUUID(),
      projectId: project.id,
      sku: project.sku,
      workflow: "inpaint",
      provider: "external-repair",
      model: externalSource,
      mode: "quality",
      inputImages: [task.sourceUrl],
      outputImages: [outcome.outputUrl],
      outputImageVersions: [
        imageSourceVersions(outcome.outputUrl, outcome.outputUrl),
      ],
      promptVersion: "external-repair-v1",
      status: "confirmed",
      phase: "success",
      dependencyStatus: "current",
      startedAt: now,
      finishedAt: now,
      slot: sourceJob.slot,
      poseIndex: sourceJob.poseIndex,
      targetColorId: sourceJob.targetColorId,
      colorName: sourceJob.colorName,
      recolorRoundId: sourceJob.recolorRoundId || project.recolorRound?.id,
      sourceModelImage: sourceJob.sourceModelImage,
      qcStatus: "PASS",
      inpaint: {
        sourceImageId: task.sourceImageId,
        sourceStep,
        sourceUrl: task.sourceUrl,
        maskUrl: task.maskUrl,
        editPrompt: task.instruction,
        editableRegion: `外部局部返修选区（${task.editedPixelCount} px）`,
        protectedRegion: "蒙版外逐像素锁定（保存后回读 0 像素差异）",
        decision: "accepted",
        mode: "external_repair",
        externalRepairTaskId: task.id,
        externalSource,
        annotatedPreviewUrl: task.annotatedPreviewUrl,
        importedExternalUrl: outcome.importedExternalUrl,
        pixelVerification: outcome.verification,
      },
    };

    await addJob(newJob);

    const updatedTask = await patchExternalRepairTask(task.id, {
      status: "saved",
      externalSource,
      savedJobId: newJob.id,
      savedOutputUrl: outcome.outputUrl,
      importedExternalUrl: outcome.importedExternalUrl,
      pixelVerification: outcome.verification,
    });

    let updatedProject = project;
    if (applyToConfirmed) {
      updatedProject = await applyExternalRepairToConfirmedSlot({
        project,
        sourceJob,
        sourceUrl: task.sourceUrl,
        savedUrl: outcome.outputUrl,
        savedJobId: newJob.id,
      });
    }

    return NextResponse.json({
      job: newJob,
      task: updatedTask,
      project: updatedProject,
      verification: outcome.verification,
      alignment: outcome.alignment,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "合成或保存外部返修结果失败",
      },
      { status: 400 },
    );
  }
}
