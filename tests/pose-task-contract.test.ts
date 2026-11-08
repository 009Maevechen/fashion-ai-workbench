import test from "node:test";
import assert from "node:assert/strict";
import type { GarmentConsistencyCheck, Job, PoseReferenceAnalysis, Project } from "../src/lib/db";
import { poseConsistencyInputs, poseTaskInstructions, resolvePoseConsistencyStatus } from "../src/lib/pose-task-contract";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { posePrompt } from "../src/lib/ai/prompts/pose";

const analysis = (referenceImage: string, garmentSide: PoseReferenceAnalysis["garmentSide"]) => ({
  referenceImage, garmentSide, instruction: `${referenceImage}：${garmentSide}`,
  shotType: "下半身", poseDescription: "手扶后腰", framingDescription: "裁掉头部", compositionDescription: "居中",
}) as PoseReferenceAnalysis;

test("三槽位按实际参考图绑定描述，换顺序仍逐张对应正背侧面", () => {
  const analyses = [analysis("back", "back"), analysis("front", "front"), analysis("side", "side")];
  assert.deepEqual(poseTaskInstructions(["side", "back", "front"], analyses), ["side：side", "back：back", "front：front"]);
  assert.throws(() => poseTaskInstructions(["new"], analyses), /缺少对应参考图/);
  const withSupplement = poseTaskInstructions(["back"], analyses, ["保持手扶后腰"]);
  assert.deepEqual(poseTaskInstructions(["back"], analyses, withSupplement), withSupplement);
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
