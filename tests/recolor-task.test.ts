import test from "node:test";
import assert from "node:assert/strict";
import type { Job, Project, TargetColor } from "../src/lib/db";
import { buildRecolorTask, originalRecolorButtonSource, refreshRecolorPayload, resolveButtonPolicy } from "../src/lib/recolor-task";
import { currentRecolorEditInstruction, currentRecolorPrompt, currentRecolorQcPrompt } from "../src/lib/ai/prompts/recolor-task";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { unifyRegionsToMainColor } from "../src/lib/color-sets";
import { resolveRecolorConsistencyStatus } from "../src/lib/recolor-structure";
import { RECOLOR_REGION_ANALYSIS_VERSION } from "../src/lib/recolor-region-evidence";

const color: TargetColor = {
  id: "gray", name: "深灰色", status: "ready", userConfirmedName: "深灰色", userConfirmedHex: "#4E3B45", hex: "#4E3B45",
  colorSelectionMode: "uniform_override", colorMap: { mainBody: "#4E3B45", buttons: "#4E3B45", 纽扣: "深棕色" },
  colorRegions: [{ part: "纽扣", colorName: "深灰色", hex: "#4E3B45", confidence: 0.93 }],
  designDetails: ["中央门襟设计，5颗深棕色纽扣纵向排列", "整体为统一浅粉色", "纽扣为深棕色"],
  materialFeatures: "浅粉色面料，深棕色扣子",
};
const project = () => ({ targetColors: [structuredClone(color)] }) as Project;

test("实际故障回归：纽扣在颜色清单里、保护区里，同时有旧浅粉说明，新任务只保留当前面料目标", () => {
  const original = structuredClone(color);
  const task = buildRecolorTask(color, "整套服装");
  assert.deepEqual(task.buttons, { mode: "preserve" });
  assert.deepEqual(task.colorMap, { mainBody: "#4E3B45" });
  const prompt = currentRecolorPrompt(task, 5);
  assert.match(prompt, /纽扣不在改色清单/);
  assert.match(prompt, /颜色、材质、光泽、形状、大小、数量与位置/);
  assert.doesNotMatch(prompt, /深棕|浅粉|纽扣=深灰|buttons=/);
  assert.deepEqual(color, original, "历史识别记录没有被删除或改写");
});

test("已核实的人工纯色使用底图和色号，含蕾丝的色款仍提供参考图", () => {
  const cropImage = "/api/files/current-color.jpg";
  const single: TargetColor = { ...color, cropImage, recolorRoundId: "current", isUniformColor: true,
    referenceRegionAnalysis: { version: RECOLOR_REGION_ANALYSIS_VERSION, image: cropImage, signature: "current", analyzedAt: "2026-12-03",
      profile: { primaryHex: "#4E3B45", referenceEvidence: { targetIsolation: "separable", fabricColors: "uniform", observations: [] } } } };
  const task = buildRecolorTask(single, "上衣");
  assert.deepEqual(task.referenceImages, []);
  assert.deepEqual(task.colorMap, { mainBody: "#4E3B45" });
  assert.match(currentRecolorPrompt(task), /#4E3B45/);
  assert.deepEqual(buildRecolorTask({ ...single, referenceRegionAnalysis: undefined }, "上衣").referenceImages, [cropImage]);
  const mapped: TargetColor = { ...single, isUniformColor: false, referenceRegionAnalysis: { ...single.referenceRegionAnalysis!,
    profile: { primaryHex: "#4E3B45", referenceEvidence: { targetIsolation: "separable", fabricColors: "mapped", observations: [] },
      trimColors: [{ part: "白色蕾丝", colorName: "白色", hex: "#FFFFFF" }] } } };
  const lace = buildRecolorTask(mapped, "上衣");
  assert.deepEqual(lace.referenceImages, [cropImage]);
  assert.equal(lace.colorMap["白色蕾丝"], "#FFFFFF");
});

for (const part of ["纽扣", "扣子", "buttons", "button", "五金", "拉链"]) test(`主色统一不染配件：${part}`, () => {
  const regions = unifyRegionsToMainColor([{ part, colorName: "旧红", hex: "#8B2F3A" }, { part: "领口", colorName: "旧红", hex: "#8B2F3A" }], "新红", "#6A1022", "#8B2F3A");
  assert.equal(regions[0].hex, "#8B2F3A");
  assert.equal(regions[1].hex, "#6A1022");
});

test("只有主动开启并填写目标色才能改纽扣；关闭后旧目标失效", () => {
  assert.deepEqual(resolveButtonPolicy({ enabled: false, hex: "#000000" }), { mode: "preserve" });
  assert.throws(() => resolveButtonPolicy({ enabled: true }), /指定本次纽扣目标颜色/);
  assert.throws(() => resolveButtonPolicy({ enabled: true, hex: "brown" }));
  const task = buildRecolorTask({ ...color, buttonColorChange: { enabled: true, hex: "#c8a06a", colorName: "金色" } }, "上衣");
  assert.deepEqual(task.buttons, { mode: "change", hex: "#C8A06A", colorName: "金色" });
  for (const prompt of [currentRecolorPrompt(task), currentRecolorQcPrompt({ recolorTask: task } as Job)]) {
    assert.match(prompt, /#C8A06A/);
    assert.doesNotMatch(prompt, /纽扣不在改色清单|深棕|浅粉/);
  }
});

for (const action of ["整批", "单张重试", "以此张为准"]) test(`${action}重建同一当前清单，不重放旧payload`, () => {
  const p = project();
  const payload = refreshRecolorPayload({ targetColorId: "gray", garmentArea: "整套服装", slot: action === "单张重试" ? 2 : undefined, approvedResultImage: action === "以此张为准" ? "/api/files/result.jpg" : undefined, variantColorRegions: color.colorRegions, variantDesignDetails: color.designDetails, variantMaterialFeatures: color.materialFeatures, variantPartOverrides: [{ part: "button", hex: "#000000" }], recolorTask: { buttons: { mode: "change", hex: "#000000" } } }, p);
  assert.deepEqual(payload.recolorTask.buttons, { mode: "preserve" });
  assert.doesNotMatch(JSON.stringify(payload), /深棕|浅粉|variant|#000000/);
  const before = JSON.stringify(payload.recolorTask);
  p.targetColors![0].userConfirmedHex = "#FFFFFF";
  p.targetColors![0].buttonColorChange = { enabled: true, hex: "#000000" };
  assert.equal(JSON.stringify(payload.recolorTask), before, "排队后快照不受项目后来改色影响");
  const qc = garmentConsistencyPrompt("recolor", p, { recolorTask: payload.recolorTask } as Job);
  assert.match(qc, /纽扣不在改色清单/);
  assert.doesNotMatch(qc, /#FFFFFF|#000000/);
});

test("局部换色仍只改列出面料，AI旧纽扣清单不能打开纽扣改色", () => {
  const base: TargetColor = { ...color, partRecolor: { enabled: true, parts: [{ part: "stripe", colorName: "绿色", hex: "#11AA22", confidence: 1, source: "manual" }, { part: "button", colorName: "黑色", hex: "#000000", confidence: 1, source: "ai" }] } };
  const task = buildRecolorTask(base, "上衣");
  assert.equal(task.partOnly, true);
  assert.deepEqual(task.parts.map((p) => p.part), ["stripe"]);
  assert.doesNotMatch(currentRecolorPrompt(task), /#000000/);
  assert.throws(() => buildRecolorTask({ ...base, partRecolor: { enabled: true, parts: [base.partRecolor!.parts[1]] } }, "上衣"), /只包含纽扣/);
});

test("纽扣不一致即使99分也不能质检通过", () => {
  assert.equal(resolveRecolorConsistencyStatus({ consistent: true, score: 99, checks: { silhouette: true, construction: true, colorMapping: true, regionIsolation: true, person: true, composition: true, cleanliness: true, toneIntegrity: true, artifactFree: true, buttons: false } }), "failed");
});

test("连续修改追溯最初底图，旧结果的错误纽扣不能成为新的原色", () => {
  const jobs = [
    { workflow: "recolor", inputImages: ["original.jpg"], sourceModelImage: "original.jpg", outputImages: ["wrong-buttons.jpg"] },
    { workflow: "recolor", inputImages: ["wrong-buttons.jpg"], sourceModelImage: "wrong-buttons.jpg", outputImages: ["second-edit.jpg"] },
  ] as Job[];
  assert.equal(originalRecolorButtonSource(jobs, "second-edit.jpg"), "original.jpg");
  assert.equal(originalRecolorButtonSource([], "original.jpg"), "original.jpg");
  assert.throws(() => originalRecolorButtonSource([{ workflow: "recolor", inputImages: ["loop"], outputImages: ["loop"] }] as Job[], "loop"), /循环/);
  const task = buildRecolorTask(color, "整套服装");
  const prompt = currentRecolorQcPrompt({ recolorTask: task, sourceModelImage: "second-edit.jpg", recolorButtonSourceImage: "original.jpg" } as Job);
  assert.match(prompt, /第2张是追溯最初姿势底图的纽扣专用依据/);
  assert.match(prompt, /全部保持第2张底图原样/);
});

test("专用编辑模型也使用同一局部清单，不混入整件改色命令", () => {
  const task = buildRecolorTask({ ...color, partRecolor: { enabled: true, parts: [{ part: "stripe", location: "第二条", colorName: "绿", hex: "#11AA22", source: "manual", confidence: 1 }] } }, "上衣");
  const instruction = currentRecolorEditInstruction(task);
  assert.match(instruction, /keep all unlisted fabric and body color unchanged/);
  assert.match(instruction, /original color, material, sheen/);
  assert.doesNotMatch(instruction, /#4E3B45|深棕|浅粉/);
});
