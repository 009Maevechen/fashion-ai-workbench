import test from "node:test";
import assert from "node:assert/strict";
import { posePrompt } from "../src/lib/ai/prompts/pose";
import { recolorPrompt } from "../src/lib/ai/prompts/recolor";
import { GARMENT_ONE_TO_ONE_RULE } from "../src/lib/ai/prompts/garment-one-to-one";

test("共用规则覆盖纽扣、纹理、面料，并允许单独规定的改色例外", () => {
  for (const word of ["纽扣", "纹理", "面料", "一比一", "不允许任何不同", "除本任务单独规定允许改变的颜色外"])
    assert.ok(GARMENT_ONE_TO_ONE_RULE.includes(word), word);
});

test("三种姿势提示词带有服装一比一复刻规则", () => {
  const withEvidence = posePrompt("自然站立", "上衣", "全身", false, true, "保持结构", [
    { image: "/g.jpg", role: "primary", label: "产品主图" },
  ]);
  const withoutEvidence = posePrompt("自然站立", "上衣", "全身", false, true, "保持结构");
  assert.ok(withEvidence.includes(GARMENT_ONE_TO_ONE_RULE));
  assert.ok(withoutEvidence.includes(GARMENT_ONE_TO_ONE_RULE));
});

test("服装复色提示词带有服装一比一复刻规则", () => {
  const prompt = recolorPrompt("上衣", "深咖啡色", "#432E28", [], "");
  assert.ok(prompt.includes(GARMENT_ONE_TO_ONE_RULE));
});

import { GARMENT_SCALE_CONSISTENCY_RULE } from "../src/lib/ai/prompts/garment-one-to-one";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { buildTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";
import type { Job, Project } from "../src/lib/db";

test("姿势和复色提示词要求每张图服装大小比例一致", () => {
  assert.match(GARMENT_SCALE_CONSISTENCY_RULE, /衣长、衣身宽度、肩宽/);
  assert.ok(posePrompt("自然站立", "上衣", "全身", false, true, "保持结构").includes(GARMENT_SCALE_CONSISTENCY_RULE));
  assert.ok(recolorPrompt("上衣", "深咖啡色", "#432E28", [], "").includes(GARMENT_SCALE_CONSISTENCY_RULE));
});

test("质检把服装明显变大变小判为失败，换装任务也要求大小比例一致", () => {
  const project = { assets: { garmentImage: "/g.jpg" }, settings: { pose: {} }, targetColors: [] } as unknown as Project;
  assert.match(garmentConsistencyPrompt("pose", project, { sourceModelImage: "/model.jpg", slot: 1 } as Job), /服装大小比例验收/);
  assert.doesNotMatch(garmentConsistencyPrompt("tryon", project, { sourceModelImage: "/model.jpg", slot: 1 } as Job), /服装大小比例验收/);
  const task = buildTryOnEditTask({
    garmentRules: { protectedDetails: [], forbiddenChanges: [], riskWarnings: [], needsReview: [] },
    modelAnalysis: {
      version: "tryon-model-analysis-v2", sourceImage: "/m.jpg", personIdentity: "a", pose: "b",
      bodyProportions: "c", shotType: "d", composition: "e", cameraAngle: "f", background: "g",
      lighting: "h", skinTone: "i", hairstyle: "j", faceVisibility: "visible", garmentSide: "front",
      protectedSceneDetails: [], needsReview: [], analyzedAt: "2026-11-01T00:00:00.000Z", model: "m",
    },
  });
  assert.match(tryOnEditTaskPrompt(task), /服装的实际大小和比例必须与产品图一致/);
});

import { GARMENT_PLACEMENT_ANCHOR_RULE } from "../src/lib/ai/prompts/garment-one-to-one";
import fs from "node:fs";

test("服装位置按身体部位锚定到第一张换装底图，套装里没有证据图的那一件也要对应", () => {
  assert.match(GARMENT_PLACEMENT_ANCHOR_RULE, /以第一张换装底图为准/);
  assert.match(GARMENT_PLACEMENT_ANCHOR_RULE, /裤脚落在脚踝上方多少、鞋面哪一处/);
  assert.match(GARMENT_PLACEMENT_ANCHOR_RULE, /没有单独证据图的那一件/);
  assert.match(GARMENT_PLACEMENT_ANCHOR_RULE, /裤脚在哪里，一律不是依据/);
});

test("姿势提示词把锚定规则放在靠前位置（紧跟姿势复刻），并在服装规则段再强调一次", () => {
  const prompt = posePrompt("自然站立", "裤装", "全身", false, true, "保持结构");
  const first = prompt.indexOf(GARMENT_PLACEMENT_ANCHOR_RULE);
  const last = prompt.lastIndexOf(GARMENT_PLACEMENT_ANCHOR_RULE);
  assert.ok(first > 0 && first < 1200, `anchor should be near the top, got ${first}`);
  assert.ok(last > first, "anchor should repeat in the garment section");
  assert.ok(prompt.indexOf("姿势复刻 · 本任务第一目标") < first);
});

test("复色提示词同样带有位置锚定", () => {
  assert.ok(recolorPrompt("上衣", "深咖啡色", "#432E28", [], "").includes(GARMENT_PLACEMENT_ANCHOR_RULE));
});

test("质检逐件按身体部位核对衣长和裤脚落点", () => {
  const project = { assets: { garmentImage: "/g.jpg" }, settings: { pose: {} }, targetColors: [] } as unknown as Project;
  const prompt = garmentConsistencyPrompt("pose", project, { sourceModelImage: "/model.jpg", slot: 1 } as Job);
  assert.match(prompt, /逐件按身体部位核对/);
  assert.match(prompt, /裤脚比基准图更长、更短或落点不同，必须 silhouette=false/);
  assert.match(prompt, /包括没有单独证据图的那一件（如裤子）/);
});

test("换装任务单要求按身体部位对应产品图，识别提示词要求套装每一件都写长度", () => {
  const task = buildTryOnEditTask({
    garmentRules: { protectedDetails: [], forbiddenChanges: [], riskWarnings: [], needsReview: [] },
    modelAnalysis: {
      version: "tryon-model-analysis-v2", sourceImage: "/m.jpg", personIdentity: "a", pose: "b",
      bodyProportions: "c", shotType: "d", composition: "e", cameraAngle: "f", background: "g",
      lighting: "h", skinTone: "i", hairstyle: "j", faceVisibility: "visible", garmentSide: "front",
      protectedSceneDetails: [], needsReview: [], analyzedAt: "2026-11-01T00:00:00.000Z", model: "m",
    },
  });
  assert.match(tryOnEditTaskPrompt(task), /按身体部位对应产品图/);
  const lock = fs.readFileSync(new URL("../src/lib/ai/garment-detail-lock.ts", import.meta.url), "utf8");
  assert.match(lock, /衣长和裤长必须用身体部位说明位置/);
  assert.match(lock, /上衣和下装的长度都要写，不能只写被框选的那一件/);
});
