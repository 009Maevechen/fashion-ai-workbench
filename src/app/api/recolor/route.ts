import { NextResponse } from "next/server";
import { enqueueWorkflow } from "@/lib/job-runner";
import { getProject, listJobs, listOperations } from "@/lib/db";
import { recolorColorName, unifyRegionsToMainColor } from "@/lib/color-sets";
import { z } from "zod";
import { assertFormalImageSource } from "@/lib/image-sources";
import { resolveRecolorArea } from "@/lib/recolor-scope";
import { normalizeTryonDetailRequirements } from "@/lib/tryon-detail-requirements";
import { resolveRecolorReferenceEvidence } from "@/lib/recolor-reference-source";
import { explainPreSubmissionError } from "@/lib/generation-retry";
import { resolveWorkflowModel } from "@/lib/ai/provider-settings";
import { unconfirmedPartOverrides, usesPartRecolor } from "@/lib/part-recolor";
import { buildRecolorTask, isButtonPart } from "@/lib/recolor-task";
import { assertRecolorRound, jobInRecolorRound } from "@/lib/recolor-round";
import { classifyRecolorBatchOperation } from "@/lib/recolor-operation-state";
import { ensureColorVariantPlan } from "@/lib/recolor-region-plan";
import { confirmedColorResults } from "@/lib/recolor-collection";
import { resultWorkflow } from "@/lib/tryon-confirmation";
const image = z.string().startsWith("/api/files/");
const optionalHex = z
  .string()
  .max(7)
  .refine(
    (value) => !value || /^#[0-9A-Fa-f]{6}$/.test(value),
    "颜色色号必须是 6 位 HEX，例如 #C8A06A",
  );
const schema = z.object({
  projectId: z.string().uuid(),
  recolorRoundId: z.string().uuid().optional(),
  colorReferenceImage: image.optional(),
  colorReferenceCrop: image.optional(),
  referenceImages: z.array(image).min(1).max(6).optional(),
  targetColorId: z.string().uuid().optional(),
  colorName: z.string().trim().min(1, "请先为当前颜色命名").max(60),
  hexColor: optionalHex,
  trimColorName: z.string().trim().max(30).optional().default(""),
  trimHex: optionalHex.optional().default(""),
  garmentArea: z.enum(["上衣", "裤子", "裙子", "下装", "整套服装"]),
  protectedAreas: z.array(z.string()).max(20),
  extraRequirements: z
    .string()
    .max(10000)
    .transform((value) => normalizeTryonDetailRequirements(value, 2000)),
  face: z.boolean().default(false),
  mode: z.enum(["fast", "standard", "quality"]),
  sourceMode: z.enum(["confirmed", "standalone"]).optional(),
  poseImages: z.array(image).min(2).max(4).optional(),
  withModelImage: z.boolean().optional(),
  excludedPoseImages: z.array(image).max(5).optional(),
  approvedResultImage: image.optional(),
  recolorMode: z.enum(["uniform", "perVariant"]).optional(),
  slot: z.number().int().min(1).max(4).optional(),
  modelPreference: z.enum(["primary", "fallback"]).optional(),
  idempotencyKey: z.string().max(200).optional(),
});
export async function POST(request: Request) {
  try {
    const input = schema.parse(await request.json()),
      project = await getProject(input.projectId);
    if (!project) throw new Error("项目不存在");
    assertRecolorRound(project, input.recolorRoundId);
    if (!input.slot && input.targetColorId) {
      const target = (project.targetColors || []).find((c) => c.id === input.targetColorId);
      const hasResults = Boolean(
        (target?.poseResults || []).some(Boolean) ||
          (target?.confirmedPoseResults || []).some(Boolean),
      );
      const batchState = classifyRecolorBatchOperation(
        await listOperations(project.id),
        input.recolorRoundId,
        input.targetColorId,
        hasResults,
        input.idempotencyKey,
      );
      if (batchState.state === "submitted_or_completed") {
        throw new Error(batchState.reason);
      }
      // pre_submission_failed（提交前失败、0 张单张任务、未调用生图服务）允许在当前轮次重新提交该色款
    }
    // 在创建后台操作前完成无费用的本地模型状态检查。这样已知欠费、额度
    // 不足或权限失效会直接返回给按钮，而不是先显示“已提交”再留下空卡片。
    await resolveWorkflowModel(
      "recolor",
      input.mode,
      input.modelPreference || "primary",
    );
    const normalized = input.colorName.toLocaleLowerCase("zh-CN"),
      duplicated = (project.targetColors || []).some(
        (color) =>
          color.id !== input.targetColorId &&
          recolorColorName(color).toLocaleLowerCase("zh-CN") === normalized,
      );
    if (duplicated)
      throw new Error(`颜色名称“${input.colorName}”已经存在，请使用不同名称`);
    const targetColor = (project.targetColors || []).find(
      (color) => color.id === input.targetColorId,
    );
    const evidence = resolveRecolorReferenceEvidence(
      targetColor,
      input.colorReferenceCrop,
    );
    const task = targetColor && buildRecolorTask(targetColor, input.garmentArea);
    const partMode = Boolean(task?.partOnly);
    const hasRegionPlan = Boolean(targetColor?.regionPlan?.regions?.length);
    if (hasRegionPlan && targetColor && !task?.sampledStripe) {
      const plan = ensureColorVariantPlan(targetColor);
      const pendingRegions = plan.regions.filter(
        (region) => region.enabled && !region.confirmed && region.needsReview && !isButtonPart(region.part),
      );
      if (pendingRegions.length) {
        throw new Error(
          `智能复色有 ${pendingRegions.length} 个异常/待核对部位（${pendingRegions.slice(0, 3).map((r) => r.location || r.part).join("、")}），请先确认或调整后再批量生成，系统不会带着不确定的颜色提交`,
        );
      }
    } else if (usesPartRecolor(targetColor) && !task?.sampledStripe) {
      const pending = unconfirmedPartOverrides(targetColor).filter((item) => !isButtonPart(item.part));
      if (pending.length)
        throw new Error(
          `局部换色有 ${pending.length} 个部位的识别置信度偏低，请先在“智能精准复色”里确认后再生成，系统不会带着不确定的部位继续复色`,
        );
    }
    if (!partMode && evidence.requiresImageReference)
      throw new Error(
        `颜色款“${input.colorName}”包含条纹、拼接、包边或其他复杂配色，但当前没有可用的颜色参考图；请单独上传该色款参考图，或先从共享颜色参考图框选该色款，系统不会只凭名称猜测局部颜色`,
      );
    if (
      !partMode &&
      targetColor?.referenceNeedsReview &&
      !targetColor.manualReviewConfirmed
    )
      throw new Error(
        `颜色款“${input.colorName}”的主体色或局部配色证据存在冲突、置信度不足；请先重新分析颜色并确认当前色款，系统不会带着不确定颜色继续复色`,
      );
    // 旧共享大图的待确认状态不得拦截用户后来单独上传的当前色款参考图。
    if (
      !partMode &&
      evidence.mode === "shared" &&
      targetColor?.designNeedsReview &&
      !targetColor.manualReviewConfirmed
    )
      throw new Error(
        `颜色款“${input.colorName}”存在遮挡或低置信度信息，请先人工确认参考图规则`,
      );
    if (
      !partMode &&
      !evidence.images.length &&
      !(evidence.promptColorName || evidence.promptHex)
    )
      throw new Error(
        "当前颜色款缺少颜色依据：请单独上传该颜色款参考图，或为简单款选择明确的基本色",
      );
    if (
      !partMode &&
      evidence.images.length &&
      !/^#[0-9A-Fa-f]{6}$/.test(evidence.promptHex)
    )
      throw new Error(
        `颜色款“${input.colorName}”尚未取得可靠的主体色值；请先对当前颜色款执行颜色分析或重新分析，确认主体色后再复色`,
      );
    (task?.sampledStripe ? task.referenceImages : evidence.images).forEach((url) =>
      assertFormalImageSource(url, "复色颜色参考"),
    );
    const poseImages =
      input.sourceMode === "standalone"
        ? project.assets.standaloneRecolorPoseImages
        : undefined;
    poseImages?.forEach((url, index) =>
      assertFormalImageSource(url, `复色姿势${index + 1}源图`),
    );
    // “以这张为准”：基准图必须是本项目同一颜色款已经保存或确认的复色结果
    // （包含由该色款生成的外部局部返修 / 批量外部修图成片），不能把任意地址当作服装依据。
    if (input.approvedResultImage) {
      const ownJobs = await listJobs({ projectId: input.projectId });
      const ownedByColorResults = Boolean(
        targetColor &&
          (targetColor.poseResults?.includes(input.approvedResultImage) ||
            confirmedColorResults(targetColor).includes(input.approvedResultImage)),
      );
      const ownedByJob = ownJobs.some(
        (job) =>
          resultWorkflow(job) === "recolor" &&
          job.targetColorId === input.targetColorId &&
          (jobInRecolorRound(job, project.recolorRound?.id) ||
            job.workflow === "inpaint") &&
          job.outputImages.includes(input.approvedResultImage!),
      );
      if (!ownedByColorResults && !ownedByJob)
        throw new Error("所选基准图不是当前颜色款已生成的复色结果，请重新选择");
      assertFormalImageSource(input.approvedResultImage, "复色基准结果");
    }
    const isIndependent = evidence.mode === "independent";
    const isShared = evidence.mode === "shared";
    const scopedInput = {
      ...input,
      // 独立参考图存在时绝不再把 SKU 级多色图或旧共享裁图传给生成服务。
      colorReferenceImage: isIndependent
        ? evidence.primaryImage
        : isShared
          ? project.assets.colorReferenceImage
          : undefined,
      colorReferenceCrop: isShared ? evidence.primaryImage : undefined,
      referenceImages: evidence.images,
      // 独立参考图出现后，旧标题/色卡边色不能再把当前图带回旧配色逻辑。
      trimColorName: isIndependent ? "" : input.trimColorName,
      trimHex: isIndependent ? "" : input.trimHex,
      variantReferenceMode: evidence.mode,
      variantPromptColorName: evidence.promptColorName,
      variantPromptHex: evidence.promptHex,
      variantColorMap: evidence.colorMap,
      poseImages,
      recolorMode: "perVariant" as const,
      // 用户可选上半身/下半身/全身；未选择时按商品类型给默认区域。
      garmentArea: resolveRecolorArea(project.productType, input.garmentArea),
      variantDesignDetails: evidence.designDetails,
      variantMaterialFeatures: evidence.materialFeatures,
      // 衣服上和主体同一种颜色的部位（条纹、领口、袖口、下摆）必须用同一个色值：
      // 已保存的局部配色可能还留着识别时测到的另一个深浅，这里统一成用户选定的主色。
      variantColorRegions: isIndependent
        ? []
        : evidence.mainColorAuthority === "selected"
          ? unifyRegionsToMainColor(
              targetColor?.colorRegions,
              evidence.promptColorName,
              evidence.promptHex,
              targetColor?.baseHex || targetColor?.hex,
            )
          : targetColor?.colorRegions || [],
      variantUniformColor: isIndependent
        ? false
        : targetColor?.isUniformColor || false,
      variantUniformColorConfidence: isIndependent
        ? 0
        : targetColor?.uniformColorConfidence || 0,
      variantOcclusion: isIndependent
        ? "none"
        : targetColor?.occlusion || "none",
      variantOcclusionPolicy: isIndependent
        ? "visible_only"
        : targetColor?.occlusionPolicy || "visible_only",
      variantOcclusionReason: isIndependent
        ? ""
        : targetColor?.occlusionReason || "",
      variantStructureMode: evidence.structureMode,
      variantStructureDifferences: evidence.structureDifferences,
      variantStructureDifferenceConfidence:
        evidence.structureDifferenceConfidence,
      variantMainColorAuthority: evidence.mainColorAuthority,
      ...(usesPartRecolor(targetColor) && !task?.sampledStripe
        ? { variantPartOverrides: targetColor!.partRecolor!.parts }
        : {}),
    };
    const operation = await enqueueWorkflow(
      "recolor",
      scopedInput,
      input.idempotencyKey,
    );
    return NextResponse.json(
      { jobId: operation.id, status: operation.status },
      { status: 202 },
    );
  } catch (error) {
    return NextResponse.json(
      { error: explainPreSubmissionError(error instanceof Error ? error.message : "复色失败") },
      { status: 400 },
    );
  }
}
