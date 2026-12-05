import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posePrompt } from "../src/lib/ai/prompts/pose";
import { recolorPrompt } from "../src/lib/ai/prompts/recolor";
import { tryonPrompt } from "../src/lib/ai/prompts/tryon";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { buildTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";
import { GARMENT_NO_PHOTO_LIGHTING_RULE } from "../src/lib/ai/prompts/garment-one-to-one";
import type { Job, Project } from "../src/lib/db";

test("规则内容：不带入产品图的光影，但保留面料自身的材质光泽，明暗按本次画面重新生成", () => {
  for (const word of ["只参考服装本身，不参考产品图的光影", "窗格", "斜条", "阴影", "高光", "暗角", "偏色", "去掉阴影高光、校正偏色后的颜色", "不得把产品图的阴影当成花纹、条纹、拼接或深色色块", "材质光泽", "金属涂层", "按本次画面", "重新自然生成"])
    assert.ok(GARMENT_NO_PHOTO_LIGHTING_RULE.includes(word), word);
});

test("三种姿势、服装复色的提示词都带有这条规则", () => {
  assert.ok(posePrompt("自然站立", "上衣", "全身", false, true, "保持结构").includes(GARMENT_NO_PHOTO_LIGHTING_RULE));
  assert.ok(posePrompt("自然站立", "上衣", "全身", false, true, "保持结构", [{ image: "/g.jpg", role: "primary", label: "产品主图" }]).includes(GARMENT_NO_PHOTO_LIGHTING_RULE));
  assert.ok(recolorPrompt("上衣", "深咖啡色", "#432E28", [], "").includes(GARMENT_NO_PHOTO_LIGHTING_RULE));
});

test("服装换装的两条提示路径（结构化编辑任务、旧版长提示）都带有这条规则", () => {
  const task = buildTryOnEditTask({
    garmentRules: { protectedDetails: [], forbiddenChanges: [], riskWarnings: [], needsReview: [] },
    modelAnalysis: {
      version: "tryon-model-analysis-v2", sourceImage: "/m.jpg", personIdentity: "a", pose: "b",
      bodyProportions: "c", shotType: "d", composition: "e", cameraAngle: "f", background: "g",
      lighting: "h", skinTone: "i", hairstyle: "j", faceVisibility: "visible", garmentSide: "front",
      protectedSceneDetails: [], needsReview: [], analyzedAt: "2026-11-03T00:00:00.000Z", model: "m",
    },
  });
  assert.ok(tryOnEditTaskPrompt(task).includes(GARMENT_NO_PHOTO_LIGHTING_RULE));
  assert.ok(tryonPrompt("上衣", "黑色拉链外套", "保持细节").includes(GARMENT_NO_PHOTO_LIGHTING_RULE));
  assert.ok(tryonPrompt("上衣", "黑色拉链外套", "保持细节", false, [], task).includes(GARMENT_NO_PHOTO_LIGHTING_RULE));
});

test("质检不因“没有复制产品图的阴影高光”判不一致，但仍抓假条纹和偏色", () => {
  const project = { assets: { garmentImage: "/g.jpg" }, settings: { pose: {} }, targetColors: [] } as unknown as Project;
  for (const workflow of ["tryon", "pose"] as const) {
    const prompt = garmentConsistencyPrompt(workflow, project, { sourceModelImage: "/model.jpg", slot: 1 } as Job);
    assert.match(prompt, /光影不作为判定依据/);
    assert.match(prompt, /没有复制产品图的阴影和高光”不是不一致/);
    assert.match(prompt, /假条纹、假色块或明显偏色偏深，才算不一致/);
    assert.match(prompt, /材质光泽（哑光、亮面、金属涂层等）仍按材质严格核对/);
  }
});

test("服装细节识别不把拍摄光影记成服装纹理，旧识别结果因规则版本变化而作废", () => {
  const lock = readFileSync(new URL("../src/lib/ai/garment-detail-lock.ts", import.meta.url), "utf8");
  assert.match(lock, /窗格投下的斜条明暗、衣褶阴影、局部高光、暗角和整图偏色都是拍摄环境，不是服装本身/);
  assert.match(lock, /颜色按去掉阴影和高光后的固有色记录/);
  const lib = readFileSync(new URL("../src/lib/garment-detail-lock.ts", import.meta.url), "utf8");
  assert.match(lib, /GARMENT_DETAIL_RULES_VERSION = "rules-v7-visual-evidence-scope"/);
});

import { RECOLOR_COLOR_UNIFORMITY_RULE } from "../src/lib/ai/prompts/garment-one-to-one";

test("复色提示词要求同一种目标色整件衣服、所有姿势都是同一个色值，白色条纹保持白色",() => {
  for (const word of ["颜色必须均匀统一", "同一个色相、同一个饱和度、同一个明度", "领口罗纹", "袖口罗纹", "下摆罗纹", "不能身片偏黑、领口偏亮", "白色等另一种颜色的条纹必须保持原来的白色", "不能变成浅粉或浅灰", "所有图片颜色必须彼此一致", "逐部位自查"])
    assert.ok(RECOLOR_COLOR_UNIFORMITY_RULE.includes(word), word);
  assert.ok(recolorPrompt("上衣", "酒红色", "#6A1022", [], "").includes(RECOLOR_COLOR_UNIFORMITY_RULE));
});
