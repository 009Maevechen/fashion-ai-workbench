import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { ProductProfile } from "../src/lib/db";
import { buildProductProtectionPrompt, stripFitTightnessClaims } from "../src/lib/product-structure";
import { buildTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";

const profile = {
  reviewStatus: "confirmed",
  attributes: { fit: "修身贴身", neckline: "V领", garmentLength: "短款" },
  protectionItems: ["保持领口", "修身贴身的整体版型", "驼色面料的光滑平整质感"],
  detailDescription: "驼色马甲。整体修身贴身。前中4颗花朵扣。",
} as unknown as ProductProfile;

test("AI 根据穿着照写的修身/贴身不再进入提示词，其他商品信息保留", () => {
  const prompt = buildProductProtectionPrompt("上衣", profile);
  assert.doesNotMatch(prompt, /修身|贴身/);
  assert.match(prompt, /领型：V领/);
  assert.match(prompt, /衣长：短款/);
  assert.match(prompt, /保持领口/);
  assert.match(prompt, /驼色面料的光滑平整质感/);
  assert.match(prompt, /前中4颗花朵扣/);
});

test("没有松紧断言的资料保持原样，也不改动原始数据", () => {
  const plain = { attributes: { fit: "直筒宽松", neckline: "圆领" }, protectionItems: ["保持领口"] } as unknown as ProductProfile;
  assert.match(buildProductProtectionPrompt("上衣", plain), /版型：直筒宽松/);
  const copy = structuredClone(profile);
  stripFitTightnessClaims(profile);
  assert.deepEqual(profile, copy);
  assert.equal(stripFitTightnessClaims(undefined), undefined);
});

test("识别提示词要求按剪裁判断版型，不能因模特身材或穿着显得合身就写修身", () => {
  const source = fs.readFileSync(new URL("../src/lib/ai/product-analysis.ts", import.meta.url), "utf8");
  assert.match(source, /版型（fit）只按服装自身的剪裁判断/);
  assert.match(source, /不能据此写“修身\/贴身\/紧身”/);
});

test("换装任务单说明模特身材纤细不代表衣服修身", () => {
  const task = buildTryOnEditTask({
    garmentRules: { protectedDetails: [], forbiddenChanges: [], riskWarnings: [], needsReview: [] },
    modelAnalysis: {
      version: "tryon-model-analysis-v2", sourceImage: "/m.jpg", personIdentity: "a", pose: "b",
      bodyProportions: "纤细身材，腰部纤细", shotType: "d", composition: "e", cameraAngle: "f", background: "g",
      lighting: "h", skinTone: "i", hairstyle: "j", faceVisibility: "visible", garmentSide: "front",
      protectedSceneDetails: [], needsReview: [], analyzedAt: "2026-11-01T00:00:00.000Z", model: "m",
    },
  });
  assert.match(tryOnEditTaskPrompt(task), /模特纤细不等于衣服修身，衣服的松量和垂坠按产品图/);
});
