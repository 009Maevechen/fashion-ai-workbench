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
      ? (() => {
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
  const inputs =
    job.workflow === "recolor"
      ? [source, ...variantReferences, output]
      : job.workflow === "tryon"
        ? [
            source,
            ...tryonDetailReferences.map((reference) => reference.image),
            output,
          ]
        : poseConsistencyInputs(job, output);
  const prompt =
    garmentConsistencyPrompt(
      job.workflow as "tryon" | "pose" | "recolor",
      project,
      job,
    ) + CONCISE_QC_RULE;
  const ask = async (maxEdge: number) =>
    checkSchema.parse(
      await requestMultiVisionJson(
        runtime,
        await Promise.all(inputs.map((url) => compactImage(url, maxEdge, job.workflow === "tryon" ? 94 : 82))),
        job.workflow === "pose"
          ? "你是严格的电商姿势与服装质检员。本次只有最后一张是待检结果，其他全是参考依据，不得评价三组结果。朝向、四肢和接触点必须匹配本张姿势参考；服装匹配本次模特底图。只判断可见证据，头脸在画外不得虚构脸型或发型差异。"
          : "你是严格的电商服装质检员。必须基于可见证据判断，不得因人物姿势或背景不同而误判。",
        prompt,
      ),
    );
  let parsed: z.infer<typeof checkSchema>;
  try {
    parsed = await ask(job.workflow === "tryon" ? 2048 : 1024);
  } catch (error) {
    if (!isTransientQcFailure(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 4000));
    parsed = await ask(job.workflow === "tryon" ? 1400 : 768);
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
  const status =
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
        : resolvePoseConsistencyStatus(parsed);
  return {
    status,
    score: Math.round(parsed.score),
    summary: parsed.summary,
    issues: parsed.issues,
    repairTargets: job.workflow === "tryon" ? parsed.repairTargets : undefined,
    checks: job.workflow === "recolor" ? recolorChecks : parsed.checks,
    checkedAt: new Date().toISOString(),
    model: runtime.model,
  };
}
