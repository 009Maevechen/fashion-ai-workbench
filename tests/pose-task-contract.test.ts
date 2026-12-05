import test from "node:test";
import assert from "node:assert/strict";
import type { GarmentConsistencyCheck, Job, PoseReferenceAnalysis, Project } from "../src/lib/db";
import { assertDistinctPoseReferences, manualPoseSupplement, poseConsistencyInputs, poseConsistencyJobPatch, poseTaskInstructions, resolvePoseConsistencyStatus, POSE_QUALITY_REGRESSION_MESSAGE } from "../src/lib/pose-task-contract";
import { correctionToneIssues } from "../src/lib/correction-quality";
import { NEUTRAL_POSE_INSTRUCTION } from "../src/lib/pose-reference-refresh";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { posePrompt } from "../src/lib/ai/prompts/pose";

const analysis = (referenceImage: string, garmentSide: PoseReferenceAnalysis["garmentSide"]) => ({
  referenceImage, garmentSide, instruction: `${referenceImage}：${garmentSide}`,
  shotType: "下半身", poseDescription: "手扶后腰", framingDescription: "裁掉头部", compositionDescription: "居中",
}) as PoseReferenceAnalysis;

test("三张同图会被拦，同一图之外的单张重试仍可继续", () => {
  assert.doesNotThrow(() => assertDistinctPoseReferences(["wide", "step", "crossed"]));
  assert.throws(() => assertDistinctPoseReferences(["same", "same", "crossed"]), /姿势 01 和 02 使用了同一张/);
  assert.throws(() => assertDistinctPoseReferences(["same", "same", "crossed"], 2), /姿势 01 和 02/);
  assert.doesNotThrow(() => assertDistinctPoseReferences(["same", "same", "crossed"], 3));
  assert.equal(manualPoseSupplement(NEUTRAL_POSE_INSTRUCTION), undefined, "换参考图后的通用语不能盖掉新识别动作");
});

test("三槽位按实际参考图绑定描述，换顺序仍逐张对应正背侧面", () => {
  const analyses = [analysis("back", "back"), analysis("front", "front"), analysis("side", "side")];
  assert.deepEqual(poseTaskInstructions(["side", "back", "front"], analyses), ["side：side", "back：back", "front：front"]);
  assert.throws(() => poseTaskInstructions(["new"], analyses), /缺少对应参考图/);
  const withSupplement = poseTaskInstructions(["back"], analyses, ["保持手扶后腰"]);
  assert.deepEqual(poseTaskInstructions(["back"], analyses, withSupplement), withSupplement);
});

test("参考场景模式保持同一槽的场景和动作，服装和身份仍按已确认底图", () => {
  const prompt = posePrompt("背身蹲姿", "上衣", "全身", false, true, "", true, "", "back", false, undefined, "reference");
  assert.match(prompt, /背景、光线和场景布局以最后一张姿势参考图为准/);
  assert.match(prompt, /第一张只提供已确认人物、服装和穿搭/);
  assert.doesNotMatch(prompt, /严格保持已确认换装图背景|背景内容仍以人物底图为准|肤色、场景/);
  const job = { inputImages: ["model", "product", "gym"], sourceModelImage: "model", poseReferenceImage: "gym", poseSceneSource: "reference", outputImages: ["result"] } as Job;
  const qc = garmentConsistencyPrompt("pose", { settings: {}, assets: {} } as Project, job);
  assert.deepEqual(poseConsistencyInputs(job, "result", false), ["model", "product", "result"]);
  assert.match(qc, /第2张仅为同款服装补充证据。第3张是唯一待检结果/);
  assert.doesNotMatch(qc, /"poseScene"|"poseLimbs"/);
});

test("重新识别后丢弃历史自动姿势文本，仅保留明确的人工补充说明", () => {
  const separator = "；补充说明（不能覆盖本张参考图）：";
  const previousOrientationFirst = "朝向：front；依据：双脚并排；四肢与接触点：双腿直立；姿势：站立；景别与镜头：平视；构图：居中";
  const previousLimbsFirst = "四肢与接触点：双腿直立；朝向：front；依据：双脚并排；姿势：站立；景别与镜头：平视；构图：居中";
  const current = { ...analysis("ref", "front"), instruction: "四肢与接触点：两腿前后交叉；朝向：side；依据：骨盆明显转向；姿势：迈步；景别与镜头：俯视；构图：居中" };
  const resolve = (stored: string) => poseTaskInstructions(["ref"], [current], [stored])[0];
  assert.equal(resolve(previousOrientationFirst), current.instruction);
  assert.equal(resolve(previousLimbsFirst), current.instruction);
  const manual = "手指自然放松";
  const expected = `${current.instruction}${separator}${manual}`;
  assert.equal(resolve(`${previousOrientationFirst}${separator}${manual}`), expected);
  assert.equal(resolve(expected), expected);
  assert.equal(resolve(manual), expected);
  const manualWithHeading = "四肢与接触点：手扶后腰";
  assert.equal(resolve(manualWithHeading), `${current.instruction}${separator}${manualWithHeading}`);
});

test("质检严格使用当次图片和朝向快照，后续更换产品和识别不会覆盖旧任务", () => {
  const job = {
    sourceModelImage: "confirmed-model", inputImages: ["confirmed-model", "old-crop", "old-board", "back"],
    poseReferenceImage: "back", poseReferenceAnalysis: analysis("back", "back"),
    poseGarmentEvidence: [
      { image: "old-crop", role: "primary", label: "本次产品" },
      { image: "old-board", role: "detail", label: "本次花边" },
    ],
  } as Job;
  const project = {
    assets: { garmentImage: "new-product" },
    settings: { pose: { referenceAnalyses: [analysis("back", "front")] } },
    profile: { attributes: { fabric: "后来修改的新款面料" } },
  } as Project;
  assert.deepEqual(poseConsistencyInputs(job, "result"), ["confirmed-model", "old-crop", "old-board", "back", "result"]);
  const prompt = garmentConsistencyPrompt("pose", project, job);
  assert.match(prompt, /背面姿势验收/);
  assert.match(prompt, /第4张是唯一姿势参考图/);
  assert.match(prompt, /第5张是唯一待检结果/);
  assert.doesNotMatch(prompt, /后来修改的新款面料|new-product/);
  assert.match(prompt, /裁掉的头脸、发型、脚部不参与身份差异判断/);
  assert.match(prompt, /圆齿\/波浪轮廓/);
});

test("旧任务没有新快照时也从实际输入恢复服装证据，不读新项目图片", () => {
  const job = { inputImages: ["model", "crop", "full", "ref"], poseReferenceImage: "ref" } as Job;
  assert.deepEqual(poseConsistencyInputs(job, "output"), ["model", "crop", "full", "ref", "output"]);
});

test("直接试衣路径也单独核对商品模特图里的服装，不拿黑色姿势裤作为服装标准", () => {
  const job = {
    poseGarmentModelImage: "burgundy-model", sourceModelImage: "black-pose",
    inputImages: ["black-pose", "product"], poseReferenceImage: "black-pose",
    poseGarmentEvidence: [{ image: "product", role: "primary", label: "产品" }],
  } as Job;
  assert.deepEqual(poseConsistencyInputs(job, "output"), ["burgundy-model", "product", "black-pose", "output"]);
  const prompt = garmentConsistencyPrompt("pose", { settings: {}, assets: {} } as Project, job);
  assert.match(prompt, /第1张是本次商品模特图，锁定已确认服装/);
  assert.match(prompt, /第3张是人物身份基准图/);
  assert.match(prompt, /第4张是唯一待检结果/);
});

const allChecks = Object.fromEntries([
  "singleSourceGarment", "silhouette", "material", "texture", "construction", "details", "color",
  "buttons", "pockets", "stripesTrimStitching", "graphics", "necklineSleeveHem", "symmetry",
  "extraDesigns", "missingDesigns", "person", "composition", "poseView", "poseLimbs", "garmentFromModel",
].map((key) => [key, true])) as NonNullable<GarmentConsistencyCheck["checks"]>;

test("总分再高也不能抵消朝向、四肢或服装细节错误，缺少朝向检查不能通过", () => {
  for (const key of Object.keys(allChecks)) {
    assert.equal(resolvePoseConsistencyStatus({ consistent: true, score: 99, checks: { ...allChecks, [key]: false } }), "failed", key);
  }
  assert.equal(resolvePoseConsistencyStatus({ consistent: true, score: 99, checks: { ...allChecks, poseView: undefined } }), "needs_review");
  assert.equal(resolvePoseConsistencyStatus({ consistent: true, score: 99, checks: allChecks }), "passed");
});

test("指定参考场景时，沿用底图背景明确失败，缺少场景分项需要复核", () => {
  const base = { consistent: true, score: 98, checks: allChecks };
  assert.equal(resolvePoseConsistencyStatus(base, true), "needs_review");
  assert.equal(resolvePoseConsistencyStatus({ ...base, checks: { ...allChecks, poseScene: false } }, true), "failed");
  assert.equal(resolvePoseConsistencyStatus({ ...base, checks: { ...allChecks, poseScene: true } }, true), "passed");
  assert.equal(resolvePoseConsistencyStatus(base), "passed", "旧任务按其原采景规则复检");
});

const pendingPoseJob = {
  workflow: "pose", status: "generating", requestStatus: "generating", phase: "validating",
  qcStatus: "PASS", outputImages: ["saved-pose"],
} as Job;
const poseCheckPassed = {
  status: "passed", score: 95, summary: "服装一致", issues: [], checkedAt: "2026-12-04T00:00:00Z",
  poseAnatomy: { status: "passed", issues: [] },
} satisfies GarmentConsistencyCheck;

test("腿部未跟随时即使服装质检 95 分也完成为需要重做，保留具体原因", () => {
  const issue = "参考图双腿交叉，结果双腿并排站立";
  const result = poseConsistencyJobPatch(pendingPoseJob, {
    ...poseCheckPassed, poseAnatomy: { status: "failed", issues: [issue] },
  });
  assert.equal(result.status, "needs_redo");
  assert.equal(result.requestStatus, "needs_redo");
  assert.equal(result.phase, "success");
  assert.equal(result.qcStatus, "FAIL");
  assert.equal(result.qualityIssues?.length, 1);
  assert.ok(result.errorMessage?.includes(issue));
  assert.equal(result.outputImages, undefined);
});

test("只有严格姿势验收后，已保存待质检候选才从生成中转为成功", () => {
  const passed = poseConsistencyJobPatch(pendingPoseJob, poseCheckPassed);
  assert.equal(passed.status, "success");
  assert.equal(passed.requestStatus, "success");
  assert.equal(passed.phase, "success");
  assert.equal(passed.qcStatus, "PASS");

  const missing = poseConsistencyJobPatch(pendingPoseJob, { ...poseCheckPassed, poseAnatomy: undefined });
  assert.equal(missing.status, "needs_review");
  assert.equal(missing.requestStatus, "needs_review");
  assert.equal(missing.qcStatus, "NEEDS_REVIEW");
  assert.match(missing.qualityIssues?.[0] || "", /证据不足/);
});

test("姿势复检通过仍保留图片本身的重做项或待审核项", () => {
  const localFailureJob = {
    ...pendingPoseJob, status: "needs_redo", requestStatus: "needs_redo", qcStatus: "FAIL",
    errorMessage: "生成结果清晰度不足", qualityIssues: ["生成结果清晰度不足"],
  } satisfies Job;
  const afterPass = poseConsistencyJobPatch(localFailureJob, poseCheckPassed);
  assert.equal(afterPass.status, "needs_redo");
  assert.equal(afterPass.qcStatus, "FAIL");
  assert.equal(afterPass.errorMessage, localFailureJob.errorMessage);
  assert.deepEqual(afterPass.qualityIssues, localFailureJob.qualityIssues);

  const localReviewJob = { ...pendingPoseJob, qcStatus: "NEEDS_REVIEW", qualityIssues: ["图片边缘平均颜色变化较大"] } satisfies Job;
  const localReview = poseConsistencyJobPatch(localReviewJob, poseCheckPassed);
  assert.equal(localReview.status, "needs_review");
  assert.equal(localReview.qcStatus, "NEEDS_REVIEW");
  assert.deepEqual(localReview.qualityIssues, localReviewJob.qualityIssues);
});

test("参考场景复检可以去掉旧整图色调误报，继续保留清晰度检查", () => {
  const tone = { baselineSaturation: 38.7, outputSaturation: 25.9 };
  const warnings = correctionToneIssues(tone);
  assert.equal(warnings.length, 1);
  const job = {
    ...pendingPoseJob, poseSceneSource: "reference", status: "needs_redo", qcStatus: "FAIL",
    errorMessage: POSE_QUALITY_REGRESSION_MESSAGE, qualityIssues: warnings,
    correctionQualityCheck: {
      ...tone, passed: false, issues: warnings,
      baselineWidth: 1536, baselineHeight: 2048, outputWidth: 1536, outputHeight: 2048,
      baselineSharpness: 7104, outputSharpness: 7618,
    },
  } as Job;
  const after = poseConsistencyJobPatch(job, poseCheckPassed);
  assert.equal(after.status, "success");
  assert.equal(after.correctionQualityCheck?.passed, true);
  assert.equal(after.errorMessage, undefined);
  const failure = "生成结果存在明显模糊或涂抹感";
  const blur = poseConsistencyJobPatch({
    ...job, qualityIssues: [...warnings, failure],
    correctionQualityCheck: { ...job.correctionQualityCheck!, issues: [...warnings, failure] },
  }, poseCheckPassed);
  assert.equal(blur.status, "needs_redo");
  assert.deepEqual(blur.qualityIssues, [failure]);
});

test("重新验收通过后清除旧姿势误判的警告与错误", () => {
  const failed = poseConsistencyJobPatch(pendingPoseJob, {
    ...poseCheckPassed, status: "failed", poseAnatomy: { status: "failed", issues: ["脚的位置不同"] },
  });
  const rechecked = poseConsistencyJobPatch({ ...pendingPoseJob, ...failed }, poseCheckPassed);
  assert.equal(rechecked.status, "success");
  assert.equal(rechecked.errorMessage, undefined);
  assert.equal(rechecked.qualityIssues, undefined);
});

test("同一张姿势图复检证据不足时保留已经明确发现的动作错误", () => {
  const knownFailure = poseConsistencyJobPatch(pendingPoseJob, {
    ...poseCheckPassed, status: "failed", poseAnatomy: { status: "failed", issues: ["双脚落点明显不同"] },
  });
  const rechecked = poseConsistencyJobPatch({ ...pendingPoseJob, ...knownFailure }, {
    ...poseCheckPassed, status: "needs_review", poseAnatomy: { status: "needs_review", issues: ["未返回脚部证据"] },
  });
  assert.equal(rechecked.status, "needs_redo");
  assert.equal(rechecked.consistencyCheck?.poseAnatomy?.status, "failed");
  assert.match(rechecked.errorMessage || "", /双脚落点明显不同/);
});

test("每张提示词分别锁正背侧面，服装花边和裤型以模特图为依据", () => {
  for (const [side, mark] of [["front", "本张正面姿势锁定"], ["back", "本张姿势参考图展示服装背面"], ["side", "本张侧面姿势锁定"]] as const) {
    const prompt = posePrompt("动作描述", "裤装", "下半身", false, true, "", true, "", side);
    assert.ok(prompt.includes(mark));
    assert.match(prompt, /槽位编号不代表固定朝向/);
    assert.match(prompt, /不能把后勾腿画成前抬膝/);
    assert.match(prompt, /在三种姿势下都必须与已确认模特图严格一致/);
    assert.match(prompt, /不能简化成直线白条/);
    assert.doesNotMatch(prompt, /服装外观的唯一真值和最高优先级依据|产品服装原图是服装的唯一权威来源/);
  }
});
