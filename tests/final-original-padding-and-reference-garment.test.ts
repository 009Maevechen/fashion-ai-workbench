import test from "node:test";
import assert from "node:assert/strict";
import type { Job, Project } from "../src/lib/db";
import {
  confirmedOriginalPoseImages,
  finalPackageIssues,
  originalColorImages,
} from "../src/lib/final-package";
import { posePrompt } from "../src/lib/ai/prompts/pose";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { buildTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";

const project = (patch: Record<string, unknown>) =>
  ({ assets: {}, targetColors: [], ...patch }) as unknown as Project;

test("原色姿势图只有2张时用已确认的换装图补成3张", () => {
  const p = project({ confirmedPoseImages: ["/p1.jpg", "/p2.jpg"], confirmedTryonImage: "/tryon.jpg" });
  assert.deepEqual(originalColorImages(p), ["/p1.jpg", "/p2.jpg", "/tryon.jpg"]);
  assert.deepEqual(confirmedOriginalPoseImages(p), ["/p1.jpg", "/p2.jpg"]);
});

test("已有3张时不再补位，换装图已在其中时不重复", () => {
  const full = project({ confirmedPoseImages: ["/p1.jpg", "/p2.jpg", "/p3.jpg"], confirmedTryonImage: "/tryon.jpg" });
  assert.deepEqual(originalColorImages(full), ["/p1.jpg", "/p2.jpg", "/p3.jpg"]);
  const dup = project({ confirmedPoseImages: ["/p1.jpg", "/tryon.jpg"], confirmedTryonImage: "/tryon.jpg" });
  assert.deepEqual(originalColorImages(dup), ["/p1.jpg", "/tryon.jpg"]);
});

test("没有任何姿势图或没有换装图时不补位", () => {
  assert.deepEqual(originalColorImages(project({ confirmedTryonImage: "/tryon.jpg" })), []);
  assert.deepEqual(originalColorImages(project({ confirmedPoseImages: ["/p1.jpg"] })), ["/p1.jpg"]);
});

test("独立上传的原色图同样可以补位", () => {
  const p = project({
    assets: { standaloneRecolorPoseImages: ["/s1.jpg", "/s2.jpg"] },
    confirmedTryonImage: "/tryon.jpg",
  });
  assert.deepEqual(originalColorImages(p), ["/s1.jpg", "/s2.jpg", "/tryon.jpg"]);
});

test("补位不能掩盖真实姿势图不足：只有1张时完成校验仍然提示", () => {
  const p = project({ confirmedPoseImages: ["/p1.jpg"], confirmedTryonImage: "/tryon.jpg" });
  assert.ok(finalPackageIssues(p).some((issue) => issue.includes("两张或三张姿势图")));
  const two = project({ confirmedPoseImages: ["/p1.jpg", "/p2.jpg"], confirmedTryonImage: "/tryon.jpg" });
  assert.ok(!finalPackageIssues(two).some((issue) => issue.includes("两张或三张姿势图")));
});

test("姿势生成提示词明确参考图人物的衣服和露肤范围都不是依据", () => {
  const prompt = posePrompt("自然站立", "上衣", "全身", false, true, "保持结构");
  assert.match(prompt, /姿势参考图里人物穿的衣服完全不是参考/);
  assert.match(prompt, /挂脖或吊带结构/);
  assert.match(prompt, /露肤范围/);
});

test("姿势质检会把混入参考图人物服装判为失败", () => {
  const p = { assets: { garmentImage: "/g.jpg" }, settings: { pose: {} } } as unknown as Project;
  const withRef = garmentConsistencyPrompt("pose", p, { sourceModelImage: "/model.jpg", slot: 1, poseReferenceImage: "/ref.jpg" } as Job);
  assert.match(withRef, /姿势参考图服装隔离/);
  assert.match(withRef, /silhouette=false/);
  const noRef = garmentConsistencyPrompt("pose", p, { sourceModelImage: "/model.jpg", slot: 1 } as Job);
  assert.doesNotMatch(noRef, /姿势参考图服装隔离/);
});

test("换装任务要求新服装形状只来自产品图，不被模特原衣的挂脖或肩带限制", () => {
  const task = buildTryOnEditTask({
    garmentRules: { protectedDetails: [], forbiddenChanges: [], riskWarnings: [], needsReview: [] },
    modelAnalysis: {
      version: "tryon-model-analysis-v2",
      sourceImage: "/m.jpg",
      personIdentity: "a",
      pose: "b",
      bodyProportions: "c",
      shotType: "d",
      composition: "e",
      cameraAngle: "f",
      background: "g",
      lighting: "h",
      skinTone: "i",
      hairstyle: "j",
      faceVisibility: "visible",
      garmentSide: "front",
      protectedSceneDetails: [],
      needsReview: [],
      analyzedAt: "2026-11-01T00:00:00.000Z",
      model: "m",
    },
  });
  const prompt = tryOnEditTaskPrompt(task);
  assert.match(prompt, /领口形状、肩带或袖子、肩宽、袖窿、门襟、下摆和覆盖范围只来自产品图/);
  assert.match(prompt, /把原服装整体替换为第2张产品图中的服装，新服装的形状和范围完全按产品图/);
  assert.match(prompt, /不得被原衣轮廓限制或影响/);
});
