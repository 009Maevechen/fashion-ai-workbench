import type { GarmentConsistencyCheck, Job, PoseReferenceAnalysis } from "./db";
import { POSE_INSTRUCTION_MAX_LENGTH } from "./pose-analysis-version";

export function poseTaskInstructions(
  references: string[],
  analyses: PoseReferenceAnalysis[],
  supplements: string[] = [],
) {
  return references.map((reference, index) => {
    const analysis = analyses.find((item) => item.referenceImage === reference);
    if (!analysis) throw new Error(`姿势${index + 1}缺少对应参考图的识别结果`);
    const supplement = supplements[index];
    // 重试/再次保存会带回上次完整描述，不能每次再嵌套一遍。
    if (supplement?.startsWith(analysis.instruction))
      return supplement.slice(0, POSE_INSTRUCTION_MAX_LENGTH);
    return [analysis.instruction, supplement]
      .filter((text, i, all) => text && all.indexOf(text) === i)
      .join("；补充说明（不能覆盖本张参考图）：")
      .slice(0, POSE_INSTRUCTION_MAX_LENGTH);
  });
}

/** 只读取当次输入，禁止用项目当前的产品图替换历史任务的依据。 */
export function poseConsistencyInputs(job: Job, output: string) {
  const source = job.sourceModelImage || job.inputImages?.[0];
  if (!source) throw new Error("找不到三姿势使用的模特底图，无法验收");
  // 直接试衣模式的人物来自姿势图，但服装仍必须匹配用户选定的商品模特图。
  const garmentModel = job.poseGarmentModelImage || source;
  const evidence = job.poseGarmentEvidence
    ? job.poseGarmentEvidence.map((item) => item.image)
    : (job.inputImages || []).filter(
        (image) => image !== source && image !== job.poseReferenceImage,
      );
  return [
    garmentModel,
    ...(source !== garmentModel && source !== job.poseReferenceImage ? [source] : []),
    ...evidence,
    ...(job.poseReferenceImage ? [job.poseReferenceImage] : []),
    output,
  ];
}

const requiredChecks = [
  "singleSourceGarment", "silhouette", "material", "texture", "construction",
  "details", "color", "buttons", "pockets", "stripesTrimStitching", "graphics",
  "necklineSleeveHem", "symmetry", "extraDesigns", "missingDesigns",
  "person", "composition", "poseView", "poseLimbs", "garmentFromModel",
] as const;

export function resolvePoseConsistencyStatus(value: {
  consistent: boolean;
  score: number;
  checks: NonNullable<GarmentConsistencyCheck["checks"]>;
}): GarmentConsistencyCheck["status"] {
  if (requiredChecks.some((key) => value.checks[key] === false)) return "failed";
  if (value.consistent && value.score >= 85 && requiredChecks.every((key) => value.checks[key] === true))
    return "passed";
  return "needs_review";
}
