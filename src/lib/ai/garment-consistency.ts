import "server-only";
import { z } from "zod";
import type { GarmentConsistencyCheck, Job, Project } from "@/lib/db";
import { localImage, toDataUrl } from "./storage";
import { resolveQcModel } from "./provider-settings";
import { requestMultiVisionJson } from "./vision-chat";
import { garmentConsistencyPrompt } from "./prompts/consistency";
import { resizeToJpeg } from "../image-limits";
import { resolveRecolorConsistencyStatus } from "../recolor-structure";
import { resolveTryonDetailStatus } from "../garment-detail-lock";
import { resolveRecolorReferenceEvidence } from "../recolor-reference-source";
import { poseConsistencyInputs, resolvePoseConsistencyStatus } from "../pose-task-contract";
import { isTransientQcFailure, lenientList } from "../qc-parse";
import { assertCompleteTryonDetailChecks } from "../garment-evidence-policy";
import { auditConfirmedButtonCount } from "../garment-button-count";
import { auditRecolorRegions } from "../recolor-region-evidence";
import { checkPoseAnatomy } from "./pose-anatomy-check";
import type { PoseAnatomyCheck } from "../pose-anatomy";

const issueText = z
  .string()
  .min(1)
  .max(1000)
  .transform((value) => value.trim().slice(0, 200));

const repairTarget = z.object({
  type: z.enum([
    "buttons",
    "pockets",
    "stripes",
    "trim",
    "stitching",
    "print",
    "embroidery",
    "paneling",
    "neckline",
    "sleeve",
    "hem",
    "fabric",
    "other",
  ]),
  description: z.string().min(1).max(300),
  boundingBox: z
    .object({
      x: z.coerce.number().min(0).max(1),
      y: z.coerce.number().min(0).max(1),
      width: z.coerce.number().positive().max(1),
      height: z.coerce.number().positive().max(1),
    })
    .optional(),
  confidence: z.coerce.number().min(0).max(1),
});

export const checkSchema = z.object({
  consistent: z.boolean(),
  score: z.coerce.number().min(0).max(100),
  summary: z
    .string()
    .max(4000)
    .optional()
    .default("")
    .transform((value) => value.trim().slice(0, 500) || "质检模型未给出结论说明"),
  issues: lenientList(issueText, 12),
  checks: z.object({
    singleSourceGarment: z.boolean().optional().default(false),
    silhouette: z.boolean(),
    material: z.boolean(),
    texture: z.boolean(),
    construction: z.boolean(),
    details: z.boolean(),
    color: z.boolean(),
    buttons: z.boolean().optional().default(true),
    pockets: z.boolean().optional().default(true),
    stripesTrimStitching: z.boolean().optional().default(true),
    graphics: z.boolean().optional().default(true),
    necklineSleeveHem: z.boolean().optional().default(true),
    symmetry: z.boolean().optional().default(true),
    extraDesigns: z.boolean().optional().default(true),
    missingDesigns: z.boolean().optional().default(true),
    colorMapping: z.boolean().optional(),
    regionIsolation: z.boolean().optional(),
    person: z.boolean().optional(),
    composition: z.boolean().optional(),
    poseView: z.boolean().optional(),
    poseLimbs: z.boolean().optional(),
    poseScene: z.boolean().optional(),
    garmentFromModel: z.boolean().optional(),
    occlusion: z.boolean().optional(),
    cleanliness: z.boolean().optional(),
    toneIntegrity: z.boolean().optional(),
    artifactFree: z.boolean().optional(),
  }),
  repairTargets: lenientList(repairTarget, 8),
});

async function compactImage(url: string, maxEdge = 1024, quality = 82) {
  const input = await localImage(url);
  return toDataUrl(await resizeToJpeg(input, maxEdge, quality), "image/jpeg");
}

/** 让质检回答保持简短：回答越长，越容易撞上网关约 75 秒的等待上限。 */
const CONCISE_QC_RULE =
  "\n【回答长度】issues 最多 8 条，每条不超过 40 个字，只写最严重、最确定的问题；summary 不超过 80 个字；repairTargets 最多 5 条。";

export async function checkGarmentConsistency(
  project: Project,
  job: Job,
): Promise<GarmentConsistencyCheck> {
  if (!["tryon", "pose", "recolor"].includes(job.workflow))
    throw new Error("当前生成结果不支持服装一致性检测");
  const output = job.outputImages[0];
  if (!output) throw new Error("该任务还没有可检测的生成结果");
  const posePersonSource =
    job.workflow === "pose"
      ? job.sourceModelImage ||
        job.inputImages[0] ||
        project.confirmedTryonImage
      : undefined;
  const source =
    job.workflow === "recolor"
      ? job.sourceModelImage ||
        job.inputImages[0] ||
        project.confirmedPoseImages?.[(job.slot || 1) - 1]
      : job.workflow === "tryon"
        ? job.inputImages[1] ||
          project.garmentDetailLock?.sourceImage ||
          project.assets.garmentCropImage ||
          project.assets.garmentImage
        : posePersonSource;
  if (!source)
    throw new Error("找不到原产品服装基准图，请先保留产品图或输入图");
  if (job.workflow === "pose" && !posePersonSource)
    throw new Error("找不到三姿势使用的人物底图，无法检查模特身份");
  const variantReferences =
    job.workflow === "recolor"
      ? job.recolorTask?.referenceImages || (() => {
          const color = project.targetColors?.find(
            (item) => item.id === job.targetColorId,
          );
          return resolveRecolorReferenceEvidence(color).images;
        })()
      : [];
  const runtime = await resolveQcModel();
  const tryonDetailReferences =
    job.workflow === "tryon"
      ? job.detailReferenceImages ||
        (project.garmentDetailLock?.sourceImage === source
          ? project.garmentDetailLock.detailReferences
          : [])
      : [];
  const requireReferenceScene = job.workflow === "pose" && job.poseSceneSource === "reference";
  const buttonReferences = job.recolorTask?.buttons.mode === "preserve" && job.recolorButtonSourceImage && job.recolorButtonSourceImage !== source ? [job.recolorButtonSourceImage] : [];
  const inputs =
    job.workflow === "recolor"
      ? [source, ...variantReferences, ...buttonReferences, output]
      : job.workflow === "tryon"
        ? [
            source,
            ...tryonDetailReferences.map((reference) => reference.image),
            output,
          ]
        : poseConsistencyInputs(job, output, !requireReferenceScene);
  const prompt =
    garmentConsistencyPrompt(
      job.workflow as "tryon" | "pose" | "recolor",
      project,
      job,
    ) + CONCISE_QC_RULE;
  const ask = async (maxEdge: number) => {
    const raw = await requestMultiVisionJson(
        runtime,
        await Promise.all(inputs.map((url) => compactImage(url, maxEdge, job.workflow === "tryon" ? 94 : 82))),
        requireReferenceScene
          ? "你核对待检结果的商品服装及人物可见特征。严格按文字定义的图片职责比较。场景、姿势、道具和取景由独立质检负责。"
          : job.workflow === "pose"
          ? "你是严格的电商姿势与服装质检员。本次只有最后一张是待检结果，其他全是参考依据，不得评价三组结果。朝向、四肢和接触点必须匹配本张姿势参考；服装匹配本次模特底图。只判断可见证据，头脸在画外不得虚构脸型或发型差异。"
          : "你是严格的电商服装质检员。必须基于可见证据判断，不得因人物姿势或背景不同而误判。",
        prompt,
      );
    if (job.workflow === "tryon") assertCompleteTryonDetailChecks(raw);
    if (job.workflow === "recolor" && job.recolorTask) {
      assertCompleteTryonDetailChecks(raw);
      const checks = (raw as { checks?: Record<string, unknown> }).checks;
      for (const key of ["colorMapping", "regionIsolation", "person", "composition", "occlusion", "cleanliness", "toneIntegrity", "artifactFree"])
        if (typeof checks?.[key] !== "boolean") throw new Error(`复色质检缺少 ${key}，不能判为通过`);
    }
    return {
      parsed: checkSchema.parse(raw),
      regionChecks: job.recolorTask?.referenceRegionsVerified
        ? auditRecolorRegions(job.recolorTask.colorMap, (raw as { regionChecks?: unknown }).regionChecks) : undefined,
      countAudit: job.workflow === "tryon" ? auditConfirmedButtonCount(job.tryonEditTask?.confirmedButtonCount, raw, job.tryonEditTask?.confirmedGarmentSpec?.origin === "new_photo") : undefined,
    };
  };
  async function checkGarment() {
    try {
      return await ask(job.workflow === "tryon" ? 2048 : 1024);
    } catch (error) {
      if (!isTransientQcFailure(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 4000));
      return ask(job.workflow === "tryon" ? 1400 : 768);
    }
  }
  const [garment, anatomy] = await Promise.allSettled([
    checkGarment(),
    job.workflow === "pose" && job.poseReferenceImage ? checkPoseAnatomy(job.poseReferenceImage, output, runtime, requireReferenceScene) : undefined,
  ]);
  const poseAnatomy: PoseAnatomyCheck | undefined = job.workflow !== "pose" ? undefined
    : anatomy.status === "fulfilled" && anatomy.value ? anatomy.value
    : { status: "needs_review", issues: [anatomy.status === "rejected"
      ? `人体姿势验收暂不可用：${anatomy.reason instanceof Error ? anatomy.reason.message : "未知错误"}`
      : "找不到本次生成使用的姿势参考图"] };
  if (garment.status === "rejected") {
    if (!poseAnatomy) throw garment.reason;
    const issue = `服装一致性检查暂不可用：${garment.reason instanceof Error ? garment.reason.message : "未知错误"}`;
    return { status: poseAnatomy.status === "failed" ? "failed" : "needs_review",
      summary: poseAnatomy.issues[0] || issue, issues: [...poseAnatomy.issues, issue], poseAnatomy,
      checkedAt: new Date().toISOString(), model: runtime.model };
  }
  const { parsed, countAudit, regionChecks } = garment.value;
  if (requireReferenceScene) {
    const observations = poseAnatomy?.observations;
    const view = [observations?.head.verdict, observations?.torso.verdict];
    parsed.checks.poseView = view.includes("different") ? false
      : view.every(verdict => verdict === "matched" || verdict === "out_of_frame") ? true : undefined;
    parsed.checks.poseLimbs = poseAnatomy?.status === "passed" ? true : undefined;
    for (const [key, label, observation] of [
      ["poseScene", "场景", observations?.scene],
      ["composition", "取景与构图", observations?.framing],
    ] as const) {
      if (observation?.verdict === "matched") {
        parsed.checks[key] = true;
        continue;
      }
      const different = observation?.verdict === "different";
      parsed.checks[key] = different ? false : undefined;
      const issue = different
        ? `${label}与本张参考图不一致：参考${observation.reference}；结果${observation.result}`
        : `本张参考图的${label}缺少可靠验收结论`;
      parsed.issues.unshift(issue);
      if (different) parsed.summary = issue;
    }
  }
  if (poseAnatomy?.status === "failed") {
    parsed.consistent = false;
    parsed.checks.poseLimbs = false;
    parsed.summary = poseAnatomy.issues[0];
  }
  if (poseAnatomy?.issues.length) parsed.issues = [...new Set([...poseAnatomy.issues, ...parsed.issues])];
  for (const region of regionChecks || []) if (!region.matched) {
    parsed.consistent = false;
    parsed.checks.colorMapping = false;
    parsed.issues.unshift(`${region.part}颜色未达到本次目标：${region.reason || "与当前参考图配色不一致"}`);
  }
  if (job.recolorButtonProtectionIssue) {
    parsed.consistent = false;
    parsed.checks.buttons = false;
    parsed.issues.unshift(job.recolorButtonProtectionIssue);
  }
  if (job.recolorTask && !parsed.checks.buttons) parsed.consistent = false;
  if (countAudit?.issue) parsed.issues = [...new Set([countAudit.issue, ...parsed.issues])];
  if (countAudit?.status === "needs_redo") {
    parsed.consistent = false;
    parsed.checks.buttons = false;
    parsed.summary = countAudit.issue || parsed.summary;
  }
  const recolorChecks = {
    ...parsed.checks,
    colorMapping: parsed.checks.colorMapping ?? false,
    regionIsolation: parsed.checks.regionIsolation ?? false,
    person: parsed.checks.person ?? false,
    composition: parsed.checks.composition ?? false,
    occlusion: parsed.checks.occlusion ?? false,
    cleanliness: parsed.checks.cleanliness ?? false,
    toneIntegrity: parsed.checks.toneIntegrity ?? false,
    artifactFree: parsed.checks.artifactFree ?? false,
  };
  const baseStatus =
    job.workflow === "recolor"
      ? resolveRecolorConsistencyStatus({
          consistent: parsed.consistent,
          score: parsed.score,
          checks: recolorChecks,
        })
      : job.workflow === "tryon"
        ? resolveTryonDetailStatus({
            consistent: parsed.consistent,
            score: parsed.score,
            checks: {
              singleSourceGarment: parsed.checks.singleSourceGarment,
              silhouette: parsed.checks.silhouette,
              material: parsed.checks.material,
              texture: parsed.checks.texture,
              construction: parsed.checks.construction,
              details: parsed.checks.details,
              color: parsed.checks.color,
              buttons: parsed.checks.buttons,
              pockets: parsed.checks.pockets,
              stripesTrimStitching: parsed.checks.stripesTrimStitching,
              graphics: parsed.checks.graphics,
              necklineSleeveHem: parsed.checks.necklineSleeveHem,
              symmetry: parsed.checks.symmetry,
              extraDesigns: parsed.checks.extraDesigns,
              missingDesigns: parsed.checks.missingDesigns,
            },
          })
        : resolvePoseConsistencyStatus(parsed, requireReferenceScene);
  const status = baseStatus === "passed" && (countAudit?.status === "needs_review" || poseAnatomy?.status === "needs_review") ? "needs_review" : baseStatus;
  return {
    status,
    score: Math.round(parsed.score),
    summary: parsed.summary,
    issues: parsed.issues,
    repairTargets: job.workflow === "tryon" ? parsed.repairTargets : undefined,
    checks: job.workflow === "recolor" ? recolorChecks : parsed.checks,
    checkedAt: new Date().toISOString(),
    model: runtime.model,
    regionChecks,
    ...(poseAnatomy ? { poseAnatomy } : {}),
    ...(job.tryonEditTask?.confirmedButtonCount === undefined ? {} : {
      expectedButtonCount: job.tryonEditTask.confirmedButtonCount,
      observedButtonCount: countAudit?.observed,
      buttonCountFullyVisible: countAudit?.fullyVisible,
    }),
  };
}
