import assert from "node:assert/strict";
import test from "node:test";
import type { GarmentDetailLock, ProductProfile, Project, Job } from "../src/lib/db";
import { GARMENT_DETAIL_FIELD_KEYS, garmentDetailSourceSignature } from "../src/lib/garment-detail-lock";
import { applyConfirmedButtonCount, assertConfirmedButtonCount, auditConfirmedButtonCount, getConfirmedButtonCount } from "../src/lib/garment-button-count";
import { buildProductProtectionPrompt } from "../src/lib/product-structure";
import { buildGarmentProtectionRules, buildTryOnEditTask, tryOnEditTaskPrompt, type ModelReferenceAnalysis } from "../src/lib/tryon-edit-pipeline";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { correctionActionsFromRequest, lockForCorrection } from "../src/lib/correction-actions";

function profile(count = "5", manual = true): ProductProfile {
  return { reviewStatus: "confirmed", tags: [], attributes: { buttonCount: count }, manualAttributeKeys: manual ? ["buttonCount"] : [] };
}
function lock(): GarmentDetailLock {
  const fields = Object.fromEntries(GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, {
    value: "无", confidence: 0.95, visibility: "not_applicable", sourceRoles: ["garment_primary"],
  }])) as GarmentDetailLock["fields"];
  fields.buttonCount = { value: "6", confidence: 0.99, visibility: "visible", sourceRoles: ["garment_primary"] };
  fields.buttonPosition = { value: "前门襟竖排6颗，从领下至下摆均匀分布", confidence: 0.95, visibility: "visible", sourceRoles: ["front"] };
  fields.buttonShape = { value: "异形扣，直径约3cm", confidence: 0.95, visibility: "visible", sourceRoles: ["buttons"] };
  return { version: "garment-detail-lock-v2", status: "locked", fields, sourceImage: "/api/files/main.jpg", sourceSignature: "old", productType: "套装",
    protectedDetails: ["门襟6颗纽扣均匀竖排", "背面完整覆盖，翻折领片"], detailReferences: [
      { role: "front", label: "产品正面图", image: "/api/files/front.jpg", priority: 100, note: "门襟正中单排6粒纽扣；下摆左右各有尖角" },
      { role: "buttons", label: "纽扣特写", image: "/api/files/buttons.jpg", priority: 90, note: "5颗圆形纽扣；表面凹凸；直径约3cm" },
    ], issues: [], lockedAt: "" };
}
const model = { protectedSceneDetails: [], needsReview: [] } as unknown as ModelReferenceAnalysis;

test("只有人工标记的单个总数才生效，不把 AI 的6当人工事实；非法输入阻止提交", () => {
  assert.equal(getConfirmedButtonCount(profile("6", false)), undefined);
  for (const [input, expected] of [["5", 5], ["五颗", 5], ["十颗纽扣", 10], ["0", 0]] as const)
    assert.equal(assertConfirmedButtonCount(profile(input)), expected);
  for (const value of ["其他", "5或6", "左右各3颗", "", "-1", "1.5"])
    assert.throws(() => assertConfirmedButtonCount(profile(value)), /总数格式不明确.*未提交生图/);
});

test("复现真实故障：人工5、旧锁6、旧资料7，最终生图指令只有人工5", () => {
  const original = lock(), copy = structuredClone(original), p = profile();
  const fixed = applyConfirmedButtonCount(original, p);
  const task = buildTryOnEditTask({ garmentRules: buildGarmentProtectionRules(fixed), modelAnalysis: model });
  const prompt = tryOnEditTaskPrompt(task) + buildProductProtectionPrompt("套装", {
    ...p, detailDescription: "前胸7颗纽扣。翻领无袖马甲。", protectionItems: ["7颗纽扣纵向排列", "无袖袖窿线条"],
  }, undefined, fixed);
  assert.equal(task.confirmedButtonCount, 5);
  assert.match(prompt, /人工确认整件纽扣总数：5颗/);
  assert.match(prompt, /扣子数量：5/);
  assert.doesNotMatch(prompt, /[67六七]\s*[颗粒枚个]|扣子数量：[67]/);
  for (const text of ["下摆左右各有尖角", "表面凹凸", "直径约3cm", "翻领无袖马甲", "背面完整覆盖"])
    assert.ok(prompt.includes(text), text);
  assert.deepEqual(original, copy);
  assert.deepEqual(applyConfirmedButtonCount(fixed, p), fixed);
});

test("不把所有商品写死成5：0、3、8各自锁定，未人工确认的旧项目保持原行为", () => {
  for (const count of [0, 3, 8]) {
    const fixed = applyConfirmedButtonCount(lock(), profile(String(count)));
    const task = buildTryOnEditTask({ garmentRules: buildGarmentProtectionRules(fixed), modelAnalysis: model });
    assert.equal(task.confirmedButtonCount, count);
    assert.equal(fixed.fields.buttonCount.value, String(count));
  }
  const original = lock();
  assert.equal(applyConfirmedButtonCount(original, profile("6", false)), original);
});

test("修改人工总数使识别缓存失效，不能继续复用旧锁", () => {
  const project = { productType: "套装", assets: {}, profile: profile("5") } as unknown as Project;
  const before = garmentDetailSourceSignature(project, "/api/files/main.jpg");
  project.profile = profile("6");
  assert.notEqual(garmentDetailSourceSignature(project, "/api/files/main.jpg"), before);
});

test("质检按任务快照验收5，后来项目改成8也不改变旧任务的标准", () => {
  const fixed = applyConfirmedButtonCount(lock(), profile());
  const task = buildTryOnEditTask({ garmentRules: buildGarmentProtectionRules(fixed), modelAnalysis: model });
  const project = { productType: "套装", assets: {}, settings: {}, targetColors: [], profile: profile("8") } as unknown as Project;
  const job = { workflow: "tryon", inputImages: ["/model", "/main"], tryonEditTask: task, detailReferenceImages: fixed.detailReferences } as unknown as Job;
  const prompt = garmentConsistencyPrompt("tryon", project, job);
  assert.match(prompt, /人工确认整件纽扣总数：5颗/);
  assert.doesNotMatch(prompt, /总数：8颗/);
  assert.match(prompt, /observedButtonCount/);
  assert.match(prompt, /buttonCountFullyVisible/);
});

test("代码比较实际数量：六颗不能被高分掩盖，漏报或遮挡不能当通过", () => {
  assert.equal(auditConfirmedButtonCount(5, { observedButtonCount: 6, buttonCountFullyVisible: true, score: 100 })?.status, "needs_redo");
  assert.equal(auditConfirmedButtonCount(5, { observedButtonCount: 4, buttonCountFullyVisible: true })?.status, "needs_redo");
  assert.equal(auditConfirmedButtonCount(5, { observedButtonCount: 4, buttonCountFullyVisible: false })?.status, "needs_review");
  assert.equal(auditConfirmedButtonCount(5, { observedButtonCount: 5, buttonCountFullyVisible: false })?.status, "needs_review");
  assert.equal(auditConfirmedButtonCount(5, { checks: { buttons: true } })?.status, "needs_review");
  assert.equal(auditConfirmedButtonCount(5, { observedButtonCount: 5, buttonCountFullyVisible: true })?.status, "passed");
  assert.equal(auditConfirmedButtonCount(0, { observedButtonCount: 0, buttonCountFullyVisible: true })?.status, "passed");
  assert.equal(auditConfirmedButtonCount(undefined, {}), undefined);
});

test("用户主动用咒语改成其他数量时，继续支持本次明确修改，不被旧人工5颗锁死", () => {
  const actions = correctionActionsFromRequest("扣子改成3颗");
  const fixed = applyConfirmedButtonCount(lock(), profile());
  const changed = lockForCorrection(fixed, actions);
  const task = buildTryOnEditTask({ garmentRules: buildGarmentProtectionRules(changed, actions), modelAnalysis: model });
  assert.equal(task.confirmedButtonCount, 3);
  assert.doesNotMatch(tryOnEditTaskPrompt(task), /总数：5颗/);
});
