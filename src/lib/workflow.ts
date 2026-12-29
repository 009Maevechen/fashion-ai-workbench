import { confirmedGarmentCurrent, requireConfirmedGarment, confirmedGarmentFacts, confirmedGarmentSource, type ConfirmedGarmentSpec } from "./confirmed-garment";
import { confirmedGarmentLock } from "./confirmed-garment-lock";
import "server-only";
import crypto from "node:crypto";
import { currentOperationId } from "./operation-context";
import { hasSpecialSurfaceFinish } from "./surface-finish";
import {
  addJob,
  getJob,
  getProject,
  linkJobToOperation,
  listJobs,
  patchJob,
  updateProject,
  updateProjectWith,
  type GarmentDetailReference,
  type GarmentDetailLock,
  type InpaintMeta,
  type Job,
  type ProductType,
  type Project,
  type PoseBaseMode,
  type PoseReferenceAnalysis,
  type TargetColor,
  type PartColorOverride,
} from "./db";
import { generateImage } from "./ai/generate";
import { eraseModelGarment } from "./ai/garment-erase-run";
import { decideEraseFit } from "./garment-erase-fit";
import { isStagedEraseUrl } from "./staged-erase";
import { billingExposureForStage } from "./billing-exposure";
import { GARMENT_ERASED_BASE_RULE } from "./ai/prompts/garment-one-to-one";
import { resolveWorkflowModel } from "./ai/provider-settings";
import {
  downloadImage,
  localImage,
  saveOutput,
  storedOutputExists,
  toDataUrl,
} from "./ai/storage";
import {
  prepareProviderInput,
  sha,
  validateOutput,
  validateProductUpload,
  validateUpload,
  safeSegment,
} from "./ai/validators";
import type { GenerationMode, WorkflowType } from "./ai/types";
import type { ModelSlot } from "./ai/provider-settings-types";
import {
  TRYON_PROMPT_VERSION,
} from "./ai/prompts/tryon";
import { ensureGarmentDetailReferenceBoard } from "./ai/garment-detail-reference-board";
import {
  poseInputImages,
  posePrompt,
  poseReferenceTryonImages,
  poseReferenceTryonPrompt,
  POSE_PROMPT_VERSION,
  resolvePoseReferenceSide,
  type PoseGarmentEvidence,
} from "./ai/prompts/pose";
import { currentRecolorEditInstruction, currentRecolorPrompt, RECOLOR_TASK_PROMPT_VERSION } from "./ai/prompts/recolor-task";
import { buildRecolorTask, originalRecolorButtonSource, type RecolorTask } from "./recolor-task";
import { locateRecolorButtons, resolveRecolorButtonModel } from "./ai/recolor-button-protection";
import { restoreOriginalButtons } from "./recolor-button-regions";
import { recolorProviderMask } from "./ai/image-mask";
import { ensureRecolorRegionAnalysis } from "./ai/recolor-region-analysis";
import {
  fashnInpaintInstruction,
  fashnPoseInstruction,
  fashnReferenceTryonInstruction,
} from "./ai/prompts/fashn-edit";
import { inpaintPrompt, INPAINT_PROMPT_VERSION } from "./ai/prompts/inpaint";
import { analyzePoseReferences } from "./ai/pose-reference-analysis";
import { preparePoseSkeletonGuidance } from "./ai/pose-skeleton-verifier-service";
import { assertDistinctPoseReferences, manualPoseSupplement, poseConsistencyJobPatch, poseTaskInstructions, POSE_QUALITY_REGRESSION_MESSAGE } from "./pose-task-contract";
import { POSE_ANALYSIS_VERSION } from "./pose-analysis-version";
import {
  canManuallyConfirmJob,
  resultWorkflow,
  tryonCompletionPatch,
  tryonSubjectFidelityFailurePatch,
} from "./tryon-confirmation";
import {mergeRecolorPoseResults} from "./recolor-collection";
import { buildProductProtectionPrompt } from "./product-structure";
import {
  normalizeTryonDetailRequirements,
} from "./tryon-detail-requirements";
import { appendModelRunRecord } from "./model-runs";
import { optimizeFinalImage } from "./image-optimize";
import { cachedPrepare } from "./image-cache";
import { acquireProviderSlot, acquireProviderSlotWithMetrics } from "./provider-concurrency";
import {
  generationProviderConcurrency,
  providerSafeGenerationMode,
} from "./generation-performance";
import { optimizePrompt } from "./ai/prompt-optimize";
import { checkGarmentConsistency } from "./ai/garment-consistency";
import { runUnifiedConsistencyCheck } from "./ai/qc-orchestrator";
import { appendQcStageDiagnostic } from "./ai/qc-diagnostics";
import { isOperationCancelled } from "./generation-cancel";
import { correctionActionsFromRequest, correctionOverridePreface, lockForCorrection } from "./correction-actions";
import { faceVisibilityPrompt } from "./ai/prompts/face-visibility";
import {
  correctionCommandText,
  correctionPlanFromText,
  deterministicCorrectionCommandPlan,
  type CorrectionCommandPlan,
} from "./correction-command";
import { checkCorrectionCommand } from "./ai/correction-check";
import type { RecolorStructureMode } from "./recolor-structure";
import { analyzeGarmentDesign } from "./ai/garment-detail-lock";
import {
  buildGarmentDetailProtectedDetails,
  garmentDetailFieldFacts,
  assertGarmentDetailReferencesApplied,
  collectGarmentDetailReferences,
  requiresStrictGarmentVisualValidation,
} from "./garment-detail-lock";
import { resolveConfirmedRecolorSources } from "./recolor-sources";
import {stripeVariantName} from "./color-shared-base";
import { analyzeModelReference } from "./ai/tryon-model-reference";
import { runTryOnConsistencyCheck } from "./ai/tryon-consistency";
import {
  buildConfirmedTryOnEditTask,
  runTryOnEdit,
  shouldPersistCanonicalModelReferenceAnalysis,
  type TryOnEditTask,
} from "./tryon-edit-pipeline";
import { randomGenerationSeed } from "./generation-seed";
import {
  explainGenerationError,
  generationCostDisclosure,
  providerContentSafetyStage,
  type GenerationFailureStage,
} from "./generation-retry";
import {
  evaluateProviderPolicy,
  resolveCurrentContentReview,
  providerModerationFromError,
  type ContentAuditEvent,
} from "./content-policy";
import { computeTargetSize, resolveSizeTier, checkOutputDimensions } from "./generation-size";
import { assertRecolorRound, jobInRecolorRound, manualRecolorButtonCheck } from "./recolor-round";
import { rotatedDimensions, normalizeToSize, padToRatio } from "./image-limits";
import { checkCorrectionQuality } from "./correction-quality";
import {
  checkRecolorColorMatch,
  checkRecolorWithRegionPlan,
  resolveRecolorGroupColorConsistency,
} from "./recolor-color-check";
import { assertFormalImageSource, imageSourceVersions } from "./image-sources";
import { checkInpaintProtectedRegion } from "./inpaint-qc";
import { resolveGenerationQualityBaseline } from "./generation-quality-baseline";
export const DEFAULT_DETAILS =
  "保持服装领口、袖口、肩部、下摆、纽扣数量、印花位置、白色包边、面料纹理和服装长度，不得增加或删除口袋、腰带、纽扣、印花或装饰。";
export async function persistUpload(file: File, sku: string, name: string) {
  const data = await validateUpload(file);
  return saveOutput(
    sku,
    "source",
    `${safeSegment(name)}-${crypto.randomUUID()}.jpg`,
    data,
  );
}
export async function persistProductUpload(file:File,sku:string,name:string){
  const images=await validateProductUpload(file);
  const id=crypto.randomUUID();
  const [url,enhancedUrl]=await Promise.all([
    saveOutput(sku,"source",`${safeSegment(name)}-${id}.jpg`,images.standard),
    saveOutput(sku,"source/product-detail-master",`${safeSegment(name)}-${id}-detail-master.jpg`,images.detailSource),
  ]);
  return {url,enhancedUrl,sourceWidth:images.sourceWidth,sourceHeight:images.sourceHeight,enhancedWidth:images.detailWidth,enhancedHeight:images.detailHeight,enhancement:images.enhancement};
}

export async function assertContentPolicy(
  project: Project,
  choice: { id: string; type: string; name: string; model: string },
  workflow: WorkflowType,
) {
  const review = resolveCurrentContentReview(project.contentReview, {
    productName: project.productName,
    productType: project.productType,
    garmentType: project.garmentProfile?.garmentType,
    primaryCategory: project.garmentProfile?.primaryCategory,
    secondaryCategory: project.garmentProfile?.secondaryCategory,
  });
  const decision = evaluateProviderPolicy(review, choice.type);
  if (review !== project.contentReview)
    await updateProject(project.id, { contentReview: review });
  if (decision.allowed) return review;
  const event: ContentAuditEvent = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    source: "local",
    status: "needs_review",
    category: review.category,
    workflow,
    providerType: choice.type,
    providerId: choice.id,
    model: choice.model,
    errorCode: decision.code,
    message: decision.reason,
  };
  await updateProjectWith(project.id, (current) => ({
    contentReview: review,
    contentAuditLog: [...(current.contentAuditLog || []), event].slice(-200),
    status: "需要内容复核",
  }));
  throw new Error(`本地调用前审核：${decision.reason}。该判断不等于商品违规，也不会向服务商提交或自动更换模型`);
}
async function resolveExistingGarmentSource(
  project: Project,
  requested: string,
) {
  if (project.confirmedGarmentSpec) {
    const source = confirmedGarmentSource(project)!;
    try { await localImage(source); } catch { throw new Error("已确认的服装产品图无法读取，请重新保存并确认；未提交生图"); }
    return source;
  }
  // 用户手动框选的单件服装是最高优先级来源，任何调用方都不能用原多色拼图覆盖它。
  if (project.assets.garmentCropImage) {
    try {
      await localImage(project.assets.garmentCropImage);
      return project.assets.garmentCropImage;
    } catch {
      /* 裁图损坏时继续验证请求图并保留真实错误 */
    }
  }
  // 用户没有框选单件服装时，换装优先使用上传阶段生成的高清忠实副本。
  // 只有请求的仍是当前产品主图时才替换来源，避免覆盖调用方明确传入的其他图片。
  if(
    project.assets.garmentEnhancedImage&&
    (requested===project.assets.garmentImage||requested===project.assets.garmentEnhancedImage)
  ){
    try{
      await localImage(project.assets.garmentEnhancedImage);
      return project.assets.garmentEnhancedImage;
    }catch{/* 高清副本损坏时继续使用原始请求图 */}
  }
  try {
    await localImage(requested);
    return requested;
  } catch (error) {
    const fallback = project.assets.garmentImage;
    if (!fallback || fallback === requested) throw error;
    try {
      await localImage(fallback);
      return fallback;
    } catch {
      throw error;
    }
  }
}
/**
 * 姿势任务的服装证据。已确认换装图只展示服装的一面，姿势转到背面或侧面时，
 * 模型看不到真实的后口袋、袋盖和拼接，就会自行编造。因此把框选的单件服装、
 * 完整产品图（常含背面/侧面视图）和已确认的细节图一起交给模型。
 */
async function resolvePoseGarmentEvidence(
  project: Project,
  providerType: string,
): Promise<PoseGarmentEvidence[]> {
  const usable = async (url?: string) => {
    if (!url) return undefined;
    try {
      await localImage(url);
      return url;
    } catch {
      return undefined;
    }
  };
  if (project.confirmedGarmentSpec) {
    const lock = confirmedGarmentLock(project);
    const evidence: PoseGarmentEvidence[] = [{ image: lock.sourceImage, role: "primary", label: "确认资料产品图" }];
    if (!(await usable(lock.sourceImage))) throw new Error("确认资料产品图不存在，请重新保存素材");
    const details = lock.detailReferences;
    if (details.length > 1 && providerType === "syc-openai-compatible") evidence.push({ image: await ensureGarmentDetailReferenceBoard(project.sku, details), role: "detail", label: `细节参考板：${details.map(item => item.label).join("、")}` });
    else for (const reference of details) evidence.push({ image: reference.image, role: "detail", label: reference.label });
    return evidence;
  }
  const crop = await usable(project.assets.garmentCropImage);
  // 完整产品图用原始像素：高清副本只是放大，不增加真实细节，却会显著加大请求体。
  const full =
    (await usable(project.assets.garmentImage)) ||
    (await usable(project.assets.garmentEnhancedImage));
  const evidence: PoseGarmentEvidence[] = [];
  if (crop)
    evidence.push({ image: crop, role: "primary", label: "已框选的本款单件服装" });
  if (full && full !== crop)
    evidence.push(
      crop
        ? { image: full, role: "product_full", label: "完整产品图，含背面与侧面视图" }
        : { image: full, role: "primary", label: "产品主图" },
    );
  const primary = evidence[0]?.image;
  if (!primary) return evidence;
  const details = collectGarmentDetailReferences(project, primary).filter(
    (reference) => !evidence.some((item) => item.image === reference.image),
  );
  if (details.length > 1 && providerType === "syc-openai-compatible") {
    evidence.push({
      image: await ensureGarmentDetailReferenceBoard(project.sku, details),
      role: "detail",
      label: `细节参考板：${details.map((reference) => reference.label).join("、")}`,
    });
  } else {
    for (const reference of details)
      evidence.push({ image: reference.image, role: "detail", label: reference.label });
  }
  return evidence;
}
/** 已确认的产品背面图（用户上传、框选或确认过的 AI 裁图）。 */
function confirmedBackGarmentImage(project: Project, primaryImage: string) {
  return (project.confirmedGarmentSpec ? confirmedGarmentLock(project).detailReferences : collectGarmentDetailReferences(project, primaryImage)).find(
    (reference) => reference.role === "back",
  )?.image;
}
const MISSING_BACK_IMAGE_ERROR =
  "这张图展示的是服装背面，但商品还没有已确认的“产品背面图”。产品图里的后口袋、袋盖和后腰拼接只出现在背面视图，没有它模型只能自己编造背面。请先到“商品资料 → 图片素材”上传或从产品图框选一张产品背面图并确认，再生成。";
async function existingHashes(
  projectId: string,
  workflow: WorkflowType,
  excludeSlot: number,
) {
  const jobs = await listJobs({ projectId, workflow });
  const urls = jobs
    .filter((j) => j.slot !== excludeSlot)
    .flatMap((j) => j.outputImages);
  const hashes = [];
  for (const u of urls)
    try {
      hashes.push(sha(await localImage(u)));
    } catch {}
  return hashes;
}
async function latestSlotJobs(
  projectId: string,
  workflow: WorkflowType,
  targetColorId?: string,
) {
  const latest = new Map<
    number,
    Awaited<ReturnType<typeof listJobs>>[number]
  >();
  const roundId = workflow === "recolor" ? (await getProject(projectId))?.recolorRound?.id : undefined;
  for (const job of await listJobs({ projectId })) {
    if (resultWorkflow(job) !== workflow) continue;
    if (!jobInRecolorRound(job, roundId) && !(workflow === "recolor" && job.workflow === "inpaint" && !job.recolorRoundId)) continue;
    if (targetColorId !== undefined && job.targetColorId !== targetColorId)
      continue;
    const slot = job.slot || 0;
    if (slot && !latest.has(slot)) latest.set(slot, job);
  }
  return latest;
}
async function runInOrder<T, R>(items: T[], work: (item: T) => Promise<R>) {
  const results: R[] = [];
  for (const item of items) results.push(await work(item));
  return results;
}
async function runWithConcurrency<T, R>(
  items:T[],
  concurrency:number,
  work:(item:T)=>Promise<R>,
){
  const results=new Array<R>(items.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{
    while(next<items.length){
      const index=next++;
      results[index]=await work(items[index]);
    }
  }));
  return results;
}
function uniqueStrings(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}
function slotState(latest: Map<number, { status: string }>, expected: number) {
  const values = Array.from({ length: expected }, (_, index) =>
    latest.get(index + 1),
  );
  const success = values.filter(
    (job) =>
      job && ["success", "needs_review", "confirmed"].includes(job.status),
  ).length;
  return success === 0
    ? "failed"
    : success < expected
      ? "partial_success"
      : "awaiting_confirmation";
}
async function markJobsStale(projectId: string, workflows: WorkflowType[]) {
  for (const j of await listJobs({ projectId }))
    if (
      workflows.includes(j.workflow) &&
      !["failed", "stale"].includes(j.status)
    )
      await patchJob(j.id, { status: "stale", dependencyStatus: "stale" });
}
async function invalidate(p: Project, from: "tryon" | "pose" | "color") {
  const staleColors = (p.targetColors || []).map((color) =>
    color.poseResults?.length ? { ...color, status: "stale" as const } : color,
  );
  if (from === "tryon") {
    await markJobsStale(p.id, ["pose", "recolor"]);
    await updateProject(p.id, {
      status: "需要重新审核",
      dependencyStatus: "needs_review",
      targetColors: staleColors,
      stepStatuses: {
        ...p.stepStatuses,
        "3": "stale",
        "4": "stale",
        "5": "stale",
      },
    });
  } else if (from === "pose") {
    await markJobsStale(p.id, ["recolor"]);
    await updateProject(p.id, {
      status: "需要重新审核",
      dependencyStatus: "needs_review",
      targetColors: staleColors,
      stepStatuses: { ...p.stepStatuses, "4": "stale", "5": "stale" },
    });
  } else
    await updateProject(p.id, {
      targetColors: (p.targetColors || []).map((color) => ({
        ...color,
        status: color.status === "draft" ? "draft" : "stale",
      })),
      dependencyStatus: "needs_review",
      stepStatuses: { ...p.stepStatuses, "4": "stale", "5": "stale" },
      status: "需要重新审核",
    });
}

const degradedButtonProtectionKeys = new Set<string>();

async function runOne(args: {
  projectId: string;
  workflow: WorkflowType;
  mode: GenerationMode;
  modelSlot?: ModelSlot;
  images: string[];
  prompt: string;
  promptVersion: string;
  folder: string;
  filename: string;
  slot: number;
  otherHashes?: string[];
  poseInstruction?: string;
  poseReferenceImage?: string;
  poseSceneSource?: "reference" | "base";
  poseBaseMode?: PoseBaseMode;
  poseReferenceAnalysis?: PoseReferenceAnalysis;
  poseGarmentModelImage?: string;
  poseGarmentEvidence?: PoseGarmentEvidence[];
  sourceModelImage?: string;
  targetColorId?: string;
  colorName?: string;
  mask?: string;
  inpaint?: InpaintMeta;
  batchId?: string;
  recolorRoundId?: string;
  correctionPlan?: CorrectionCommandPlan;
  correctionQualityBaseline?: string;
  enforceSourceQuality?: boolean;
  detailReferenceImages?: GarmentDetailReference[];
  detailReferenceBoardImage?: string;
  garmentDetailLockVersion?: GarmentDetailLock["version"];
  tryonEditTask?: TryOnEditTask;
  confirmedGarmentSpec?: ConfirmedGarmentSpec;
  detailRepairOfJobId?: string;
  detailRepairAttempt?: number;
  recolorTask?: RecolorTask;
  recolorExpectedMainHex?: string;
  /** 局部换色：衣身主体色必须仍然等于第1张底图，而不是参考图。 */
  recolorPartMode?: boolean;
  editInstruction?: string;
  referenceTryon?: boolean;
  prepareMs?: number;
  providerWaitMs?: number;
  submissionGuard?: () =>
    | string
    | undefined
    | Promise<string | undefined>;
}) {
  const project = await getProject(args.projectId);
  if (!project) throw new Error("项目不存在");
  if (args.workflow === "tryon" && args.detailReferenceImages?.length)
    assertGarmentDetailReferencesApplied({
      images: args.images,
      prompt: args.prompt,
      references: args.detailReferenceImages,
      referenceBoardImage: args.detailReferenceBoardImage,
    });
  args.images = args.images.map((url, index) =>
    assertFormalImageSource(url, `AI任务第${index + 1}张源图`),
  );
  const correctionPlan =
      args.correctionPlan || correctionPlanFromText(args.prompt),
    choice = await resolveWorkflowModel(
      args.workflow === "inpaint" ? "recolor" : args.workflow,
      args.mode,
      args.modelSlot || "primary",
    ),
    id = crypto.randomUUID(),
    seed = randomGenerationSeed(),
    startedAt = new Date().toISOString();
  // 尺寸、请求参数和调用记录都使用实际提交的档位。
  args.mode = providerSafeGenerationMode(choice.type, args.mode);
  const contentReview = await assertContentPolicy(project, choice, args.workflow);
  args.correctionPlan = correctionPlan;
  // 咒语修改：把“咒语优先、必须真实改到画面”放在提交给生图服务的提示词最前面，
  // 而不是埋在一大段锁定条款之后。只在提示词里还没有这段声明时才加，重试不会越叠越长。
  if (correctionPlan) {
    const preface = correctionOverridePreface(correctionActionsFromRequest(correctionPlan.original));
    if (!args.prompt.startsWith(preface)) args.prompt = `${preface}\n${args.prompt}`;
  }
  // 普通生成只使用本次源图做画质验收。只有连续咒语修改才继承最早基线，
  // 并且必须在服务商提交前确认该文件仍然存在。
  const sourceJob = correctionPlan
    ? (await listJobs({ projectId: project.id })).find((job) =>
        job.outputImages.includes(args.images[0]),
      )
    : undefined;
  const qualityBaseline = await resolveGenerationQualityBaseline({
    sourceImage: args.images[0],
    requestedBaseline: args.correctionQualityBaseline,
    inheritedBaseline: sourceJob?.correctionQualityBaseline,
    correction: Boolean(correctionPlan),
    exists: storedOutputExists,
  });
  args.correctionQualityBaseline = qualityBaseline.url;
  let qualityBaselineFallback = qualityBaseline.usedFallback;
  assertFormalImageSource(args.correctionQualityBaseline, "永久画质基线");
  if (isOperationCancelled(currentOperationId()))
    throw new Error("任务已被用户取消");
  const approvedSources = new Set<string>(
    [
      ...Object.values(project.assets).flatMap((value) =>
        Array.isArray(value) ? value : typeof value === "string" ? [value] : [],
      ),
      project.confirmedTryonImage || "",
      ...(project.confirmedPoseImages || []),
      ...(project.confirmedRecolorImages || []),
    ].filter(Boolean),
  );
  const buttonSourceImage = args.recolorTask?.buttons.mode === "preserve"
    ? originalRecolorButtonSource(await listJobs({ projectId: project.id, workflow: "recolor" }), args.images[0]) : undefined;
  if (buttonSourceImage) assertFormalImageSource(buttonSourceImage, "最初纽扣底图");
  await addJob({
    id,
    projectId: project.id,
    sku: project.sku,
    workflow: args.workflow,
    provider: choice.name,
    providerId: choice.id,
    providerType: choice.type,
    model: choice.model,
    modelSlot: args.modelSlot || "primary",
    mode: args.mode,
    inputImages: args.images,
    outputImages: [],
    inputImageVersions: args.images.map((source) =>
      imageSourceVersions(source, approvedSources.has(source) ? source : null),
    ),
    promptVersion: args.promptVersion,
    status: "queued",
    requestStatus: "queued",
    phase: "queued",
    dependencyStatus: "current",
    startedAt,
    requestStartedAt: startedAt,
    slot: args.slot,
    poseIndex: args.workflow === "pose" ? args.slot : undefined,
    poseInstruction: args.poseInstruction,
    poseReferenceImage: args.poseReferenceImage,
    poseSceneSource: args.poseSceneSource,
    poseBaseMode: args.poseBaseMode,
    poseReferenceAnalysis: args.poseReferenceAnalysis,
    poseGarmentModelImage: args.poseGarmentModelImage,
    poseGarmentEvidence: args.poseGarmentEvidence,
    sourceModelImage: args.sourceModelImage,
    targetColorId: args.targetColorId,
    colorName: args.colorName,
    batchId: args.batchId,
    recolorRoundId: args.recolorRoundId,
    inpaint: args.inpaint,
    correctionPlan,
    correctionQualityBaseline: args.correctionQualityBaseline,
    detailReferenceImages: args.detailReferenceImages,
    garmentDetailLockVersion: args.garmentDetailLockVersion,
    tryonEditTask: args.tryonEditTask,
    confirmedGarmentSpec: args.confirmedGarmentSpec || args.tryonEditTask?.confirmedGarmentSpec,
    recolorTask: args.recolorTask,
    recolorButtonSourceImage: buttonSourceImage,
    detailRepairOfJobId: args.detailRepairOfJobId,
    detailRepairAttempt: args.detailRepairAttempt,
  });
  // 立刻挂到原始请求上：整组生成和生成后质检结束前、或应用中途重启后，单张重试仍能找到原始请求。
  const operationId = currentOperationId();
  if (operationId) await linkJobToOperation(operationId, id).catch(() => {});
  let failureStage: GenerationFailureStage = "not_submitted";
  const interruptByUser = async () => {
    const cancelledAt = new Date().toISOString();
    await patchJob(id, {
      status: "interrupted",
      requestStatus: "interrupted",
      phase: "interrupted",
      error: "任务已被用户取消",
      errorMessage: "任务已被用户取消",
      finishedAt: cancelledAt,
      requestFinishedAt: cancelledAt,
    });
    return {
      id,
      slot: args.slot,
      error: "任务已被用户取消",
      provider: choice.name,
      providerId: choice.id,
      providerType: choice.type,
      model: choice.model,
      status: "interrupted" as const,
    };
  };
  try {
    const guarded = await args.submissionGuard?.();
    if (guarded) throw new Error(guarded);
    // 排队等服务商名额期间用户可能已暂停：提交前再确认一次，已暂停的任务绝不再调用服务商。
    if (isOperationCancelled(currentOperationId())) return await interruptByUser();
    const tStart = Date.now();
    await patchJob(id, {
      status: "generating",
      requestStatus: "generating",
      phase: "uploading",
    });
    const preprocessStart = Date.now();
    const sourceBuffers = await Promise.all(args.images.map(localImage)),
      prepared = await Promise.all(
        sourceBuffers.map((buffer) =>
          cachedPrepare(buffer, prepareProviderInput),
        ),
      ),
      dataUrls = prepared.map((image) => toDataUrl(image.buffer, image.mime)),
      inputHashes = sourceBuffers.map(sha);
    const buttonSourceBuffer = buttonSourceImage && buttonSourceImage !== args.images[0] ? await localImage(buttonSourceImage) : sourceBuffers[0];
    if (buttonSourceImage && buttonSourceImage !== args.images[0]) {
      const [original, current] = await Promise.all([rotatedDimensions(buttonSourceBuffer), rotatedDimensions(sourceBuffers[0])]);
      if (Math.abs((original.width / original.height) / (current.width / current.height) - 1) > 0.005)
        throw new Error("当前图与最初纽扣底图的构图比例不同，不能准确保护原始纽扣；请使用原姿势底图重新复色");
    }
    let buttonRegions: Awaited<ReturnType<typeof locateRecolorButtons>> | undefined;
    if (args.recolorTask?.buttons.mode === "preserve") {
      const targetImage = buttonSourceImage || args.images[0];
      const sourceHash = sha(buttonSourceBuffer);
      const manualCheck = manualRecolorButtonCheck(project.recolorRound, args.recolorRoundId, targetImage, sourceHash);
      const roundCheck = args.recolorRoundId && project.recolorRound?.id === args.recolorRoundId
        ? project.recolorRound.recognitionChecks?.find(item => item.image === targetImage && item.passed)
        : undefined;
      const degradedKey = `${args.recolorRoundId || "legacy"}:${sourceHash}`;
      if (manualCheck?.regions) {
        buttonRegions = manualCheck.regions;
      } else if (roundCheck) {
        // 本轮预检已检查过该底图：有可靠轮廓则直接复用，已降级为提示词保护则不再每张重复调用视觉大模型。
        buttonRegions = roundCheck.regions;
      } else if (degradedButtonProtectionKeys.has(degradedKey)) {
        buttonRegions = undefined;
      } else {
        try {
          buttonRegions = await locateRecolorButtons(buttonSourceBuffer, {
            roundId: args.recolorRoundId,
            runtime: await resolveRecolorButtonModel(project.recolorRound?.buttonLocationModel),
            onLocated: async regions => { await patchJob(id, { recolorButtonRegions: regions }); },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "纽扣定位未通过像素分离";
          // 细小/浅色纽扣无法像素分离时，不强行贴回原像素，改由提示词保持原图纽扣，并记住本轮结论避免重复耗时。
          if (/无法与周围面料可靠分离|未能可靠定位原图纽扣|纽扣选区|少于全图识别/.test(message)) {
            if (degradedButtonProtectionKeys.size >= 80) degradedButtonProtectionKeys.clear();
            degradedButtonProtectionKeys.add(degradedKey);
            buttonRegions = undefined;
          } else {
            throw error;
          }
        }
      }
    }
    if (buttonRegions) await patchJob(id, { recolorButtonRegions: buttonRegions });
    const maskSize = await rotatedDimensions(prepared[0].buffer);
    let providerMask: Awaited<ReturnType<typeof recolorProviderMask>>;
    try {
      providerMask = await recolorProviderMask(choice, buttonRegions, maskSize.width, maskSize.height, buttonSourceBuffer, args.mask, prepared[0].buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (buttonRegions && /无法与周围面料可靠分离|纽扣选区/.test(message)) {
        buttonRegions = undefined;
        providerMask = await recolorProviderMask(choice, undefined, maskSize.width, maskSize.height, buttonSourceBuffer, args.mask, prepared[0].buffer);
      } else {
        throw error;
      }
    }
    if (isOperationCancelled(currentOperationId())) return await interruptByUser();
    const preprocessMs = Date.now() - preprocessStart;
    await patchJob(id, { phase: "submitting" });
    await patchJob(id, { phase: "waiting_provider" });
    const apiStartedAt = Date.now();
    // 按基准图（第一张输入图）比例 + 档位计算目标尺寸，作为请求参数发给服务商，锁死画面比例。
    const framingSource = args.workflow === "pose" && args.poseReferenceImage
      ? sourceBuffers[args.images.indexOf(args.poseReferenceImage)] ?? await localImage(args.poseReferenceImage)
      : sourceBuffers[0];
    const baseDimensions = await rotatedDimensions(framingSource);
    const targetSize = computeTargetSize(baseDimensions.width, baseDimensions.height, resolveSizeTier(args.mode));
    // 一张目标图只允许一次服务商提交。超时、断连、429 和 5xx 都可能发生在
    // 服务商已经受理之后，自动重提会制造重复图片和无法感知的额外费用。
    failureStage = "submitted";
    const generated = await generateImage(
      {
        workflow: args.workflow,
        provider: choice.type,
        model: choice.model,
        images: dataUrls,
        prompt: args.prompt,
        editInstruction: args.editInstruction,
        referenceTryon: args.referenceTryon,
        mask: providerMask,
        options: {
          mode: args.mode,
          sku: project.sku,
          candidate: args.slot,
          seed,
          size: { width: targetSize.width, height: targetSize.height },
        },
      },
      choice,
    );
    failureStage = "result_received";
    const retryCount = 0;
    const apiDurationMs = Date.now() - apiStartedAt;
    await patchJob(id, {
      phase: "downloading",
      ...(generated.temporaryImageUrl
        ? {
            pendingResultUrl: generated.temporaryImageUrl,
            pendingResultTrustedHost: generated.trustedImageHost,
            pendingResultFolder: args.folder,
            pendingResultFilename: args.filename,
          }
        : {}),
    });
    const downloadStart = Date.now();
    const downloaded = generated.imageBase64
      ? {
          buffer: Buffer.from(generated.imageBase64, "base64"),
          mime: generated.mimeType || "image/jpeg",
        }
      : await downloadImage(
          generated.temporaryImageUrl!,
          undefined,
          generated.trustedImageHost,
        );
    const downloadMs = Date.now() - downloadStart;
    const originalFileSize = downloaded.buffer.length;
    if (inputHashes.includes(sha(downloaded.buffer))) throw new Error("生成结果与输入图片完全相同，已拒绝假成功");
    if (isOperationCancelled(currentOperationId())) return await interruptByUser();
    await patchJob(id, { phase: "validating" });
    const localStart = Date.now();
    // 返回图比例验收：完全一致直接接受；比例一致但分辨率不同等比归一；比例不一致保留图片但标记未通过。
    const outputDimensions = await rotatedDimensions(downloaded.buffer);
    const dimensionCheck = checkOutputDimensions(outputDimensions.width, outputDimensions.height, targetSize, args.workflow === "recolor");
    const recolorMinimum = args.workflow === "recolor" ? { width: Math.floor(targetSize.width * .95), height: Math.floor(targetSize.height * .95) } : undefined;
    let workingBuffer: Buffer = downloaded.buffer;
    if (dimensionCheck.decision === "normalize") {
      workingBuffer = await normalizeToSize(downloaded.buffer, targetSize.width, targetSize.height).catch(() => downloaded.buffer);
    } else if (dimensionCheck.decision === "pad") {
      // 比例有小偏差：只补上不够的那一边，人物和服装不缩放变形、不拉长。
      workingBuffer = await padToRatio(downloaded.buffer, targetSize.width, targetSize.height).catch(() => downloaded.buffer);
    }
    let buttonProtectionIssue: string | undefined;
    // 红线守卫：只有配件被明确标为保留原色（preserve）时，才允许恢复原配件像素；
    // 需要随衣身变色（follow_body）或改为指定目标色（change）的盘扣/纽扣，绝不允许恢复成旧颜色！
    if (args.recolorTask?.buttons.mode === "preserve" && buttonRegions?.buttons.length) {
      try { workingBuffer = await restoreOriginalButtons(buttonSourceBuffer, workingBuffer, buttonRegions); }
      catch (error) {
        // 保留真实生成结果并明确未通过，禁止用整张原图兜底。
        buttonProtectionIssue = error instanceof Error ? error.message : "纽扣区域保护未完成";
        await patchJob(id, { recolorButtonProtectionIssue: buttonProtectionIssue });
      }
    }
    const checks = await validateOutput(
      workingBuffer,
      downloaded.mime,
      inputHashes,
      args.otherHashes,
      args.workflow === "recolor" ? sourceBuffers[0] : undefined,
      recolorMinimum,
    );
    await patchJob(id, { phase: "optimizing" });
    const optimized = await optimizeFinalImage(workingBuffer, {
      preserveQuality: true,
    });
    let correctionQualityCheck;
    if (args.correctionQualityBaseline || args.enforceSourceQuality) {
      let baseline = sourceBuffers[0];
      if (
        correctionPlan &&
        args.correctionQualityBaseline &&
        args.correctionQualityBaseline !== args.images[0]
      ) {
        try {
          baseline = await localImage(args.correctionQualityBaseline);
        } catch {
          // 参考素材可能在服务商生成期间被用户替换。结果已经返回时不能因
          // 可选的历史基线缺失而丢图，改用已在内存中的本次正式源图验收。
          qualityBaselineFallback = true;
          baseline = sourceBuffers[0];
        }
      }
      correctionQualityCheck = await checkCorrectionQuality(
        baseline,
        optimized.buffer,
        recolorMinimum,
        args.workflow === "pose" && args.poseSceneSource === "reference" && !correctionPlan,
      );
    }
    let inpaintBoundaryCheck;
    if (args.workflow === "inpaint" && args.mask) {
      const encoded = args.mask.slice(args.mask.indexOf(",") + 1);
      inpaintBoundaryCheck = await checkInpaintProtectedRegion(
        sourceBuffers[0],
        optimized.buffer,
        Buffer.from(encoded, "base64"),
      );
    }
    let recolorColorCheck;
    // 使用与生成一致的区域配色快照 + 服装分割掩码 + CIEDE2000 (ΔE00) 进行无偏质检；
    // 不再使用整图灰度世界白平衡误判主体色，也不在“主体+局部同时改色”时报错主体未保持底图。
    if (args.workflow === "recolor" && !args.recolorTask?.sampledStripe) {
      if (args.recolorTask?.regionPlanSnapshot || sourceBuffers[0]) {
        recolorColorCheck = await checkRecolorWithRegionPlan({
          basePoseBuffer: sourceBuffers[0],
          outputBuffer: optimized.buffer,
          plan: args.recolorTask?.regionPlanSnapshot,
          expectedMainHex: args.recolorExpectedMainHex,
          buttonRegions,
        });
      } else if (sourceBuffers.length >= 2 || args.recolorExpectedMainHex) {
        recolorColorCheck = await checkRecolorColorMatch(
          sourceBuffers[1] || sourceBuffers[0],
          optimized.buffer,
          args.recolorExpectedMainHex,
          undefined,
          sourceBuffers[0],
        );
      }
    }
    let poseColorCheck;
    if (args.workflow === "pose") {
      poseColorCheck = await checkRecolorColorMatch(
        sourceBuffers[0],
        optimized.buffer,
        undefined,
        7,
      );
      if (!poseColorCheck.passed) {
        poseColorCheck.issues = [
          `姿势结果服装固有色与人物底图发生偏差（底图 ${poseColorCheck.referenceHex || "未找到"}，结果 ${poseColorCheck.outputHex || "未找到"}，色差 ${Math.round(poseColorCheck.distance)}）`,
        ];
      }
    }
    const localMs = Date.now() - localStart;
    await patchJob(id, { phase: "saving" });
    const persistStart = Date.now();
    const url = await saveOutput(
      project.sku,
      args.folder,
      args.filename.replace(
        /\.[^.]+$/,
        optimized.mime === "image/png"
          ? ".png"
          : optimized.mime === "image/webp"
            ? ".webp"
            : ".jpg",
      ),
      optimized.buffer,
    );
    const persistMs = Date.now() - persistStart;
    let correctionCheck;
    try {
      if (args.correctionPlan)
        correctionCheck = await checkCorrectionCommand(
          args.images[0],
          url,
          args.correctionPlan,
        );
    } catch {
      /* QC模型未配置时保留结果并交给人工审核 */
    }
    const commandFailed = Boolean(correctionCheck && !correctionCheck.passed),
      boundaryFailed = Boolean(
        inpaintBoundaryCheck && !inpaintBoundaryCheck.passed,
      ),
      qualityRegressed = Boolean(
        correctionQualityCheck && !correctionQualityCheck.passed,
      ),
      recolorColorFailed = Boolean(
        recolorColorCheck && !recolorColorCheck.passed,
      ),
      poseColorFailed = Boolean(poseColorCheck && !poseColorCheck.passed),
      dimensionFailed = dimensionCheck.decision === "fail",
      commandIssues =
        correctionCheck && !correctionCheck.passed
          ? [...correctionCheck.missed, ...correctionCheck.violations].map(
              (item) => `咒语未命中：${item}`,
            )
          : [],
      review =
        checks.needsReview ||
        Boolean(args.correctionPlan && !correctionCheck) ||
        Boolean(recolorColorCheck?.needsReviewOnly),
      finalStatus =
        Boolean(buttonProtectionIssue) || commandFailed ||
        qualityRegressed ||
        boundaryFailed ||
        recolorColorFailed ||
        poseColorFailed ||
        dimensionFailed
          ? ("needs_redo" as const)
          : review
            ? ("needs_review" as const)
            : ("success" as const),
      finishedAt = new Date().toISOString(),
      durationMs = Date.now() - new Date(startedAt).getTime(),
      totalMs = Date.now() - tStart,
      timing = {
        queuedMs: preprocessStart - tStart,
        ...(args.prepareMs !== undefined ? { prepareMs: args.prepareMs } : {}),
        ...(args.providerWaitMs !== undefined ? { providerWaitMs: args.providerWaitMs } : {}),
        preprocessMs,
        apiMs: apiDurationMs,
        downloadMs,
        localMs,
        persistMs,
        totalMs,
      },
      qualityIssues = [
        ...(buttonProtectionIssue ? [buttonProtectionIssue] : []),
        ...checks.warnings,
        ...commandIssues,
        ...(correctionQualityCheck?.issues || []),
        ...(inpaintBoundaryCheck?.issues || []),
        ...(recolorColorCheck?.issues || []),
        ...(poseColorCheck?.issues || []),
        ...(dimensionCheck.reason ? [dimensionCheck.reason] : []),
        ...(qualityBaselineFallback
          ? ["历史画质基线已被替换或清理，本次已改用当前正式源图完成画质验收"]
          : []),
        ...(args.correctionPlan && !correctionCheck
          ? ["咒语命中检查暂不可用，需要人工审核"]
          : []),
      ];
    const awaitingPoseCheck = args.workflow === "pose" && Boolean(args.poseReferenceImage) && finalStatus !== "needs_redo";
    const awaitingRecolorCheck = args.workflow === "recolor" && finalStatus !== "needs_redo";
    const awaitingAsyncQc = awaitingPoseCheck || awaitingRecolorCheck;
    await patchJob(id, {
      status: awaitingAsyncQc ? "generating" : finalStatus,
      requestStatus: awaitingAsyncQc ? "generating" : finalStatus,
      phase: awaitingAsyncQc ? "qc_queued" : "success",
      outputImages: [url],
      outputImageVersions: [imageSourceVersions(url)],
      pendingResultUrl: undefined,
      pendingResultTrustedHost: undefined,
      pendingResultFolder: undefined,
      pendingResultFilename: undefined,
      error: undefined,
      errorMessage: commandFailed
        ? `咒语强制命令未完全命中：${correctionCheck?.summary || "请查看未命中项"}`
        : boundaryFailed
          ? "局部重绘越过 Mask 修改了受保护区域，已标记 repair_fail；原图与候选均已保留"
          : qualityRegressed
            ? POSE_QUALITY_REGRESSION_MESSAGE
            : recolorColorFailed
              ? "复色结果颜色与参考图颜色偏差过大，已标记重做"
              : poseColorFailed
                ? "姿势结果服装颜色与人物底图存在色差，已标记重做；工作台未自动重新生图"
              : dimensionFailed
                ? `返回图宽高比与基准不一致，已保留图片但标记未通过：${dimensionCheck.reason || ""}`
                : undefined,
      finishedAt,
      requestFinishedAt: finishedAt,
      durationMs,
      timing,
      qualityIssues: qualityIssues.length ? qualityIssues : undefined,
      sharpnessScore:
        correctionQualityCheck?.outputSharpness || checks.sharpnessScore,
      correctionCheck,
      correctionQualityCheck,
      recolorColorCheck,
      poseColorCheck,
      dimensionCheck,
      inpaintBoundaryCheck,
      correctionQualityBaseline: args.correctionQualityBaseline,
      qcStatus:
        Boolean(buttonProtectionIssue) || commandFailed ||
        qualityRegressed ||
        boundaryFailed ||
        recolorColorFailed ||
        poseColorFailed ||
        dimensionFailed
          ? "FAIL"
          : review
            ? "NEEDS_REVIEW"
            : awaitingAsyncQc ? undefined : "PASS",
      errorCode:
        (commandFailed || boundaryFailed) && args.workflow === "inpaint"
          ? "repair_fail"
          : qualityRegressed
            ? "quality_fail"
            : undefined,
    });
    await appendModelRunRecord({
      workflowType: args.workflow,
      providerId: choice.id,
      providerName: choice.name,
      modelId: choice.model,
      startedAt,
      completedAt: finishedAt,
      durationMs,
      success:
        !buttonProtectionIssue && !commandFailed &&
        !qualityRegressed &&
        !boundaryFailed &&
        !recolorColorFailed,
      retryCount,
      qcResult:
        Boolean(buttonProtectionIssue) || commandFailed ||
        qualityRegressed ||
        boundaryFailed ||
        recolorColorFailed
          ? "failed"
          : review || awaitingAsyncQc
            ? "needs_review"
            : "passed",
      promptVersion: args.promptVersion,
      generationMode: args.mode,
      parameters: {
        folder: args.folder,
        slot: args.slot,
        originalFileSize,
        finalFileSize: optimized.finalSize,
        apiDurationMs,
        timing,
      },
    }).catch(() => {});
    return {
      id,
      slot: args.slot,
      url,
      provider: choice.name,
      providerId: choice.id,
      providerType: choice.type,
      model: choice.model,
      hash: sha(optimized.buffer),
      status: finalStatus,
      warnings: qualityIssues,
      originalFileSize,
      finalFileSize: optimized.finalSize,
      timing,
    };
  } catch (e) {
    const providerError = e instanceof Error ? e.message : "未知生成错误",
      error = explainGenerationError(providerError, args.workflow, failureStage),
      moderation = failureStage === "submitted"
        ? providerModerationFromError(providerError, contentReview.category)
        : undefined,
      finishedAt = new Date().toISOString(),
      durationMs = Date.now() - new Date(startedAt).getTime();
    await patchJob(id, {
      status: "failed",
      qcStatus: "FAIL",
      requestStatus: "failed",
      phase: "failed",
      error,
      errorMessage: providerError,
      moderation,
      finishedAt,
      requestFinishedAt: finishedAt,
      durationMs,
    });
    if (moderation) {
      const auditEvent: ContentAuditEvent = {
        id: crypto.randomUUID(), at: moderation.occurredAt,
        source: "provider", status: "rejected", category: moderation.category,
        workflow: args.workflow, providerType: choice.type, providerId: choice.id,
        model: choice.model, errorCode: moderation.errorCode,
        requestId: moderation.requestId, message: providerError,
      };
      await updateProjectWith(project.id, (current) => ({
        contentAuditLog: [
          ...(current.contentAuditLog || []),
          auditEvent,
        ].slice(-200),
        status: "服务商内容审核拒绝",
      }));
    }
    await appendModelRunRecord({
      workflowType: args.workflow,
      providerId: choice.id,
      providerName: choice.name,
      modelId: choice.model,
      startedAt,
      completedAt: finishedAt,
      durationMs,
      success: false,
      retryCount: 0,
      errorMessage: error,
      promptVersion: args.promptVersion,
      generationMode: args.mode,
      billing: billingExposureForStage(failureStage),
      parameters: { folder: args.folder, slot: args.slot },
    }).catch(() => {});
    return {
      id,
      slot: args.slot,
      error,
      provider: choice.name,
      providerId: choice.id,
      providerType: choice.type,
      model: choice.model,
      status: "failed",
    };
  }
}

/**
 * 仅从服务商已返回的临时结果 URL 重新下载并落盘，绝不再次调用任何生图模型。
 */
export async function redownloadPendingJobResult(jobId: string) {
  const job = await getJob(jobId);
  if (!job) throw new Error("生成任务不存在");
  if (!job.pendingResultUrl) throw new Error("该任务没有可重新下载的待取回图片地址");
  if (job.outputImages.length > 0) return { url: job.outputImages[0], status: job.status };
  const project = await getProject(job.projectId);
  if (!project) throw new Error("所属商品项目不存在");

  await patchJob(job.id, { status: "generating", requestStatus: "generating", phase: "downloading", error: undefined });
  try {
    const downloaded = await downloadImage(job.pendingResultUrl, undefined, job.pendingResultTrustedHost);
    const sourceBuffer = job.inputImages[0] ? await localImage(job.inputImages[0]).catch(() => undefined) : undefined;
    const checks = await validateOutput(downloaded.buffer, downloaded.mime, [], undefined, sourceBuffer);
    const optimized = await optimizeFinalImage(downloaded.buffer, { preserveQuality: true });
    const folder = job.pendingResultFolder || job.workflow;
    const baseName = job.pendingResultFilename || `${safeSegment(project.sku)}_${job.workflow}_${job.slot || 1}.jpg`;
    const filename = baseName.replace(
      /\.[^.]+$/,
      optimized.mime === "image/png" ? ".png" : optimized.mime === "image/webp" ? ".webp" : ".jpg",
    );
    const url = await saveOutput(project.sku, folder, filename, optimized.buffer);
    const finishedAt = new Date().toISOString();
    const awaitingPoseCheck = job.workflow === "pose" && Boolean(job.poseReferenceImage);
    const nextStatus = awaitingPoseCheck ? "generating" : checks.needsReview ? "needs_review" : "success";
    await patchJob(job.id, {
      status: nextStatus,
      requestStatus: nextStatus,
      phase: awaitingPoseCheck ? "qc_queued" : "success",
      outputImages: [url],
      outputImageVersions: [imageSourceVersions(url)],
      pendingResultUrl: undefined,
      pendingResultTrustedHost: undefined,
      pendingResultFolder: undefined,
      pendingResultFilename: undefined,
      error: undefined,
      errorMessage: undefined,
      finishedAt,
      requestFinishedAt: finishedAt,
      qualityIssues: checks.warnings.length ? checks.warnings : undefined,
      qcStatus: checks.needsReview ? "NEEDS_REVIEW" : awaitingPoseCheck ? undefined : "PASS",
    });
    if (awaitingPoseCheck) {
      await runUnifiedConsistencyCheck(project.id, job.id, { trigger: "auto" }).catch(() => undefined);
    }
    const updated = await getJob(job.id);
    return { url, status: updated?.status || "needs_review" };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "重新下载失败";
    await patchJob(job.id, {
      status: "failed",
      requestStatus: "failed",
      phase: "failed",
      error: `${detail} ${generationCostDisclosure("result_received")}`,
      errorMessage: detail,
    });
    throw new Error(detail);
  }
}

export async function executeTryon(v: {
  projectId: string;
  productType: ProductType;
  garmentImage: string;
  modelImage: string;
  garmentDescription: string;
  detailRequirements: string;
  extraRequirements?: string;
  face: boolean;
  faces?: boolean[];
  /** 先抹掉模特原服装再换装；抹除图只作生成底图，质检仍对照原始模特图。 */
  eraseOriginalGarment?: boolean;
  /** 用户看过校验未通过的暂存抹除图之后，明确选择“就用这张”：直接作为生成底图，不再重新抹除（不再花钱）。 */
  acceptedErasedImage?: string;
  mode: GenerationMode;
  candidateCount: number;
  slot?: number;
  modelPreference?: ModelSlot;
  correctionRequest?: string;
  confirmedRevision?: number;
  confirmedSourceSignature?: string;
  correctionPlan?: CorrectionCommandPlan;
  correctionQualityBaseline?: string;
}) {
  const p = await getProject(v.projectId);
  if (!p) throw new Error("项目不存在");
  const confirmedSpec = requireConfirmedGarment(p);
  if ((v.confirmedRevision !== undefined && v.confirmedRevision !== confirmedSpec.revision) || (v.confirmedSourceSignature !== undefined && v.confirmedSourceSignature !== confirmedSpec.sourceSignature)) throw new Error("排队期间确认资料发生变化，请核对最新资料再开始；未提交生图");
  // 服务端以唯一确认资料为准，兼容旧页面传来的重复字段，但不采用它们。
  v = { ...v, productType: confirmedSpec.productType };
  const choice = await resolveWorkflowModel("tryon", v.mode, v.modelPreference || "primary");
  // 重试和后台入口也必须先审核，避免在拦截前调用付费模特识别或抹除。
  await assertContentPolicy(p, choice, "tryon");
  const garmentSource = await resolveExistingGarmentSource(p, confirmedGarmentSource(p)!);
  const lock = confirmedGarmentLock(p);
  let modelAnalysis;
  try {
    // 旧版本分析没有“展示哪一面”，必须重新分析，否则背面换装选不到产品背面图。
    modelAnalysis =
      p.tryonModelReferenceAnalysis?.sourceImage === v.modelImage &&
      p.tryonModelReferenceAnalysis.version === "tryon-model-analysis-v2"
        ? p.tryonModelReferenceAnalysis
        : await analyzeModelReference(v.modelImage);
  } catch (error) {
    throw new Error(
      `换装第3步 analyzeModelReference 失败：${error instanceof Error ? error.message : "模特图识别失败"}`,
    );
  }
  // 咒语只调整本次资料快照，不回写商品的正式标准。
  const correctionActions = v.correctionPlan ? correctionActionsFromRequest(v.correctionPlan.original) : [];
  const editTask = buildConfirmedTryOnEditTask(confirmedSpec, correctionActions);
  await updateProject(p.id, {
    ...(shouldPersistCanonicalModelReferenceAnalysis(v) ? { tryonModelReferenceAnalysis: modelAnalysis } : {}),
  });
  // 模特图展示服装背面时，服装证据必须包含产品背面图，否则后口袋等背面设计只能靠模型编造。
  const showsBack = modelAnalysis.garmentSide === "back";
  // 用户框选的主图本身就是背面视图时，它就是背面证据，不需要另外的产品背面图。
  const backImage =
    lock.primaryView === "back" ? garmentSource : (Array.isArray(confirmedSpec.detailKeys) && confirmedSpec.detailKeys.includes("productBackImage")) ? confirmedBackGarmentImage(p, garmentSource) : undefined;
  if (showsBack && !backImage) throw new Error(`换装已停止：${MISSING_BACK_IMAGE_ERROR}`);
  const singleGarmentModel = ["bfl", "fashn"].includes(choice.type);
  // 只能接收一张服装图的试衣模型：背面换装时把产品背面图作为这张服装图。
  const singleGarmentImage = singleGarmentModel && showsBack && backImage ? backImage : garmentSource;
  const detailReferences = singleGarmentModel
    ? lock.detailReferences.filter((reference) => reference.image !== singleGarmentImage && reference.role !== "back" && reference.role !== "side")
    : lock.detailReferences;
  if (detailReferences.length && singleGarmentModel)
    throw new Error(
      `当前换装模型 ${choice.name} 不支持细节参考多图输入；请改用支持多图编辑的模型，不能静默忽略纽扣、口袋、面料等特写`,
    );
  const detailReferenceBoardImage =
    choice.type === "syc-openai-compatible" && detailReferences.length > 1
      ? await ensureGarmentDetailReferenceBoard(p.sku, detailReferences)
      : undefined;
  const beforeGeneration = await getProject(p.id);
  if (!beforeGeneration || beforeGeneration.confirmedGarmentSpec?.revision !== confirmedSpec.revision ||
      beforeGeneration.confirmedGarmentSpec?.sourceSignature !== confirmedSpec.sourceSignature ||
      confirmedGarmentSource(beforeGeneration) !== confirmedGarmentSource(p) ||
      (!v.correctionRequest && (beforeGeneration.assets.modelReferenceImage || beforeGeneration.assets.modelImage) !==
        (p.assets.modelReferenceImage || p.assets.modelImage))) {
    throw new Error("换装准备期间产品图或服装资料已变化；未提交生图");
  }
  await invalidate(p, "tryon");
  const garmentDescription = "";
  const correctionText = v.correctionPlan ? correctionCommandText(v.correctionPlan) : "";
  const protectedDetails = [v.eraseOriginalGarment ? GARMENT_ERASED_BASE_RULE : "", correctionText].filter(Boolean).join("\n");
  await updateProject(p.id, {
    productType: v.productType,
    status: "生成中",
    confirmedTryonImage: undefined,
    assets: v.correctionRequest
      ? p.assets
      : {
          ...p.assets,
          modelReferenceImage: v.modelImage,
          modelImage: v.modelImage,
        },
    settings: {
      ...p.settings,
      tryon: {
        mode: v.mode,
        candidateCount: v.candidateCount,
        productType: v.productType,
        garmentDescription: p.settings.tryon?.garmentDescription || "",
        detailRequirements: p.settings.tryon?.detailRequirements || "",
        extraRequirements: p.settings.tryon?.extraRequirements || "",
        protectedItems: p.settings.tryon?.protectedItems || [],
        face: v.face,
        faces: v.faces,
        eraseOriginalGarment: v.eraseOriginalGarment,
      },
    },
    stepStatuses: { ...p.stepStatuses, "2": "generating" },
  });
  const slots = v.slot
      ? [v.slot]
      : Array.from({ length: v.candidateCount }, (_, i) => i + 1),
    hashes: string[] = v.slot
      ? await existingHashes(p.id, "tryon", v.slot)
      : [];
  const slotKey = `${choice.id}:${choice.model}`,
    maxConcurrency = generationProviderConcurrency(choice.type, v.mode);
  // 先抹掉模特原服装：只替换生成用的底图。人物、姿势等质检仍然对照 v.modelImage（原图）。
  // 抹除失败或不达标会直接抛错停止，不会退回原图继续生成。
  let generationBaseImage = v.modelImage;
  if (v.eraseOriginalGarment && v.acceptedErasedImage) {
    // 只接受本商品 tryon-erased 目录下、文件名合法且确实存在的暂存抹除图。
    if (!isStagedEraseUrl(v.acceptedErasedImage, p.sku))
      throw new Error("指定的抹除图不是本商品的暂存抹除图，已停止换装");
    if (!(await storedOutputExists(v.acceptedErasedImage)))
      throw new Error("指定的抹除图文件已不存在，请重新抹除");
    generationBaseImage = v.acceptedErasedImage;
  } else if (v.eraseOriginalGarment) {
    await assertContentPolicy(p, choice, "tryon");
    // 宽松款用不贴身的底衣，合体款用贴身底衣；锁定里没有可信的松紧判断就沿用合体底衣。
    const eraseFit = decideEraseFit(lock.fields);
    const erased = await eraseModelGarment({
      sku: p.sku,
      modelImage: v.modelImage,
      productType: v.productType,
      fit: eraseFit.fit,
      mode: v.mode,
      choice: choice as never,
    });
    generationBaseImage = erased.url;
  }
  const generateFirstPass = (activeGarmentSource: string) => Promise.all(
    slots.map(async (slot) => {
      const { release, waitMs: providerWaitMs } = await acquireProviderSlotWithMetrics(
        slotKey,
        maxConcurrency,
        {
          priority: "high",
          accountKey: `account:${choice.id}`,
          accountMax: maxConcurrency,
        },
      );
      const faceRule = faceVisibilityPrompt(v.faces?.[slot - 1] ?? v.face);
      try {
        return await runTryOnEdit({
          task: editTask,
          garmentDescription,
          execute: (structuredPrompt) =>
            runOne({
              projectId: p.id,
              workflow: "tryon",
              mode: v.mode,
              modelSlot: v.modelPreference,
              providerWaitMs,
              images: [
                generationBaseImage,
                activeGarmentSource,
                ...(detailReferenceBoardImage
                  ? [detailReferenceBoardImage]
                  : detailReferences.map((reference) => reference.image)),
              ],
              prompt: [structuredPrompt, faceRule, protectedDetails]
                .concat(detailReferences.length ? `第3张起为同款特写${detailReferenceBoardImage ? "拼板" : ""}，仅补充对应局部：${detailReferences.map((reference) => reference.label).join("、")}。局部可见数量不是整件总数。` : "")
                .filter(Boolean)
                .join("\n"),
              promptVersion: `${TRYON_PROMPT_VERSION}-structured-edit`,
              folder: "tryon",
              filename: `${safeSegment(p.sku)}_tryon_${String(slot).padStart(2, "0")}.jpg`,
              slot,
              otherHashes: hashes,
              detailReferenceImages: detailReferences,
              detailReferenceBoardImage,
              garmentDetailLockVersion: lock.version,
              tryonEditTask: editTask,
              sourceModelImage: v.modelImage,
              correctionPlan: v.correctionPlan,
              correctionQualityBaseline: v.correctionQualityBaseline,
            }),
        });
      } finally {
        release();
      }
    }),
  );
  const firstPass = await generateFirstPass(singleGarmentImage);
  if (isOperationCancelled(currentOperationId())) return firstPass;
  const results = [];
  for (const candidate of firstPass) {
    // 质检只负责判定和说明，不得在用户看不见的情况下再次调用生图服务。
    // 需要重做时保留本次候选，由用户查看原因后明确点击单张重新生成。
    await checkTryonCandidate(p.id, candidate);
    results.push(candidate);
  }
  const expected = v.slot
      ? p.settings.tryon?.candidateCount || v.candidateCount
      : v.candidateCount,
    latestJobs = await latestSlotJobs(p.id, "tryon"),
    valid = Array.from(latestJobs.values()).filter((job) =>
      ["success", "needs_review", "confirmed"].includes(job.status),
    ).length,
    needsRedo = Array.from(latestJobs.values()).some(
      (job) => job.status === "needs_redo",
    ),
    status = valid
      ? slotState(latestJobs, expected)
      : needsRedo
        ? "needs_redo"
        : "failed",
    latest = await getProject(p.id);
  if (!latest) throw new Error("项目不存在");
  await updateProject(p.id, tryonCompletionPatch(latest, status));
  return results;
}

async function checkTryonCandidate(
  projectId: string,
  candidate: { id?: string; url?: string; status?: string; slot?: number },
) {
  if (!candidate.id || !candidate.url || candidate.status === "failed")
    return { report: undefined };
  const project = await getProject(projectId),
    job = await getJob(candidate.id);
  if (!project || !job) return { report: undefined };
  const generatedStatus = job.status;
  try {
    // 图片已经保存，可以立即展示；此时明确告诉页面正在做视觉质检，避免
    // 用户误以为上游模型仍然没有出图。
    await patchJob(job.id, {
      status: "generating",
      requestStatus: "generating",
      phase: "validating",
    });
    const { report, subject, garment } = await runTryOnConsistencyCheck(
      project,
      job,
    );
    const issues = uniqueStrings([
      ...(job.qualityIssues || []),
      ...report.issues.map((issue) => `换装一致性：${issue}`),
      ...(report.status === "needs_redo" && !report.localRepairEligible
        ? ["错误涉及人物、构图、整体结构或缺少可靠坐标，禁止用局部修复掩盖问题"]
        : []),
    ]);
    await patchJob(job.id, {
      subjectFidelity: subject,
      consistencyCheck: garment,
      tryonConsistency: report,
      ...(subject.status === "failed"
        ? {
            ...tryonSubjectFidelityFailurePatch(),
            phase: "success" as const,
            qcStatus: "FAIL" as const,
          }
        : report.status === "needs_redo"
          ? {
              status: "needs_redo",
              requestStatus: "needs_redo",
              phase: "success",
              errorMessage: `换装一致性未通过：${report.summary}`,
              qualityIssues: issues,
              qcStatus: "FAIL",
            }
          : report.status === "needs_review"
            ? {
                status: "needs_review",
                requestStatus: "needs_review",
                phase: "success",
                qualityIssues: issues,
                qcStatus: "NEEDS_REVIEW",
              }
            : {
                status: generatedStatus,
                requestStatus: generatedStatus,
                phase: "success",
                qualityIssues: issues.length ? issues : undefined,
                qcStatus: job.qcStatus || "PASS",
              }),
    });
    return { report };
  } catch (error) {
    const strictValidation = requiresStrictGarmentVisualValidation(
      project.garmentDetailLock,
    );
    const validationError = `换装一致性自动校验不可用：${error instanceof Error ? error.message : "未知错误"}`;
    await patchJob(job.id, {
      status: strictValidation ? "needs_redo" : "needs_review",
      requestStatus: strictValidation ? "needs_redo" : "needs_review",
      phase: "success",
      qualityIssues: [
        ...(job.qualityIssues || []),
        validationError,
        ...(strictValidation
          ? ["当前服装含波点、条纹、拼接或装饰细节；自动质检未完成前禁止把候选标记为合格，请恢复质检后重新检测或重新生成"]
          : []),
      ],
      errorMessage: strictValidation
        ? "严格服装一致性质检未完成，图案与结构准确性无法证明，已阻止放行"
        : undefined,
      qcStatus: strictValidation ? "FAIL" : "NEEDS_REVIEW",
    });
    return { report: undefined };
  }
}

async function autoCheckRecolorConsistency(
  projectId: string,
  results: Array<{ id?: string; url?: string; status?: string }>,
) {
  const candidates = results.filter(
    (result) => result.id && result.url && result.status !== "failed",
  );
  if (!candidates.length) return;
  await runWithConcurrency(candidates, 2, async (candidate) => {
    try {
      await runUnifiedConsistencyCheck(projectId, candidate.id!, { trigger: "auto" });
    } catch {
      // runUnifiedConsistencyCheck(trigger:"auto") 已将失败安全回写为 needs_review，不阻断同组其他张
    }
  });
}

async function autoCheckRecolorGroupColor(
  projectId: string,
  targetColorId: string,
) {
  const jobs = Array.from(
    (await latestSlotJobs(projectId, "recolor", targetColorId)).values(),
  ).filter(
    (job) =>
      job.outputImages.length > 0 &&
      !["failed", "stale", "interrupted"].includes(job.status),
  );
  const groupCheck = resolveRecolorGroupColorConsistency(
    jobs.map((job) => ({
      slot: job.slot || 0,
      // 单张目标色检查已失败的候选不能成为整组颜色基准。
      outputHex: job.recolorColorCheck?.passed
        ? job.recolorColorCheck.outputHex
        : undefined,
    })),
  );
  if (groupCheck.passed) return;
  await Promise.all(
    jobs
      .filter((job) => groupCheck.outlierSlots.includes(job.slot || 0))
      .map(async (job) => {
        const warning = groupCheck.issues[0];
        await patchJob(job.id, {
          // 同一色款跨姿势出现明显漂色（如一张军绿、一张变黑），直接标记需重做，
          // 杜绝异色成片显示为绿色“生成成功”。
          status: "needs_redo",
          requestStatus: "needs_redo",
          qcStatus: "FAIL",
          qualityIssues: uniqueStrings([
            ...(job.qualityIssues || []),
            `跨姿势颜色校验：${warning}`,
          ]),
        });
      }),
  );
}

async function autoCheckPoseConsistency(
  projectId: string,
  results: Array<{ id?: string; url?: string; status?: string }>,
) {
  const project = await getProject(projectId);
  if (!project) return;
  await runInOrder(
    results.filter((item) => item.id && item.url && item.status !== "failed"),
    async (candidate) => {
      const job = await getJob(candidate.id!);
      if (!job) return;
      try {
        const check = await checkGarmentConsistency(project, job);
        await patchJob(job.id, poseConsistencyJobPatch(job, check));
      } catch (error) {
        await patchJob(job.id, {
          status: job.qcStatus === "FAIL" ? "needs_redo" : "needs_review",
          requestStatus: job.qcStatus === "FAIL" ? "needs_redo" : "needs_review",
          phase: "success",
          qcStatus: job.qcStatus === "FAIL" ? "FAIL" : "NEEDS_REVIEW",
          qualityIssues: [
            ...(job.qualityIssues || []),
            `三姿势一致性自动校验不可用：${error instanceof Error ? error.message : "未知错误"}`,
          ],
        });
      }
    },
  );
}

async function autoCheckPoseGroupColor(projectId: string) {
  const jobs = Array.from(
    (await latestSlotJobs(projectId, "pose")).values(),
  ).filter(
    (job) =>
      job.outputImages.length > 0 &&
      !["failed", "stale", "interrupted"].includes(job.status),
  );
  const groupCheck = resolveRecolorGroupColorConsistency(
    jobs.map((job) => ({
      slot: job.slot || 0,
      outputHex: job.poseColorCheck?.passed
        ? job.poseColorCheck.outputHex
        : undefined,
    })),
  );
  if (groupCheck.passed) return;
  await Promise.all(
    jobs
      .filter((job) => groupCheck.outlierSlots.includes(job.slot || 0))
      .map(async (job) => {
        await patchJob(job.id, {
          status: "needs_redo",
          requestStatus: "needs_redo",
          qcStatus: "FAIL",
          qualityIssues: uniqueStrings([
            ...(job.qualityIssues || []),
            `三姿势颜色校验：${groupCheck.issues[0]}`,
          ]),
          errorMessage:
            "三张姿势图中的服装固有色不一致，该候选已标记重做",
        });
      }),
  );
}

async function rejectDuplicatePoseOutputs(results: Array<{ id?: string; hash?: string }>) {
  const groups = new Map<string, Job[]>();
  const hashes = results.flatMap(result => result.hash ? [result.hash] : []);
  for (const result of results) {
    if (!result.id || !result.hash || hashes.indexOf(result.hash) === hashes.lastIndexOf(result.hash)) continue;
    const job = await getJob(result.id);
    if (job?.slot && !["stale", "interrupted"].includes(job.status))
      groups.set(result.hash, [...(groups.get(result.hash) || []), job]);
  }
  for (const duplicates of groups.values()) {
    const keeper = duplicates.find(job => job.qcStatus === "PASS") || duplicates[0];
    for (const job of duplicates) {
      if (job === keeper) continue;
      const issue = `姿势与第 ${keeper.slot} 张返回了相同的成片，请按当前参考动作重做`;
      await patchJob(job.id, {
        poseDuplicateOfSlot: keeper.slot, status: "needs_redo", requestStatus: "needs_redo", qcStatus: "FAIL",
        errorMessage: issue, qualityIssues: [...new Set([...(job.qualityIssues || []), issue])],
      });
    }
  }
}

/**
 * 三种姿势生成前保证细节锁是最新的。框选、保存细节图和上传都会清空细节锁，
 * 姿势流程自己不识别，结果涂层、亮面等表面工艺进不了提示词。
 * 锁已存在且来源未变时 analyzeGarmentDesign 直接返回缓存，不会重复调用识别模型。
 * 识别失败不阻止生成（沿用现有锁，没有则无锁），但不会伪造识别结果。
 */
async function ensurePoseGarmentLock(project: Project, primaryImage: string | undefined) {
  if (project.confirmedGarmentSpec) return confirmedGarmentLock(project);
  if (!primaryImage) return project.garmentDetailLock;
  try {
    const lock = await analyzeGarmentDesign(project, primaryImage);
    if (lock !== project.garmentDetailLock)
      await updateProject(project.id, { garmentDetailLock: lock });
    return lock;
  } catch {
    return project.garmentDetailLock;
  }
}
export async function executePose(v: {
  projectId: string;
  sourceImage: string;
  poseReferenceImages: string[];
  referenceMode: "library" | "upload";
  mode: GenerationMode;
  shotType: string;
  face: boolean;
  faces?: boolean[];
  background: boolean;
  sceneSource?: "reference" | "base";
  poseBaseMode?: PoseBaseMode;
  detailRequirements: string;
  poseInstructions?: string[];
  focus?: "upper" | "lower";
  slot?: number;
  modelPreference?: ModelSlot;
  correctionPlan?: CorrectionCommandPlan;
  correctionQualityBaseline?: string;
}) {
  const p = await getProject(v.projectId);
  if (!p) throw new Error("项目不存在");
  const sceneSource = v.sceneSource ?? p.settings.pose?.sceneSource ?? "reference";
  // 复色阶段以已确认的三姿势底图为唯一服装结构依据；若第 1 步商品资料/特写后续被改动导致旧 spec 签名过期，
  // 不应静默拦死整个独立复色批次，直接忽略过期的 spec 提示即可。
  const confirmedSpec = p.confirmedGarmentSpec && confirmedGarmentCurrent(p) ? requireConfirmedGarment(p) : undefined;
  const choice = await resolveWorkflowModel(
    "pose",
    v.mode,
    v.modelPreference || "primary",
  );
  // 显式区分两种底图模式，绝不为了姿势一致而静默替换人物：
  // 1) reference_tryon：保留参考图人物及场景时，以每张姿势参考图为第 1 张待编辑底图直接换装；
  // 2) keep_model_identity：保留已确认换装模特身份时，继续以换装图为第 1 张底图。
  const fashnReferenceTryon = choice.type === "fashn";
  const poseBaseMode: PoseBaseMode = fashnReferenceTryon
    ? "reference_tryon"
    : (v.poseBaseMode ?? p.settings.pose?.poseBaseMode ?? (sceneSource === "reference" ? "reference_tryon" : "keep_model_identity"));
  const directReferenceTryon = poseBaseMode === "reference_tryon";
  // FASHN 通过 Edit 接口（底图 + 姿势参考图）支持三姿势；BFL 只有换装能力。
  if (choice.type === "bfl")
    throw new Error(
      `当前模型 ${choice.name} 不支持“商品图＋姿势参考图”的多图编辑，请在模型设置中选择支持多图参考的模型`,
    );
  if (
    v.poseReferenceImages.length !== 3 ||
    v.poseReferenceImages.some((image) => !image)
  )
    throw new Error("请先准备姿势01、姿势02、姿势03三张参考图");
  const libraryReferences = p.poseTemplateSnapshot?.poses.map(item => item.referenceImagePath);
  const currentReferences = v.referenceMode === "library"
    ? (libraryReferences?.length ? libraryReferences : p.assets.poseReferenceImages)
    : p.assets.poseReferenceImages;
  if ((p.settings.pose?.referenceMode && p.settings.pose.referenceMode !== v.referenceMode) ||
      (currentReferences && currentReferences.some((image, index) => image !== v.poseReferenceImages[index])))
    throw new Error("姿势参考图已更换，请按当前参考图重新提交");
  const referenceHashes = await Promise.all(v.poseReferenceImages.map(async image => sha(await localImage(image))));
  assertDistinctPoseReferences(referenceHashes, v.slot);
  // 上传、姿势库、后台重试走同一入口，旧识别不能绕过新规则；
  // 同一张图片重新落盘为新文件名时，按内容 SHA-256 直接复用已有 v6 识别结果，避免重复调用视觉模型。
  const previousAnalyses = await Promise.all(
    (p.settings.pose?.referenceAnalyses || []).map(async (item) => {
      if (item.referenceImageHash) return item;
      try {
        return { ...item, referenceImageHash: sha(await localImage(item.referenceImage)) };
      } catch {
        return item;
      }
    }),
  );
  const matchedAnalyses: Array<PoseReferenceAnalysis | undefined> = v.poseReferenceImages.map((image, index) => {
    const hash = referenceHashes[index];
    const found = previousAnalyses.find(
      (item) =>
        item.analysisVersion === POSE_ANALYSIS_VERSION &&
        (item.referenceImage === image || (item.referenceImageHash && item.referenceImageHash === hash)),
    );
    return found ? { ...found, referenceImage: image, referenceImageHash: hash } : undefined;
  });
  const savedAnalyses: PoseReferenceAnalysis[] = matchedAnalyses.every(
    (item): item is PoseReferenceAnalysis => Boolean(item),
  )
    ? matchedAnalyses
    : await analyzePoseReferences(v.poseReferenceImages, {
        previous: previousAnalyses,
        onProgress: async (analyses) => {
          await updateProjectWith(p.id, (current) => ({
            settings: { ...current.settings, pose: {
              mode: v.mode, shotType: v.shotType, face: v.face, background: v.background,
              detailRequirements: v.detailRequirements,
              poseInstructions: v.poseInstructions || [],
              sourceMode: current.assets.standalonePoseInputImage === v.sourceImage ? "standalone" : "confirmed",
              ...current.settings.pose, referenceAnalyses: analyses,
            } },
          }));
        },
      });
  await invalidate(p, "pose");
  const optimized = confirmedSpec ? { details: "" } : await optimizePrompt({ details: v.detailRequirements }),
    detailRequirements = optimized.details || v.detailRequirements;
  const editableDetails = normalizeTryonDetailRequirements(
    v.detailRequirements,
    2000,
  );
  const correctionText = v.correctionPlan
    ? correctionCommandText(v.correctionPlan)
    : "";
  const garmentEvidence = await resolvePoseGarmentEvidence(p, choice.type);
  const garmentLock = await ensurePoseGarmentLock(
    p,
    garmentEvidence.find((item) => item.role === "primary")?.image,
  );
  const poseCorrectionActions = v.correctionPlan ? correctionActionsFromRequest(v.correctionPlan.original) : [],
    poseLock = garmentLock ? lockForCorrection(garmentLock, poseCorrectionActions) : undefined;
  const instructions =
      poseTaskInstructions(v.poseReferenceImages, savedAnalyses, v.poseInstructions),
    baseProtectedDetails = normalizeTryonDetailRequirements(
      confirmedSpec ? confirmedGarmentFacts(buildConfirmedTryOnEditTask(confirmedSpec, poseCorrectionActions).confirmedGarmentSpec!).join("\n") : [
        buildProductProtectionPrompt(p.productType, p.profile, p.garmentProfile, poseLock, poseCorrectionActions),
        poseLock ? buildGarmentDetailProtectedDetails(poseLock) : "",
        detailRequirements,
      ]
        .filter(Boolean)
        .join("\n"),
      2400,
    ),
    protectedDetails = [baseProtectedDetails, correctionText]
      .filter(Boolean)
      .join("\n"),
    slots = v.slot ? [v.slot] : [1, 2, 3],
    hashes: string[] = v.slot ? await existingHashes(p.id, "pose", v.slot) : [];
  await updateProject(p.id, {
    status: "生成中",
    settings: {
      ...p.settings,
      pose: {
        ...p.settings.pose,
        referenceAnalyses: savedAnalyses,
        mode: v.mode,
        productType: p.productType,
        shotType: v.shotType,
        face: v.face,
        faces: v.faces,
        background: v.background,
        sceneSource,
        poseBaseMode,
        detailRequirements: editableDetails,
        poseInstructions: instructions,
        sourceMode:
          p.assets.standalonePoseInputImage === v.sourceImage
            ? "standalone"
            : "confirmed",
        referenceMode: v.referenceMode,
        focus: v.focus,
      },
    },
    poseReviewStates: v.slot
      ? { ...p.poseReviewStates, [String(v.slot)]: "pending" }
      : { "1": "pending", "2": "pending", "3": "pending" },
    stepStatuses: { ...p.stepStatuses, "3": "generating" },
  });
  const slotKey = `${choice.id}:${choice.model}`;
  // 火山方舟（Seedream）多图 2K 三姿势单张耗时约 80–100 秒；实测并发 2 张会导致
  // 上游排队并跨过 ~98–115 秒空闲连接断连阈值触发 socket hang up (ECONNRESET)，
  // 而单张串行生成均可稳定完成，因此对火山方舟三姿势固定串行排队（复色 1K 仍并行）。
  const maxConcurrency =
    choice.type === "volcengine"
      ? 1
      : generationProviderConcurrency(choice.type, v.mode);
  const volcenginePoseSerialKey = choice.type === "volcengine" ? `${slotKey}:pose-serial` : undefined;
  let batchContentSafetyBlocked = false;
  // 已确认换装图只展示服装的一面。只发底图和姿势图时，转到背面/侧面的姿势
  // 会让模型自行编造口袋和拼接，所以必须同时发送服装证据图。
  // 细节锁里的面料字段带涂层/箔面/亮片等特殊表面工艺时，每张姿势都要单独强调，不依赖会被截断的长文字。
  const poseSpecialFinish = hasSpecialSurfaceFinish(
    (poseLock ? garmentDetailFieldFacts(poseLock) : []).join("；"),
  );
  // FASHN：单图试衣接口只接收 1 张底图 + 1 张服装图；
  // 多图模型在 directReferenceTryon 模式下同样以姿势参考图为第 1 张待编辑底图，同时传入已确认换装图与完整服装证据图。
  const tryonGarment = garmentEvidence.find((item) => item.role === "primary")?.image;
  const poseBackImage = tryonGarment
    ? garmentLock?.primaryView === "back" && garmentLock.sourceImage === tryonGarment
      ? tryonGarment
      : confirmedBackGarmentImage(p, tryonGarment)
    : undefined;
  // 每张姿势参考图展示的是服装哪一面（来自姿势识别）；背面那张要用产品背面图。
  const referenceSide = (reference: string) =>
    resolvePoseReferenceSide(
      savedAnalyses.find((analysis) => analysis.referenceImage === reference)?.garmentSide,
      instructions[Math.max(0, v.poseReferenceImages.indexOf(reference))],
    );
  const referenceShowsBack = (reference: string) =>
    referenceSide(reference) === "back";
  if (fashnReferenceTryon) {
    if (!tryonGarment)
      throw new Error("FASHN 三姿势需要服装产品图，请先在商品资料里上传或框选服装");
    if (
      garmentEvidence.some(
        (item) => item.role === "detail" && item.image !== poseBackImage,
      )
    )
      throw new Error(
        `当前三姿势模型 ${choice.name} 只能接收一张服装图，无法使用已确认的细节图；请改用支持多图参考的模型，不能静默忽略纽扣、口袋等特写`,
      );
    const backSlots = slots.filter((slot) => referenceShowsBack(v.poseReferenceImages[slot - 1]));
    if (backSlots.length && !poseBackImage)
      throw new Error(`姿势${backSlots.join("、")}已停止：${MISSING_BACK_IMAGE_ERROR}`);
  }
  const batchId = crypto.randomUUID();
  const slotQcPromises: Array<Promise<unknown>> = [];
  const results = await Promise.all(
    slots.map(async (slot) => {
      const instruction = instructions[slot - 1],
        reference = v.poseReferenceImages[slot - 1];
      const { release, waitMs: providerWaitMs } = await acquireProviderSlotWithMetrics(
        slotKey,
        maxConcurrency,
        {
          priority: "normal",
          accountKey: `account:${choice.id}`,
          accountMax: generationProviderConcurrency(choice.type, v.mode),
        },
      );
      const releaseSerial = volcenginePoseSerialKey
        ? await acquireProviderSlot(volcenginePoseSerialKey, 1)
        : undefined;
      try {
        const prepareStart = Date.now();
        const slotAnalysis = savedAnalyses.find((item) => item.referenceImage === reference);
        const savedSlotSkeleton = p.settings.pose?.referenceSkeletons?.[slot - 1];
        const skeletonGuidance = directReferenceTryon
          ? null
          : await preparePoseSkeletonGuidance(v.sourceImage, reference, savedSlotSkeleton).catch(() => null);
        const prepareMs = Date.now() - prepareStart;
        const slotProductType = confirmedSpec?.productType || p.productType;
        const slotFace = v.faces?.[slot - 1] ?? v.face;
        const slotSide = referenceSide(reference);
        const slotManualSupplement = manualPoseSupplement(v.poseInstructions?.[slot - 1]);
        const slotImages = fashnReferenceTryon
          ? [reference, (referenceShowsBack(reference) && poseBackImage) || tryonGarment!]
          : directReferenceTryon
            ? poseReferenceTryonImages(reference, v.sourceImage, garmentEvidence)
            : poseInputImages(v.sourceImage, reference, garmentEvidence);
        const basePrompt = directReferenceTryon
          ? poseReferenceTryonPrompt({
              pose: instruction,
              productType: slotProductType,
              shot: v.shotType,
              face: slotFace,
              details: protectedDetails,
              hasGarmentModel: !fashnReferenceTryon && Boolean(v.sourceImage && v.sourceImage !== reference),
              evidence: fashnReferenceTryon
                ? [{ image: (referenceShowsBack(reference) && poseBackImage) || tryonGarment!, role: "primary", label: "本次换装服装" }]
                : garmentEvidence,
              focus: v.focus,
              referenceSide: slotSide,
              specialFinish: poseSpecialFinish,
              manualPose: slotManualSupplement,
              referenceAnalysis: slotAnalysis,
            })
          : [
              posePrompt(
                instruction,
                slotProductType,
                v.shotType,
                slotFace,
                v.background,
                protectedDetails,
                garmentEvidence,
                v.focus,
                slotSide,
                poseSpecialFinish,
                slotManualSupplement,
                sceneSource,
                slotAnalysis,
              ),
              skeletonGuidance?.constraintsText || "",
            ]
              .filter(Boolean)
              .join("\n");
        const result = await runOne({
          projectId: p.id,
          workflow: "pose",
          mode: v.mode,
          modelSlot: v.modelPreference,
          prepareMs,
          providerWaitMs,
          // 参考图直接换装时第 1 张是姿势参考图（人物、姿势、机位、透视与构图唯一底图），后续为目标服装证据。
          images: slotImages,
          prompt: basePrompt,
          promptVersion: fashnReferenceTryon
            ? `${POSE_PROMPT_VERSION}-fashn-reference-tryon`
            : directReferenceTryon
              ? `${POSE_PROMPT_VERSION}-reference-tryon`
              : POSE_PROMPT_VERSION,
          referenceTryon: fashnReferenceTryon,
          folder: "pose",
          filename: `${safeSegment(p.sku)}_original_pose${String(slot).padStart(2, "0")}.jpg`,
          slot,
          otherHashes: hashes,
          poseInstruction: instruction,
          editInstruction: fashnReferenceTryon
            ? fashnReferenceTryonInstruction(slotProductType)
            : fashnPoseInstruction({
                face: slotFace,
                background: v.background,
                sceneSource: directReferenceTryon ? "reference" : sceneSource,
              }),
          poseReferenceImage: reference,
          poseSceneSource: directReferenceTryon ? "reference" : sceneSource,
          poseBaseMode,
          poseGarmentModelImage: v.sourceImage,
          confirmedGarmentSpec: confirmedSpec ? buildConfirmedTryOnEditTask(confirmedSpec, poseCorrectionActions).confirmedGarmentSpec : undefined,
          poseReferenceAnalysis: slotAnalysis,
          poseGarmentEvidence: fashnReferenceTryon
            ? [{ image: (referenceShowsBack(reference) && poseBackImage) || tryonGarment!, role: "primary", label: "本次换装服装" }]
            : garmentEvidence,
          // 参考图直接换装时人物来自姿势参考图，质检按参考图核对人物、姿态、机位与构图；服装仍按 poseGarmentModelImage 核对。
          sourceModelImage: directReferenceTryon ? reference : v.sourceImage,
          batchId,
          correctionPlan: v.correctionPlan,
          correctionQualityBaseline: v.correctionQualityBaseline,
          enforceSourceQuality: true,
          submissionGuard: () =>
            batchContentSafetyBlocked
              ? "同批前一张图片已被服务商拒绝；为避免重复调用和可能的重复费用，本张没有提交。请先更换或调整对应参考素材，再手动生成。"
              : undefined,
        });
        if (result.error && providerContentSafetyStage(String(result.error)))
          batchContentSafetyBlocked = true;
        // 单张姿势图一旦持久化，立即排入质检，与后续槽位生图重叠执行，让首张成片尽早可审核
        if (result.id && result.url && !isOperationCancelled(currentOperationId())) {
          void appendQcStageDiagnostic({
            workflow: "pose",
            projectId: p.id,
            jobId: result.id,
            slot,
            checkItem: "image_saved",
            outcome: "ok",
          });
          await patchJob(result.id, { phase: "qc_queued" }).catch(() => {});
          slotQcPromises.push(
            runUnifiedConsistencyCheck(p.id, result.id, { trigger: "auto" }).catch(() => undefined),
          );
        }
        return result;
      } finally {
        releaseSerial?.();
        release();
      }
    }),
  );
  // 生成期间被暂停：不再花钱做质检，也不回写项目状态，状态已由暂停时的对账处理。
  if (isOperationCancelled(currentOperationId())) return results;
  if (slotQcPromises.length) {
    await Promise.allSettled(slotQcPromises);
  } else {
    await autoCheckPoseConsistency(p.id, results);
  }
  await rejectDuplicatePoseOutputs(results);
  await autoCheckPoseGroupColor(p.id);
  const status = slotState(await latestSlotJobs(p.id, "pose"), 3);
  await updateProject(p.id, {
    status: status === "failed" ? "生成失败" : "等待人工确认",
    stepStatuses: { ...p.stepStatuses, "3": status },
  });
  return results;
}

export async function executeRecolor(v: {
  recolorRoundId?: string;
  projectId: string;
  recolorTask?: RecolorTask;
  colorReferenceImage: string;
  colorReferenceCrop?: string;
  referenceImages?: string[];
  variantColorMap?: Record<string, string>;
  colorName: string;
  targetColorId?: string;
  hexColor: string;
  garmentArea: string;
  protectedAreas: string[];
  extraRequirements: string;
  face: boolean;
  mode: GenerationMode;
  sourceMode?: "confirmed" | "standalone";
  poseImages?: string[];
  sourceOverride?: "correction";
  withModelImage?: boolean;
  excludedPoseImages?: string[];
  /** 用户确认生成准确的同色款复色结果，其余姿势以它为服装依据重做。 */
  approvedResultImage?: string;
  variantDesignDetails?: string[];
  variantMaterialFeatures?: string;
  variantColorRegions?: Array<{
    part: string;
    colorName: string;
    hex?: string;
    confidence: number;
  }>;
  variantUniformColor?: boolean;
  variantUniformColorConfidence?: number;
  variantOcclusion?: "none" | "partial" | "heavy";
  variantOcclusionPolicy?: "visible_only" | "extend_uniform";
  variantOcclusionReason?: string;
  variantStructureMode?: RecolorStructureMode;
  variantStructureDifferences?: string[];
  variantStructureDifferenceConfidence?: number;
  variantReferenceMode?: "independent" | "shared" | "selected";
  variantPromptColorName?: string;
  variantPromptHex?: string;
  variantMainColorAuthority?: "selected" | "reference";
  variantPartOverrides?: PartColorOverride[];
  recolorMode?: "uniform" | "perVariant";
  slot?: number;
  modelPreference?: ModelSlot;
  correctionPlan?: CorrectionCommandPlan;
  correctionQualityBaseline?: string;
}) {
  const p = await getProject(v.projectId);
  if (!p) throw new Error("项目不存在");
  if (p.recolorRound || v.recolorRoundId) assertRecolorRound(p, v.recolorRoundId);
  // 复色阶段以已确认的三姿势底图为唯一服装结构依据；若第 1 步商品资料/特写后续被改动导致旧 spec 签名过期，
  // 不应静默拦死整个独立复色批次，直接忽略过期的 spec 提示即可。
  const confirmedSpec = p.confirmedGarmentSpec && confirmedGarmentCurrent(p) ? requireConfirmedGarment(p) : undefined;
  const choice = await resolveWorkflowModel(
    "recolor",
    v.mode,
    v.modelPreference || "primary",
  );
  const target = v.targetColorId ? await ensureRecolorRegionAnalysis(p.id, v.targetColorId, undefined, { roundId: v.recolorRoundId, area: v.garmentArea }).catch((error: unknown) => {
    throw new Error(`复色配色识别未完成，图片生成尚未提交：${error instanceof Error ? error.message : String(error)}`);
  }) : undefined;
  const task = target ? buildRecolorTask(target, v.garmentArea) : v.recolorTask || buildRecolorTask({ id: "", name: v.colorName, hex: v.hexColor, userConfirmedHex: v.hexColor, status: "draft", colorSelectionMode: "uniform_override" }, v.garmentArea);
  task.roundId = v.recolorRoundId;
  if (v.recolorTask) {
    task.requirements = v.recolorTask.requirements;
    task.protectedAreas = v.recolorTask.protectedAreas;
  }
  const savedExtra = normalizeTryonDetailRequirements(
    v.extraRequirements,
    2000,
  );
  const recolorCorrectionActions = v.correctionPlan ? correctionActionsFromRequest(v.correctionPlan.original) : [];
  const sourceMode = v.sourceMode || (p.confirmedPoseImages?.length ? "confirmed" : "standalone"),
    sources =
      v.sourceOverride === "correction" && v.poseImages?.length
        ? v.poseImages
        : sourceMode === "confirmed"
          ? resolveConfirmedRecolorSources({
              confirmedPoseImages: p.confirmedPoseImages,
              confirmedTryonImage: p.confirmedTryonImage,
              withModelImage: v.withModelImage,
              excludedPoseImages: v.excludedPoseImages,
            })
          : v.poseImages;
  if (!sources || sources.length < 2 || sources.length > 4)
    throw new Error(
      sourceMode === "confirmed"
        ? "请先确认上一流程的姿势图，再开始复色"
        : "请提供两张至四张有效姿势图（建议三至四张）",
    );
  const completedRoundJobs = v.recolorRoundId && !v.slot ? (await listJobs({ projectId: p.id, workflow: "recolor" })).filter(job =>
    job.recolorRoundId === v.recolorRoundId && job.targetColorId === v.targetColorId && job.outputImages.length &&
    (job.status === "confirmed" || (job.status === "success" && job.qcStatus === "PASS"))) : [];
  const targetId = v.targetColorId || crypto.randomUUID(),
    slots = v.slot
      ? [v.slot]
      : Array.from({ length: sources.length }, (_, index) => index + 1).filter(slot => !completedRoundJobs.some(job => job.slot === slot)),
    hashes: string[] = v.slot
      ? await existingHashes(p.id, "recolor", v.slot)
      : [],
    previousColor = target || (p.targetColors || []).find((item) => item.id === targetId),
    // 单张重试只替换一个姿势，不能顺便改写这套颜色的总张数；
    // 否则页面格子会从四张变三张，已经生成的那张像是被删掉了。
    expectedSourceCount =
      v.slot && previousColor?.sourceCount ? previousColor.sourceCount : sources.length,
    generationStartedAt =
      v.slot && previousColor?.generationStartedAt
        ? previousColor.generationStartedAt
        : new Date().toISOString();
  const color: TargetColor = {
    id: targetId,
    // 条纹款名用于任务/文件名，共同底色名继续保存在主体色字段中。
    name: previousColor && (task.sampledStripe || (previousColor.sharedBase && stripeVariantName(previousColor)))
      ? previousColor.name
      : v.colorName,
    hex: task.sampledStripe ? previousColor?.hex : v.hexColor || undefined,
    ...(v.colorReferenceCrop ? { cropImage: v.colorReferenceCrop } : {}),
    colorRegions: previousColor?.colorRegions,
    isUniformColor: previousColor?.isUniformColor ?? v.variantUniformColor,
    uniformColorConfidence: previousColor?.uniformColorConfidence ?? v.variantUniformColorConfidence,
    status: "generating",
    generationStartedAt,
    sourceCount: expectedSourceCount,
    protectedAreas: v.protectedAreas,
  };
  await updateProjectWith(p.id, (current) => {
    const colors = [...(current.targetColors || [])],
      colorIndex = colors.findIndex((c) => c.id === targetId);
    if (colorIndex >= 0)
      colors[colorIndex] = { ...colors[colorIndex], ...color };
    else colors.push(color);
    return {
      status: "生成中",
      targetColors: colors,
      settings: {
        ...current.settings,
        recolor: {
          ...current.settings.recolor,
          mode: v.mode,
          garmentArea: v.garmentArea,
          protectedAreas: v.protectedAreas,
          extraRequirements: savedExtra,
          activeColorId: targetId,
          sourceMode,
          face: v.face,
          recolorMode: "perVariant",
        },
      },
      stepStatuses: { ...current.stepStatuses, "4": "generating" },
    };
  });
  // 使用独立的复色队列，避免换装/姿势曾开启的并发上限把复色串行保护抬高。
  const slotKey = `${choice.id}:${choice.model}:recolor`;
  const previouslyRejected = (p.contentAuditLog || []).some(
    (event) => event.source === "provider" && event.status === "rejected",
  );
  const specializedCategory = ["swimwear", "lingerie", "bodywear"].includes(
    p.contentReview?.category || "",
  );
  // 敏感类目（泳衣/内衣等）或历史已被服务商拒审的素材保持串行，便于第一时间熔断；
  // 常规服装复色严格遵循服务商级并发上限（保留 SYC 串行、FASHN/BFL 限 2、直连 2~3）。
  const maxConcurrency =
    previouslyRejected || specializedCategory
      ? 1
      : generationProviderConcurrency(choice.type, v.mode);
  let batchContentSafetyBlocked = false;
  const batchId = crypto.randomUUID();
  const recolorQcPromises: Array<Promise<unknown>> = [];
  const recolorQcDispatchedIds = new Set<string>();
  const runSlot = async (slot: number, anchorUrl?: string) => {
    const source = sources[slot - 1];
    if (!source)
      return { slot, status: "failed" as const, error: "对应姿势图不存在" };
    const baseRefs = [source, ...task.referenceImages];
    const resolvedApproved = v.approvedResultImage || anchorUrl;
    const approved = resolvedApproved && resolvedApproved !== source ? resolvedApproved : undefined;
    const refs = approved ? [...baseRefs, approved] : baseRefs;
    const expectedMainHex = !task.partOnly && /^#[0-9A-F]{6}$/i.test(task.mainColor.hex) && !task.specialSurfaceFinish
      ? task.mainColor.hex : undefined;
    const prompt = currentRecolorPrompt(task, confirmedSpec?.buttonCount, approved ? refs.length : undefined);
    const { release, waitMs: providerWaitMs } = await acquireProviderSlotWithMetrics(
      slotKey,
      maxConcurrency,
      {
        priority: "normal",
        accountKey: `account:${choice.id}`,
        accountMax: maxConcurrency,
      },
    );
    try {
      const result = await runOne({
        projectId: p.id,
        workflow: "recolor",
        mode: v.mode,
        modelSlot: v.modelPreference,
        providerWaitMs,
        images: refs,
        prompt,
        promptVersion: RECOLOR_TASK_PROMPT_VERSION,
        recolorTask: task,
        recolorRoundId: v.recolorRoundId,
        folder: `recolor/${safeSegment(v.colorName)}`,
        filename: `${safeSegment(p.sku)}_${safeSegment(v.colorName)}_pose${String(slot).padStart(2, "0")}.jpg`,
        slot,
        otherHashes: hashes,
        targetColorId: targetId,
        colorName: v.colorName,
        sourceModelImage: source,
        confirmedGarmentSpec: confirmedSpec ? buildConfirmedTryOnEditTask(confirmedSpec, recolorCorrectionActions).confirmedGarmentSpec : undefined,
        batchId,
        correctionPlan: v.correctionPlan,
        correctionQualityBaseline: v.correctionQualityBaseline,
        enforceSourceQuality: true,
        // 无论是独立图、共享裁图还是人工色卡，只要当前色款已有
        // 可用 HEX，就必须用同一目标做本地 Lab 验收；不再从包含邻衣与
        // 背景的裁图里重新猜主色。
        recolorExpectedMainHex: expectedMainHex,
        recolorPartMode: task.partOnly,
        editInstruction: currentRecolorEditInstruction(task),
        submissionGuard: () =>
          batchContentSafetyBlocked
            ? "同批前一张图片已被服务商拒绝；为避免重复调用和可能的重复费用，本张没有提交。请先更换或调整对应参考素材，再手动生成。"
            : undefined,
      });
      if (result.error && providerContentSafetyStage(String(result.error)))
        batchContentSafetyBlocked = true;
      // 每张复色结果落盘后立即排入受控并发（最多 2）质检，记录已派发集合避免整批结束时重复调用。
      if (result && "id" in result && result.id && "url" in result && result.url && !isOperationCancelled(currentOperationId())) {
        recolorQcDispatchedIds.add(result.id);
        recolorQcPromises.push(
          runUnifiedConsistencyCheck(p.id, result.id, { trigger: "auto" }).catch(() => undefined),
        );
      }
      return result;
    } finally {
      release();
    }
  };

  // 同款多姿势自动锚定：先生成第 1 张姿势图，拿到其成片后作为“跨姿势颜色锚定图”
  // 并行发给其余姿势（姿势 2/3/4），彻底杜绝同一色款在不同姿势里漂成两种颜色（例如一张军绿、一张变黑）。
  let newResults: Array<Awaited<ReturnType<typeof runSlot>>>;
  if (!v.approvedResultImage && slots.length >= 2) {
    const existingAnchor = completedRoundJobs.find((job) => job.outputImages[0])?.outputImages[0];
    if (existingAnchor) {
      newResults = await Promise.all(slots.map((slot) => runSlot(slot, existingAnchor)));
    } else {
      const [firstSlot, ...restSlots] = slots;
      const firstResult = await runSlot(firstSlot);
      const anchorUrl =
        firstResult && "url" in firstResult && typeof firstResult.url === "string" && firstResult.status !== "needs_redo"
          ? firstResult.url
          : undefined;
      const restResults = await Promise.all(restSlots.map((slot) => runSlot(slot, anchorUrl)));
      newResults = [firstResult, ...restResults];
    }
  } else {
    newResults = await Promise.all(slots.map((slot) => runSlot(slot)));
  }
  const results = [...newResults, ...completedRoundJobs.map(job => ({ id: job.id, slot: job.slot!, url: job.outputImages[0], provider: job.provider, providerId: job.providerId || "", providerType: job.providerType || "", model: job.model, status: job.status }))];
  if (isOperationCancelled(currentOperationId())) return results;
  if (recolorQcPromises.length) {
    await Promise.allSettled(recolorQcPromises);
  }
  const remainingForQc = newResults.filter(
    (item) => "id" in item && item.id && !recolorQcDispatchedIds.has(item.id),
  );
  if (remainingForQc.length) {
    await autoCheckRecolorConsistency(p.id, remainingForQc);
  }
  await autoCheckRecolorGroupColor(p.id, targetId);
  const latestBySlot = await latestSlotJobs(p.id, "recolor", targetId),
    generatedPoseResults = Array.from({ length: sources.length }, (_, index) => {
      const job = latestBySlot.get(index + 1);
      return canManuallyConfirmJob(job) ? job?.outputImages[0] || "" : "";
    }),
    stepState = slotState(latestBySlot, expectedSourceCount);
  await updateProjectWith(p.id, (current) => {
    const currentColor = (current.targetColors || []).find((c) => c.id === targetId);
    // 单张重试只能替换当前姿势；同色其他姿势（包含外部局部返修结果）已经保存的结果必须保留。
    // 在 updateProjectWith 内部基于最新 current.targetColors 合并，避免并行重做其余姿势时互相覆盖。
    const poseResults = mergeRecolorPoseResults(
      currentColor?.poseResults ?? previousColor?.poseResults,
      generatedPoseResults,
      v.slot,
    );
    const savedCount = poseResults.filter(Boolean).length;
    const collectionState =
      savedCount === 0
        ? "failed"
        : savedCount < expectedSourceCount
          ? "partial_success"
          : "completed";
    const colorState: TargetColor["status"] =
      collectionState === "completed"
        ? "success"
        : collectionState === "partial_success"
          ? "partial_success"
          : stepState === "awaiting_confirmation"
            ? "success"
            : "failed";
    return {
      currentStep: savedCount
        ? Math.max(current.currentStep, 5)
        : current.currentStep,
      status: savedCount
        ? "等待最终确认"
        : current.status === "生成中"
          ? "生成失败"
          : current.status,
      dependencyStatus: savedCount ? "current" : current.dependencyStatus,
      targetColors: (current.targetColors || []).map((c) =>
        c.id === targetId
          ? ({
              ...c,
              status: colorState,
              sourceCount: expectedSourceCount,
              poseResults,
            } as TargetColor)
          : c,
      ),
      stepStatuses: {
        ...current.stepStatuses,
        "4": collectionState,
        "5": savedCount ? "ready" : current.stepStatuses?.["5"] || "not_started",
      },
    };
  });
  return results;
}

export async function executeInpaint(v: {
  projectId: string;
  sourceImageId: string;
  sourceStep: WorkflowType;
  sourceUrl: string;
  correctionPlan?: CorrectionCommandPlan;
  correctionQualityBaseline?: string;
  maskUrl?: string;
  maskDataUrl?: string;
  editPrompt: string;
  contextHint?: string;
  mode: GenerationMode;
  slot?: number;
  modelPreference?: ModelSlot;
}) {
  const p = await getProject(v.projectId);
  if (!p) throw new Error("项目不存在");
  assertFormalImageSource(v.sourceUrl, "局部重绘正式源图");
  const sourceJob = await getJob(v.sourceImageId);
  if (
    !sourceJob ||
    sourceJob.projectId !== p.id ||
    !sourceJob.outputImages.includes(v.sourceUrl)
  )
    throw new Error("局部重绘原图不属于当前项目的已保存结果");
  const sourceStep = resultWorkflow(sourceJob),
    correctionPlan =
      v.correctionPlan || deterministicCorrectionCommandPlan(v.editPrompt);
  const storedMask = v.maskUrl,
    mask = storedMask
      ? toDataUrl(await localImage(storedMask), "image/png")
      : v.maskDataUrl;
  if (!mask) throw new Error("局部重绘选区不存在，请重新涂抹");
  const inpaintMeta: InpaintMeta = {
    sourceImageId: v.sourceImageId,
    sourceStep,
    sourceUrl: v.sourceUrl,
    maskUrl: storedMask || "旧版任务内嵌蒙版",
    editPrompt: v.editPrompt,
    requiredChanges: correctionPlan.mustChange,
    editableRegion: `仅限用户 Mask 白色区域（${storedMask || "旧版内嵌蒙版"}）`,
    protectedRegion: "Mask 外整张图片全部锁定",
    protectedDetails: correctionPlan.mustKeep,
    forbiddenChanges: correctionPlan.forbiddenChanges,
    acceptanceCriteria: correctionPlan.acceptanceCriteria,
    decision: "pending",
  };
  const slot = sourceJob.slot || v.slot || 1,
    filename = `${safeSegment(p.sku)}_inpaint_${String(slot).padStart(2, "0")}_${crypto.randomUUID().slice(0, 8)}.jpg`;
  const result = await runOne({
    projectId: p.id,
    workflow: "inpaint",
    mode: "quality",
    modelSlot: v.modelPreference,
    images: [v.sourceUrl],
    mask,
    prompt: inpaintPrompt(
      correctionCommandText(correctionPlan),
      v.contextHint || contextHintForStep(sourceStep),
    ),
    promptVersion: INPAINT_PROMPT_VERSION,
    editInstruction: fashnInpaintInstruction(correctionCommandText(correctionPlan)),
    folder: "inpaint",
    filename,
    slot,
    inpaint: inpaintMeta,
    targetColorId: sourceJob.targetColorId,
    colorName: sourceJob.colorName,
    correctionPlan,
    correctionQualityBaseline:
      v.correctionQualityBaseline || sourceJob.correctionQualityBaseline,
    enforceSourceQuality: true,
  });
  return [result];
}

function contextHintForStep(step: WorkflowType) {
  if (step === "tryon")
    return "这是服装换装结果图。局部修改时仍须保持产品服装的整体设计逻辑、面料纹理、版型和细节一致，只改用户选中的局部区域。";
  if (step === "pose")
    return "这是三姿势结果图。局部修改时仍须保持该姿势、人物和景别不变，只改用户选中的局部区域。";
  if (step === "recolor")
    return "这是复色结果图。局部修改时仍须保持复色后的整体颜色样式、面料纹理和设计一致，只改用户选中的局部区域。";
  return "局部修改时仍须保持原图的人物、姿势、景别、构图和整体样式不变，只改用户选中的局部区域。";
}

export const invalidateForAssetChange = async (
  projectId: string,
  key: string,
) => {
  const p = await getProject(projectId);
  if (!p) return;
  const jobs = await listJobs({ projectId });
  const garmentDetailKeys = [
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
  ];
  if (
    ["garmentImage", "modelReferenceImage", ...garmentDetailKeys].includes(key)
  ) {
    if (key === "garmentImage") {
      for (const job of jobs) {
        if ((job.workflow === "tryon" || job.inpaint?.sourceStep === "tryon") && job.outputImages.length && job.dependencyStatus !== "stale") {
          await patchJob(job.id, { status: "stale", dependencyStatus: "stale" });
        }
      }
    }
    if (
      p.confirmedTryonImage ||
      (key === "garmentImage" && (p.confirmedPoseImages?.length || p.confirmedRecolorImages?.length || p.targetColors?.some(color => color.poseResults?.length))) ||
      jobs.some((j) => j.workflow === "pose" || j.workflow === "recolor")
    )
      await invalidate(p, "tryon");
    else
      await updateProject(p.id, {
        stepStatuses: { ...p.stepStatuses, "2": "ready" },
      });
  } else if (
    ["standalonePoseInputImage", "poseReferenceImages"].includes(key)
  ) {
    if (p.confirmedPoseImages || jobs.some((j) => j.workflow === "recolor"))
      await invalidate(p, "pose");
    else
      await updateProject(p.id, {
        stepStatuses: { ...p.stepStatuses, "3": "ready" },
      });
  } else if (
    ["colorReferenceImage", "standaloneRecolorPoseImages"].includes(key)
  ) {
    if ((p.targetColors || []).some((c) => c.poseResults?.length))
      await invalidate(p, "color");
    else
      await updateProject(p.id, {
        stepStatuses: { ...p.stepStatuses, "4": "ready" },
      });
  }
};
