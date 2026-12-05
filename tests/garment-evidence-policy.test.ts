import assert from "node:assert/strict";
import test from "node:test";
import type { GarmentDetailLock, GarmentDetailReference, Job, Project } from "../src/lib/db";
import { GARMENT_DETAIL_FIELD_KEYS, garmentDetailFieldFacts, garmentDetailSourceSignature } from "../src/lib/garment-detail-lock";
import { assertCompleteTryonDetailChecks, garmentReferenceNoteEvidence, reconcilePartialGarmentCounts } from "../src/lib/garment-evidence-policy";
import { buildGarmentProtectionRules, tryOnEditTaskPrompt, buildTryOnEditTask, type ModelReferenceAnalysis } from "../src/lib/tryon-edit-pipeline";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { detailNotePrompt } from "../src/lib/ai/prompts/detail-note";
import { buildProductProtectionPrompt } from "../src/lib/product-structure";

function fields(): GarmentDetailLock["fields"] {
  return Object.fromEntries(GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, {
    value: "无", confidence: 0.95, visibility: "not_applicable", sourceRoles: ["garment_primary"],
  }])) as GarmentDetailLock["fields"];
}
const references: GarmentDetailReference[] = [
  { role: "front", label: "产品正面图", image: "/api/files/front.jpg", priority: 100, note: "翻领，单排6粒纽扣；下摆左右各有尖角" },
  { role: "buttons", label: "纽扣特写", image: "/api/files/buttons.jpg", priority: 94, note: "前门襟竖排5颗圆形纽扣" },
];

test("局部五颗不能成为整件总数；相关保护文字不重新引入错误数字", () => {
  const input = fields();
  input.buttonCount = { value: "5颗功能扣", confidence: 0.95, visibility: "visible", sourceRoles: ["buttons"] };
  input.buttonShape = { value: "异形凹凸扣", confidence: 0.9, visibility: "visible", sourceRoles: ["buttons"] };
  const checked = reconcilePartialGarmentCounts({ fields: input, protectedDetails: ["单排5颗纽扣", "领片翻折，双尖角下摆"] });
  assert.equal(checked.fields.buttonCount.visibility, "not_visible");
  assert.equal(checked.fields.buttonShape.value, "异形凹凸扣");
  assert.deepEqual(checked.protectedDetails, ["领片翻折，双尖角下摆"]);
  assert.match(checked.issues.join("；"), /局部特写依据/);
  assert.equal(input.buttonCount.value, "5颗功能扣");
  assert.equal(input.buttonCount.visibility, "visible");
  assert.ok(!garmentDetailFieldFacts({ fields: checked.fields } as GarmentDetailLock).some((line) => /扣子数量.*5/.test(line)));
  const prompt = buildProductProtectionPrompt("上衣", {
    reviewStatus: "confirmed", attributes: { buttonCount: "7颗纽扣", neckline: "翻领" },
    protectionItems: ["7颗纽扣纵向排列"], detailDescription: "7颗纽扣。翻领无袖马甲。",
  }, undefined, { fields: checked.fields } as GarmentDetailLock);
  assert.doesNotMatch(prompt, /7颗/);
  assert.match(prompt, /翻领无袖马甲/);
});

test("完整图证实的总数和明确不存在的结构保持原样，不统一写死为某个 SKU 的数量", () => {
  for (const role of ["garment_primary", "front", "back", "manual_confirmed_profile"]) {
    const input = fields();
    input.buttonCount = { value: "7颗", confidence: 0.9, visibility: "visible", sourceRoles: [role] };
    const checked = reconcilePartialGarmentCounts({ fields: input, protectedDetails: ["7颗纽扣", "没有口袋"] });
    assert.equal(checked.fields.buttonCount.value, "7颗");
    assert.deepEqual(checked.protectedDetails, ["7颗纽扣", "没有口袋"]);
    assert.deepEqual(checked.issues, []);
  }
});

test("同一备注携带视角与局部范围，完整六颗与局部五颗不再都是整件总数", () => {
  const notes = garmentReferenceNoteEvidence(references);
  assert.match(notes, /产品正面图（只核对本视角真实可见结构/);
  assert.match(notes, /纽扣特写（只核对框内局部；备注中的数量不代表整件总数/);
  assert.match(notes, /单排6粒纽扣/);
  assert.match(notes, /竖排5颗圆形纽扣/);
});

test("换装质检漏答扣子或领袖下摆时必须拦截，明确 false 则交给差异判定", () => {
  const checks = Object.fromEntries([
    "singleSourceGarment", "silhouette", "material", "texture", "construction", "details", "color", "buttons", "pockets",
    "stripesTrimStitching", "graphics", "necklineSleeveHem", "symmetry", "extraDesigns", "missingDesigns",
  ].map((key) => [key, true]));
  assert.doesNotThrow(() => assertCompleteTryonDetailChecks({ checks }));
  assert.doesNotThrow(() => assertCompleteTryonDetailChecks({ checks: { ...checks, buttons: false } }));
  for (const key of ["buttons", "necklineSleeveHem", "construction"]) {
    const incomplete = { ...checks };
    delete incomplete[key];
    assert.throws(() => assertCompleteTryonDetailChecks({ checks: incomplete }), new RegExp(`${key}.*未将未检查项默认判为通过`));
  }
  assert.throws(() => assertCompleteTryonDetailChecks({ checks: { ...checks, buttons: "true" } }), /buttons/);
});

test("生图和验收都使用图片事实优先，旧文字不能作为质检标准答案", () => {
  const lock = { version: "garment-detail-lock-v2", status: "locked", fields: fields(), protectedDetails: [],
    sourceImage: "/api/files/main.jpg", sourceSignature: "old", productType: "套装", detailReferences: references, issues: [], lockedAt: "" } as GarmentDetailLock;
  const task = buildTryOnEditTask({ garmentRules: buildGarmentProtectionRules(lock),
    modelAnalysis: { protectedSceneDetails: [], needsReview: [] } as unknown as ModelReferenceAnalysis });
  const generation = tryOnEditTaskPrompt(task);
  assert.match(generation, /细节锁、自动说明和历史生成描述都是辅助文字/);
  assert.match(generation, /不把两件套画成连体衣/);
  assert.match(generation, /局部特写或其备注中的数量默认只表示框内可见数量/);
  const project = { productType: "套装", assets: {}, settings: {}, targetColors: [], garmentDetailLock: lock } as unknown as Project;
  const job = { workflow: "tryon", inputImages: ["/api/files/model.jpg", "/api/files/main.jpg"], detailReferenceImages: references, tryonEditTask: task } as Job;
  const qc = garmentConsistencyPrompt("tryon", project, job);
  assert.match(qc, /不得把细节锁或历史任务文字当成标准答案/);
  assert.match(qc, /产品图可见什么、结果可见什么/);
  assert.match(qc, /局部裁图少拍到的结构不能算结果多画/);
});

test("细节说明草稿明确只记录框内数量，备注修改仍使缓存失效", () => {
  assert.match(detailNotePrompt("buttonCloseupImage"), /框内可见×个\/颗\/条/);
  const project = { productType: "上衣", assets: { buttonCloseupImage: references[1].image },
    assetEvidence: { buttonCloseupImage: { source: "manual_crop", confirmed: true, createdAt: "", note: "框内可见5颗" } } } as unknown as Project;
  const first = garmentDetailSourceSignature(project, "/api/files/main.jpg");
  project.assetEvidence!.buttonCloseupImage!.note = "框内可见6颗";
  assert.notEqual(garmentDetailSourceSignature(project, "/api/files/main.jpg"), first);
});
