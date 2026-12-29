import "server-only";
import crypto from "node:crypto";
import JSZip from "jszip";
import sharp from "sharp";
import {
  addJob,
  getBatchExternalRepairTask,
  getJob,
  getProject,
  listJobs,
  patchBatchExternalRepairTask,
  patchJob,
  saveBatchExternalRepairTask,
  updateProject,
  type BatchExternalRepairTask,
  type Job,
  type Project,
} from "./db";
import type {
  BatchExternalRepairCandidate,
  BatchExternalRepairEditType,
  BatchExternalRepairItem,
} from "./batch-external-repair-types";
import {
  buildBatchExportFileName,
  buildBatchExternalRepairPrompt,
  sanitizeFilePart,
} from "./batch-external-repair-types";
import {
  extractVisualSignature,
  matchBatchExternalRepairCandidates,
  type MatchableCandidateInput,
  type MatchableTaskItem,
} from "./batch-external-repair-matcher";
import { localImage, saveOutput, storedOutputExists } from "./ai/storage";
import { safeSegment, sha } from "./ai/validators";
import { MAX_INPUT_PIXELS, rotatedDimensions, serializeImageWork } from "./image-limits";
import { imageSourceVersions } from "./image-sources";
import { activeIndependentReference } from "./recolor-reference-source";
import { collectProjectProductCloseups, type ExternalRepairTool } from "./external-repair-types";
import { applyExternalRepairToConfirmedSlot } from "./external-repair-server";
import { resultWorkflow } from "./tryon-confirmation";
import { runUnifiedConsistencyCheck } from "./ai/qc-orchestrator";

export const MAX_BATCH_IMPORT_FILES = 60;
export const MAX_BATCH_IMPORT_FILE_BYTES = 30 * 1024 * 1024;
const ALLOWED_FORMATS = new Set(["png", "jpeg", "webp"]);

function inferEditType(workflow: Job["workflow"]): BatchExternalRepairEditType {
  if (workflow === "recolor") return "recolor";
  if (workflow === "pose") return "pose";
  return "local_repair";
}

function buildDisplayPosition(job: Job): string {
  const wf = resultWorkflow(job);
  const slot = job.slot || 1;
  if (wf === "recolor") {
    return `${job.colorName || "目标色款"} · 姿势${slot}`;
  }
  if (wf === "pose") return `姿势${slot}`;
  return `换装候选${slot}`;
}

export async function createBatchExternalRepairTask(input: {
  projectId: string;
  jobIds: string[];
  commonInstruction?: string;
  itemInstructions?: Record<string, string>;
  editType?: BatchExternalRepairEditType;
  externalPlatform?: ExternalRepairTool;
}): Promise<BatchExternalRepairTask> {
  const project = await getProject(input.projectId);
  if (!project) throw new Error("商品项目不存在");
  const uniqueJobIds = [...new Set(input.jobIds.filter(Boolean))];
  if (!uniqueJobIds.length) throw new Error("请先选择至少 1 张待修图片");

  const jobs: Job[] = [];
  for (const jobId of uniqueJobIds) {
    const job = await getJob(jobId);
    if (!job || job.projectId !== project.id) {
      throw new Error(`找不到待修图片任务：${jobId}`);
    }
    if (!job.outputImages?.[0]) {
      throw new Error(`任务 ${jobId} 尚未生成已保存的图片，无法加入外部修图`);
    }
    jobs.push(job);
  }

  const productRefUrls: string[] = [];
  const pushRef = async (list: string[], url?: string) => {
    if (!url || !url.startsWith("/api/files/") || list.includes(url)) return;
    if (await storedOutputExists(url)) list.push(url);
  };
  await pushRef(productRefUrls, project.assets.garmentCropImage || project.assets.garmentImage);
  for (const closeup of collectProjectProductCloseups(project.assets as Record<string, unknown>).slice(0, 4)) {
    await pushRef(productRefUrls, closeup.url);
  }

  const items: BatchExternalRepairItem[] = [];
  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    const sourceUrl = job.outputImages[0];
    const buf = await localImage(sourceUrl);
    const dims = await rotatedDimensions(buf);
    const sourceHash = sha(buf);
    const itemId = `ER${String(i + 1).padStart(2, "0")}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const colorRefUrls: string[] = [];
    const targetColor = job.targetColorId
      ? (project.targetColors || []).find((c) => c.id === job.targetColorId)
      : undefined;
    if (targetColor) {
      const indep = activeIndependentReference(targetColor)?.path;
      await pushRef(colorRefUrls, indep || targetColor.cropImage);
    }
    if (job.workflow === "recolor" && job.sourceModelImage) {
      await pushRef(colorRefUrls, job.sourceModelImage);
    }

    const qcIssues = [
      ...(job.qualityIssues || []),
      ...(job.consistencyCheck?.issues || []),
    ].filter(Boolean);
    const defaultItemInst =
      input.itemInstructions?.[job.id]?.trim() ||
      (qcIssues.length
        ? `待核对修复项（来自质检记录，请以原图和参考图为准）：${qcIssues.slice(0, 3).join("；")}`
        : "修复当前图片中的局部缺陷，保持其余服装结构、人物与背景原样。");

    const ext = sourceUrl.toLowerCase().endsWith(".png") ? "png" : "jpg";
    const wf = resultWorkflow(job);
    const slot = job.slot || 1;
    items.push({
      itemId,
      projectId: project.id,
      sku: project.sku,
      workflow: wf,
      jobId: job.id,
      targetColorId: job.targetColorId,
      colorName: job.colorName || targetColor?.userConfirmedName || targetColor?.name,
      colorVersion: targetColor?.referenceRegionAnalysis?.analyzedAt || job.recolorRoundId,
      slot,
      displayPosition: buildDisplayPosition(job),
      sourceUrl,
      sourceHash,
      sourceWidth: dims.width,
      sourceHeight: dims.height,
      sourceJobUpdatedAt: job.finishedAt || job.startedAt,
      itemInstruction: defaultItemInst,
      qcIssuesSnapshot: qcIssues.slice(0, 6),
      productRefUrls: [...productRefUrls],
      colorRefUrls,
      exportFileName: buildBatchExportFileName({
        sku: project.sku,
        colorName: job.colorName || targetColor?.userConfirmedName || targetColor?.name,
        workflow: wf,
        slot,
        itemId,
        ext,
      }),
      importStatus: "pending",
    });
  }

  const uniqueColors = new Set(items.map((item) => item.targetColorId || item.colorName || "").filter(Boolean));
  const uniqueRefs = new Set([
    ...items.flatMap((item) => item.productRefUrls),
    ...items.flatMap((item) => item.colorRefUrls),
  ]);
  const primaryWorkflow = items[0].workflow;
  const editType = input.editType || inferEditType(primaryWorkflow);
  const commonInstruction = (input.commonInstruction || "").trim() ||
    (primaryWorkflow === "recolor"
      ? "严格按各色款参考图修复变色区域颜色与盘扣/配件配色，清除旧色残留，保持自然光影、褶皱与缎面/面料质感。"
      : "只修改标注或说明的缺陷部位，保持原服装版型、纹理、人物、姿势与背景完全不变。");

  const generatedPrompt = buildBatchExternalRepairPrompt({
    items,
    commonInstruction,
    referenceCount: uniqueRefs.size,
    hasMultipleColors: uniqueColors.size > 1,
  });

  const now = new Date().toISOString();
  const task: BatchExternalRepairTask = {
    id: crypto.randomUUID(),
    projectId: project.id,
    sku: project.sku,
    workflow: primaryWorkflow,
    editType,
    commonInstruction,
    generatedPrompt,
    externalPlatform: input.externalPlatform || "gemini",
    items,
    candidates: [],
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };

  return saveBatchExternalRepairTask(task);
}

export async function buildBatchExternalRepairZip(
  task: BatchExternalRepairTask,
): Promise<{ zipBuffer: Buffer; fileName: string }> {
  const zip = new JSZip();
  const pendingFolder = zip.folder("01_待修原图")!;
  const refFolder = zip.folder("02_参考图")!;

  for (const item of task.items) {
    const buf = await localImage(item.sourceUrl);
    pendingFolder.file(item.exportFileName, buf);
  }

  const addedRefs = new Map<string, string>();
  let refSeq = 1;
  const addReference = async (url: string, label: string) => {
    if (addedRefs.has(url)) return addedRefs.get(url)!;
    const buf = await localImage(url);
    const ext = url.toLowerCase().endsWith(".png") ? "png" : "jpg";
    const fileName = `REF_${String(refSeq).padStart(2, "0")}_${sanitizeFilePart(label, "ref")}.${ext}`;
    refSeq += 1;
    refFolder.file(fileName, buf);
    addedRefs.set(url, fileName);
    return fileName;
  };

  const manifestItems = [];
  for (const item of task.items) {
    const prodFiles: string[] = [];
    for (let i = 0; i < item.productRefUrls.length; i += 1) {
      prodFiles.push(await addReference(item.productRefUrls[i], `${item.sku}_商品参考${i + 1}`));
    }
    const colorFiles: string[] = [];
    for (let i = 0; i < item.colorRefUrls.length; i += 1) {
      colorFiles.push(
        await addReference(
          item.colorRefUrls[i],
          `${item.colorName || "色款"}_参考${i + 1}`,
        ),
      );
    }
    manifestItems.push({
      itemId: item.itemId,
      sku: item.sku,
      workflow: item.workflow,
      jobId: item.jobId,
      targetColorId: item.targetColorId,
      colorName: item.colorName,
      slot: item.slot,
      displayPosition: item.displayPosition,
      exportFileName: `01_待修原图/${item.exportFileName}`,
      sourceHash: item.sourceHash,
      productRefFiles: prodFiles.map((f) => `02_参考图/${f}`),
      colorRefFiles: colorFiles.map((f) => `02_参考图/${f}`),
      itemInstruction: item.itemInstruction,
    });
  }

  const instructionsTxt = [
    "【使用说明】",
    "1. 请先解压本 ZIP 压缩包，再将“01_待修原图”和“02_参考图”中的图片上传到 Gemini 或 ChatGPT（外部平台无法直接编辑压缩包内图片）。",
    "2. 02_参考图 目录下以 REF_ 开头的文件仅作款式/配色参考，不要当作待修图输出。",
    "3. 修图完成后，将下载的结果图统一放进同一个本地文件夹，回到工作台点击“导入修图文件夹”即可自动匹配归位。",
    "",
    "================ 外部修图咒语（可直接复制） ================",
    "",
    task.generatedPrompt,
    "",
  ].join("\n");

  zip.file("03_修图咒语与说明.txt", instructionsTxt);
  zip.file(
    "manifest.json",
    JSON.stringify(
      {
        version: 1,
        taskId: task.id,
        projectId: task.projectId,
        sku: task.sku,
        workflow: task.workflow,
        editType: task.editType,
        exportedAt: new Date().toISOString(),
        commonInstruction: task.commonInstruction,
        items: manifestItems,
      },
      null,
      2,
    ),
  );

  const zipBuffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  await patchBatchExternalRepairTask(task.id, {
    status: task.status === "draft" ? "exported" : task.status,
    exportedAt: new Date().toISOString(),
  });
  const fileName = `${sanitizeFilePart(task.sku, "SKU")}_外部批量修图_${task.items.length}张_${task.id.slice(0, 6)}.zip`;
  return { zipBuffer, fileName };
}

export async function importBatchExternalRepairFiles(input: {
  taskId: string;
  files: Array<{ fileName: string; relativePath: string; buffer: Buffer }>;
}): Promise<BatchExternalRepairTask> {
  const task = await getBatchExternalRepairTask(input.taskId);
  if (!task) throw new Error("批量外部修图任务不存在");
  if (!input.files.length) throw new Error("未选择任何文件");
  if (input.files.length > MAX_BATCH_IMPORT_FILES) {
    throw new Error(`单次最多导入 ${MAX_BATCH_IMPORT_FILES} 个文件，请分批导入以免内存不足`);
  }

  // 1) 提取本任务内所有原图的视觉特征
  const matchableItems: MatchableTaskItem[] = [];
  for (const item of task.items) {
    const srcBuf = await localImage(item.sourceUrl);
    const sig = await serializeImageWork(() => extractVisualSignature(srcBuf));
    matchableItems.push({
      itemId: item.itemId,
      signature: sig,
      alreadyApplied: item.importStatus === "applied",
    });
  }

  // 2) 校验并解码导入文件（受控串行/低并发防 OOM，只信任真实内容不信任扩展名）
  const skippedDetails: Array<{ path: string; reason: string }> = [];
  const validCandidates: Array<{
    candidate: BatchExternalRepairCandidate;
    matchInput: MatchableCandidateInput;
  }> = [];
  const invalidCandidates: BatchExternalRepairCandidate[] = [];

  for (const file of input.files) {
    const relPath = file.relativePath || file.fileName;
    if (!file.buffer.length) {
      skippedDetails.push({ path: relPath, reason: "空文件" });
      continue;
    }
    if (file.buffer.length > MAX_BATCH_IMPORT_FILE_BYTES) {
      skippedDetails.push({ path: relPath, reason: "超过 30MB 单文件上限" });
      continue;
    }
    // 跳过系统隐藏文件与参考清单
    if (/(^|\/)(\.DS_Store|Thumbs\.db|manifest\.json|.*\.txt)$/i.test(relPath)) {
      skippedDetails.push({ path: relPath, reason: "非图片辅助文件" });
      continue;
    }

    try {
      const decoded = await serializeImageWork(async () => {
        const meta = await sharp(file.buffer, {
          failOn: "error",
          limitInputPixels: MAX_INPUT_PIXELS,
        }).metadata();
        const format = (meta.format || "").toLowerCase();
        if (!format || !ALLOWED_FORMATS.has(format) || !meta.width || !meta.height) {
          throw new Error(`不支持的图片格式（${format || "未知"}），仅支持 PNG / JPG / WebP`);
        }
        const sig = await extractVisualSignature(file.buffer);
        const orientedPng = await sharp(file.buffer, {
          failOn: "error",
          limitInputPixels: MAX_INPUT_PIXELS,
        })
          .rotate()
          .toColourspace("srgb")
          .png({ compressionLevel: 6 })
          .toBuffer();
        return { format, sig, orientedPng };
      });

      const candidateId = crypto.randomUUID();
      const fileHash = sha(file.buffer);
      const storedUrl = await saveOutput(
        task.sku,
        `external-repair/batch-imports/${safeSegment(task.id)}`,
        `${candidateId.slice(0, 8)}_${sanitizeFilePart(file.fileName, "img")}.png`,
        decoded.orientedPng,
      );

      const candidate: BatchExternalRepairCandidate = {
        candidateId,
        fileName: file.fileName,
        relativePath: relPath,
        storedUrl,
        fileHash,
        width: decoded.sig.width,
        height: decoded.sig.height,
        format: decoded.format,
        fileSize: file.buffer.length,
        confidenceTier: "unmatched",
        score: 0,
        marginOverSecond: 0,
        reasons: [],
        warnings: [],
      };
      validCandidates.push({
        candidate,
        matchInput: {
          candidateId,
          fileName: file.fileName,
          fileHash,
          signature: decoded.sig,
        },
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "图片解码失败或文件已损坏";
      skippedDetails.push({ path: relPath, reason });
      invalidCandidates.push({
        candidateId: crypto.randomUUID(),
        fileName: file.fileName,
        relativePath: relPath,
        fileHash: sha(file.buffer),
        width: 0,
        height: 0,
        fileSize: file.buffer.length,
        confidenceTier: "invalid",
        score: 0,
        marginOverSecond: 0,
        reasons: [],
        warnings: [],
        error: reason,
      });
    }
  }

  // 3) 执行多层联合匹配
  const decisions = matchBatchExternalRepairCandidates(
    matchableItems,
    validCandidates.map((entry) => entry.matchInput),
    task.editType,
  );
  const decisionById = new Map(decisions.map((d) => [d.candidateId, d]));

  const mergedCandidates: BatchExternalRepairCandidate[] = [
    ...validCandidates.map(({ candidate }) => {
      const d = decisionById.get(candidate.candidateId);
      if (!d) return candidate;
      return {
        ...candidate,
        detectedItemId: d.detectedItemId,
        matchedItemId: d.matchedItemId,
        confidenceTier: d.confidenceTier,
        score: d.score,
        marginOverSecond: d.marginOverSecond,
        reasons: d.reasons,
        warnings: d.warnings,
        duplicateOfCandidateId: d.duplicateOfCandidateId,
      };
    }),
    ...invalidCandidates,
  ];

  // 更新尚未 applied 的 item 匹配状态
  const updatedItems = task.items.map((item) => {
    if (item.importStatus === "applied") return item;
    const reliableCand = mergedCandidates.find(
      (c) => c.matchedItemId === item.itemId && c.confidenceTier === "reliable",
    );
    if (reliableCand) {
      const d = decisionById.get(reliableCand.candidateId);
      return {
        ...item,
        importStatus: "matched_reliable" as const,
        matchEvidence: {
          layer: d?.layer || "visual",
          score: reliableCand.score,
          marginOverSecond: reliableCand.marginOverSecond,
          detectedItemId: reliableCand.detectedItemId,
          reasons: reliableCand.reasons,
          warnings: reliableCand.warnings,
        },
      };
    }
    const reviewCand = mergedCandidates.find(
      (c) => c.matchedItemId === item.itemId && c.confidenceTier === "needs_review",
    );
    if (reviewCand) {
      const d = decisionById.get(reviewCand.candidateId);
      return {
        ...item,
        importStatus: "needs_review" as const,
        matchEvidence: {
          layer: d?.layer || "visual",
          score: reviewCand.score,
          marginOverSecond: reviewCand.marginOverSecond,
          detectedItemId: reviewCand.detectedItemId,
          reasons: reviewCand.reasons,
          warnings: reviewCand.warnings,
        },
      };
    }
    return item;
  });

  const reliableCount = mergedCandidates.filter((c) => c.confidenceTier === "reliable").length;
  const needsReviewCount = mergedCandidates.filter((c) => c.confidenceTier === "needs_review").length;
  const unmatchedOrDuplicateCount = mergedCandidates.filter(
    (c) => c.confidenceTier === "unmatched" || c.confidenceTier === "duplicate",
  ).length;

  const updated = await patchBatchExternalRepairTask(task.id, {
    items: updatedItems,
    candidates: [...mergedCandidates, ...task.candidates.filter((c) => c.applied)],
    lastImportedAt: new Date().toISOString(),
    lastImportSummary: {
      importedAt: new Date().toISOString(),
      scannedCount: input.files.length,
      validImageCount: validCandidates.length,
      skippedCount: skippedDetails.length,
      failedCount: invalidCandidates.length,
      reliableCount,
      needsReviewCount,
      unmatchedOrDuplicateCount,
      skippedDetails: skippedDetails.slice(0, 30),
    },
  });
  return updated!;
}

async function detectSlotVersionConflict(
  project: Project,
  item: BatchExternalRepairItem,
): Promise<string | undefined> {
  const jobs = await listJobs({ projectId: project.id, workflow: item.workflow });
  const latest = jobs.find(
    (j) =>
      resultWorkflow(j) === item.workflow &&
      (j.slot || 1) === item.slot &&
      (item.workflow !== "recolor" || j.targetColorId === item.targetColorId) &&
      !["failed", "stale", "interrupted"].includes(j.status) &&
      j.outputImages?.[0],
  );
  if (!latest) return undefined;
  if (latest.id !== item.jobId && latest.outputImages[0] !== item.sourceUrl) {
    return `原位置（${item.displayPosition}）在外部修图期间已被新版本替换，已阻止自动覆盖`;
  }
  return undefined;
}

export async function applyBatchExternalRepairPairs(input: {
  taskId: string;
  pairs: Array<{ itemId: string; candidateId: string; forceOnConflict?: boolean }>;
  externalSource?: ExternalRepairTool;
}): Promise<{
  task: BatchExternalRepairTask;
  results: Array<{
    itemId: string;
    candidateId: string;
    status: "applied" | "idempotent" | "conflict" | "error";
    jobId?: string;
    outputUrl?: string;
    message?: string;
  }>;
}> {
  const task = await getBatchExternalRepairTask(input.taskId);
  if (!task) throw new Error("批量外部修图任务不存在");
  let project = await getProject(task.projectId);
  if (!project) throw new Error("商品项目不存在");

  const results: Array<{
    itemId: string;
    candidateId: string;
    status: "applied" | "idempotent" | "conflict" | "error";
    jobId?: string;
    outputUrl?: string;
    message?: string;
  }> = [];

  const updatedItems = [...task.items];
  const updatedCandidates = [...task.candidates];

  for (const pair of input.pairs) {
    const itemIdx = updatedItems.findIndex((i) => i.itemId === pair.itemId);
    const candIdx = updatedCandidates.findIndex((c) => c.candidateId === pair.candidateId);
    if (itemIdx < 0 || candIdx < 0) {
      results.push({
        itemId: pair.itemId,
        candidateId: pair.candidateId,
        status: "error",
        message: "找不到对应的任务项或导入候选图",
      });
      continue;
    }

    const item = updatedItems[itemIdx];
    const cand = updatedCandidates[candIdx];

    // 幂等保护：同一 itemId + candidateId 已应用则直接复用
    if (item.importStatus === "applied" && item.appliedCandidateId === cand.candidateId && item.appliedJobId) {
      results.push({
        itemId: item.itemId,
        candidateId: cand.candidateId,
        status: "idempotent",
        jobId: item.appliedJobId,
        outputUrl: item.appliedOutputUrl,
        message: "已归位（幂等跳过重复写入）",
      });
      continue;
    }

    if (!cand.storedUrl || !(await storedOutputExists(cand.storedUrl))) {
      results.push({
        itemId: item.itemId,
        candidateId: cand.candidateId,
        status: "error",
        message: "导入的图片文件不存在或未持久化成功",
      });
      continue;
    }

    const sourceJob = await getJob(item.jobId);
    if (!sourceJob) {
      results.push({
        itemId: item.itemId,
        candidateId: cand.candidateId,
        status: "error",
        message: "原位置任务记录已不存在",
      });
      continue;
    }

    if (!pair.forceOnConflict) {
      const conflictReason = await detectSlotVersionConflict(project, item);
      if (conflictReason) {
        updatedItems[itemIdx] = { ...item, importStatus: "conflict" };
        results.push({
          itemId: item.itemId,
          candidateId: cand.candidateId,
          status: "conflict",
          message: conflictReason,
        });
        continue;
      }
    }

    // 1) 将已验证的新图复制到正式输出目录（不覆盖原文件）
    const candBuffer = await localImage(cand.storedUrl);
    const runTag = crypto.randomUUID().slice(0, 8);
    const outputUrl = await saveOutput(
      project.sku,
      "inpaint",
      `${safeSegment(project.sku)}_batch_ext_${safeSegment(item.itemId)}_${runTag}.png`,
      candBuffer,
    );

    const now = new Date().toISOString();
    const newJobId = crypto.randomUUID();
    const sourceLabel = input.externalSource || task.externalPlatform || "other";

    // 2) 创建新版本 Job，不继承旧质检分数、不自动标已确认，标记“已出图 · 待质检”
    const newJob: Job = {
      id: newJobId,
      projectId: project.id,
      sku: project.sku,
      workflow: "inpaint",
      provider: `外部批量修图 (${sourceLabel.toUpperCase()})`,
      model: `external-batch-repair:${sourceLabel}`,
      mode: sourceJob.mode,
      inputImages: [item.sourceUrl],
      outputImages: [outputUrl],
      inputImageVersions: [imageSourceVersions(item.sourceUrl)],
      outputImageVersions: [imageSourceVersions(outputUrl)],
      promptVersion: "external-batch-repair-v1",
      status: "generating",
      requestStatus: "generating",
      phase: "qc_queued",
      dependencyStatus: "current",
      startedAt: now,
      requestStartedAt: now,
      finishedAt: now,
      requestFinishedAt: now,
      slot: item.slot,
      poseIndex: sourceJob.poseIndex,
      poseInstruction: sourceJob.poseInstruction,
      poseReferenceImage: sourceJob.poseReferenceImage,
      poseSceneSource: sourceJob.poseSceneSource,
      poseReferenceAnalysis: sourceJob.poseReferenceAnalysis,
      poseGarmentModelImage: sourceJob.poseGarmentModelImage,
      poseGarmentEvidence: sourceJob.poseGarmentEvidence,
      sourceModelImage: sourceJob.sourceModelImage,
      targetColorId: sourceJob.targetColorId,
      colorName: sourceJob.colorName,
      recolorRoundId: sourceJob.recolorRoundId || project.recolorRound?.id,
      recolorTask: sourceJob.recolorTask,
      confirmedGarmentSpec: sourceJob.confirmedGarmentSpec,
      correctionQualityBaseline: sourceJob.correctionQualityBaseline || item.sourceUrl,
      qcStatus: undefined,
      inpaint: {
        sourceImageId: sourceJob.id,
        sourceStep: item.workflow,
        sourceUrl: item.sourceUrl,
        maskUrl: item.maskUrl || "",
        editPrompt: `${task.commonInstruction}\n${item.itemInstruction}`.trim(),
        decision: "pending",
        mode: "external_repair",
        externalRepairTaskId: task.id,
        externalSource: sourceLabel,
        importedExternalUrl: cand.storedUrl,
      },
    };
    await addJob(newJob);

    // 3) 同步更新槽位展示引用（完整保留历史 Job 与磁盘文件；母图替换只标依赖项 stale）
    project = await applyExternalRepairToConfirmedSlot({
      project,
      sourceJob,
      sourceUrl: item.sourceUrl,
      savedUrl: outputUrl,
      savedJobId: newJobId,
    });

    // 4) 立即异步触发真实重新质检（复用现有统一质检编排）
    void runUnifiedConsistencyCheck(project.id, newJobId, { trigger: "auto" }).catch(() => {});

    updatedItems[itemIdx] = {
      ...item,
      importStatus: "applied",
      appliedJobId: newJobId,
      appliedOutputUrl: outputUrl,
      previousOutputUrl: item.sourceUrl,
      appliedCandidateId: cand.candidateId,
      appliedAt: now,
      matchEvidence: {
        layer: cand.matchedItemId === item.itemId ? (cand.detectedItemId ? "item_id" : "visual") : "manual",
        score: cand.score,
        marginOverSecond: cand.marginOverSecond,
        detectedItemId: cand.detectedItemId,
        reasons: cand.reasons.length ? cand.reasons : ["人工点选配对"],
        warnings: cand.warnings,
      },
    };
    updatedCandidates[candIdx] = { ...cand, matchedItemId: item.itemId, applied: true };

    results.push({
      itemId: item.itemId,
      candidateId: cand.candidateId,
      status: "applied",
      jobId: newJobId,
      outputUrl,
      message: "外部修图已回填，正在重新质检",
    });
  }

  const appliedCount = updatedItems.filter((i) => i.importStatus === "applied").length;
  const nextStatus =
    appliedCount === 0
      ? task.status
      : appliedCount === updatedItems.length
        ? "completed"
        : "partial_applied";

  const savedTask = await patchBatchExternalRepairTask(task.id, {
    items: updatedItems,
    candidates: updatedCandidates,
    status: nextStatus,
  });

  return { task: savedTask!, results };
}

export async function revertBatchExternalRepairItems(input: {
  taskId: string;
  itemIds?: string[];
}): Promise<{
  task: BatchExternalRepairTask;
  reverted: string[];
  conflicts: Array<{ itemId: string; reason: string }>;
}> {
  const task = await getBatchExternalRepairTask(input.taskId);
  if (!task) throw new Error("批量外部修图任务不存在");
  let project = await getProject(task.projectId);
  if (!project) throw new Error("商品项目不存在");

  const targetIds = new Set(
    input.itemIds?.length
      ? input.itemIds
      : task.items.filter((i) => i.importStatus === "applied").map((i) => i.itemId),
  );

  const updatedItems = [...task.items];
  const reverted: string[] = [];
  const conflicts: Array<{ itemId: string; reason: string }> = [];

  for (let i = 0; i < updatedItems.length; i += 1) {
    const item = updatedItems[i];
    if (!targetIds.has(item.itemId) || item.importStatus !== "applied" || !item.appliedJobId) {
      continue;
    }

    // 撤销前检查后续版本冲突：若当前位置已被更晚的新版本覆盖，禁止盲目撤销
    const jobs = await listJobs({ projectId: project.id, workflow: item.workflow });
    const latest = jobs.find(
      (j) =>
        resultWorkflow(j) === item.workflow &&
        (j.slot || 1) === item.slot &&
        (item.workflow !== "recolor" || j.targetColorId === item.targetColorId) &&
        !["failed", "stale", "interrupted"].includes(j.status) &&
        j.outputImages?.[0],
    );
    if (latest && latest.id !== item.appliedJobId) {
      conflicts.push({
        itemId: item.itemId,
        reason: `${item.displayPosition} 在回填后已有更新版本，已阻止撤销覆盖`,
      });
      continue;
    }

    await patchJob(item.appliedJobId, {
      status: "stale",
      dependencyStatus: "stale",
    });

    const sourceJob = await getJob(item.jobId);
    if (sourceJob && item.previousOutputUrl) {
      project = await applyExternalRepairToConfirmedSlot({
        project,
        sourceJob,
        sourceUrl: item.appliedOutputUrl || item.previousOutputUrl,
        savedUrl: item.previousOutputUrl,
      });
    } else if (item.workflow === "recolor" && item.targetColorId && item.previousOutputUrl) {
      const colors = (project.targetColors || []).map((c) => {
        if (c.id !== item.targetColorId) return c;
        const nextPoseResults = [...(c.poseResults || [])];
        nextPoseResults[item.slot - 1] = item.previousOutputUrl!;
        return { ...c, poseResults: nextPoseResults };
      });
      project = await updateProject(project.id, { targetColors: colors });
    }

    updatedItems[i] = {
      ...item,
      importStatus: "reverted",
    };
    reverted.push(item.itemId);
  }

  const remainingApplied = updatedItems.filter((i) => i.importStatus === "applied").length;
  const savedTask = await patchBatchExternalRepairTask(task.id, {
    items: updatedItems,
    status: remainingApplied > 0 ? "partial_applied" : "exported",
  });

  return { task: savedTask!, reverted, conflicts };
}
