import assert from "node:assert/strict";
import test from "node:test";
import type { GarmentDetailLock, Project } from "../src/lib/db";
import { confirmedGarmentCurrent, confirmedGarmentFacts, confirmedGarmentSource, confirmedGarmentSourceSignature, suggestedConfirmedGarment } from "../src/lib/confirmed-garment";
import { buildConfirmedTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";
import { confirmedGarmentQcPrompt } from "../src/lib/ai/prompts/confirmed-garment-qc";
import { garmentDetailsFromAnalysis, resetProductPhotoEvidence, specFromNewProductPhoto } from "../src/lib/product-photo-replacement";

const image = (name: string) => `/api/files/${name}.jpg`;
function oldProject() {
  const p = {
    productType: "裤装", assets: { garmentImage: image("white"), garmentCropImage: image("white-crop"),
      modelReferenceImage: image("model"), productBackImage: image("white-back"), buttonCloseupImage: image("white-buttons") },
    profile: { brand: "test", attributes: { mainColor: "米白色", buttonCount: "5" }, manualAttributeKeys: ["buttonCount"] },
    assetEvidence: { productBackImage: { source: "manual_crop" }, buttonCloseupImage: { source: "manual" } },
    settings: { tryon: { candidateCount: 1, face: true, selectedCandidateImage: image("white-result"), extraRequirements: "米白色" } },
    confirmedTryonImage: image("white-result"),
  } as unknown as Project;
  p.confirmedGarmentSpec = { ...suggestedConfirmedGarment(p), version: 1, revision: 3, confirmedAt: "2026-11-14",
    sourceSignature: confirmedGarmentSourceSignature(p, ["productBackImage", "buttonCloseupImage"]) };
  return p;
}

const visible = (value: string, confidence = 0.98) => ({ value, confidence, visibility: "visible", sourceRoles: ["garment_primary"] });
const analysis = {
  primaryView: "front", hasMultipleGarments: false,
  freshProduct: { productType: "套装", mainColor: "深蓝黑色", usable: true, buttonCountFullyVisible: true },
  fields: { buttonCount: visible("6"), buttonColor: visible("金色"), placket: visible("领下窄开口接中线门襟"), sleeve: visible("无袖"),
    hem: visible("可能有开衩"), pocketShape: visible("斜插袋", 0.4), trouserShape: visible("直筒裤腿") },
} as unknown as GarmentDetailLock;

test("详情识别可以回填部分可见信息，只有确认整件无纽扣时才回填 0", () => {
  const lock: GarmentDetailLock = {
    ...analysis,
    freshProduct: { productType: null, mainColor: "看不清", usable: false, buttonCountFullyVisible: true },
    fields: { ...analysis.fields, buttonCount: { ...analysis.fields.buttonCount, value: "无", visibility: "not_applicable" } },
  };
  const draft = garmentDetailsFromAnalysis(lock);
  assert.equal(draft.productType, undefined);
  assert.equal(draft.mainColor, "");
  assert.equal(draft.buttonCount, 0);
  assert.equal(draft.sleeve, "无袖");
  assert.equal(draft.pockets, "");
  assert.equal(garmentDetailsFromAnalysis({ ...lock, freshProduct: { ...lock.freshProduct, buttonCountFullyVisible: false } }).buttonCount, undefined);
  assert.equal(garmentDetailsFromAnalysis({ ...lock, fields: { ...lock.fields,
    buttonCount: { ...lock.fields.buttonCount, sourceRoles: ["buttons"] },
  } }).buttonCount, undefined);
});

test("替换产品图时清理旧的裁图、人工特写和文字，但保留模特与候选设置", () => {
  const old = oldProject();
  const next = { ...old, ...resetProductPhotoEvidence(old) };
  assert.equal(next.assets.garmentCropImage, undefined);
  assert.equal(next.assets.productBackImage, undefined);
  assert.equal(next.assets.buttonCloseupImage, undefined);
  assert.equal(next.assets.modelReferenceImage, image("model"));
  assert.equal(next.assetEvidence?.productBackImage, undefined);
  assert.equal(next.profile?.attributes, undefined);
  assert.equal(next.profile?.brand, "test");
  assert.equal(next.settings.tryon?.candidateCount, 1);
  assert.equal(next.settings.tryon?.face, true);
  assert.equal(next.confirmedTryonImage, undefined);
  assert.equal(next.confirmedGarmentSpec, undefined);
  assert.equal(old.confirmedTryonImage, image("white-result"));
});

test("已经换过主图的旧项目打开资料页时，不拿旧颜色或旧特写填表", () => {
  const old = oldProject();
  old.assets.garmentCropImage = image("black-crop");
  const draft = suggestedConfirmedGarment(old);
  assert.equal(draft.mainColor, "");
  assert.equal(draft.buttonCount, undefined);
  assert.deepEqual(draft.detailKeys, []);
  assert.equal(confirmedGarmentSource({ ...old, ...resetProductPhotoEvidence(old, true) }), image("black-crop"));
});

test("新图识别的颜色、扣子和领下结构进入本次生成与质检；低置信项不当成事实", () => {
  const old = oldProject();
  const project: Project = { ...old, ...resetProductPhotoEvidence(old) };
  project.assets.garmentImage = image("black");
  const spec = specFromNewProductPhoto(project, analysis);
  project.confirmedGarmentSpec = spec;
  assert.equal(confirmedGarmentCurrent(project), true);
  assert.deepEqual(spec.detailKeys, []);
  assert.equal(spec.productType, "套装");
  assert.equal(spec.pockets, "");
  const task = buildConfirmedTryOnEditTask(spec);
  for (const prompt of [tryOnEditTaskPrompt(task), confirmedGarmentQcPrompt({ tryonEditTask: task } as never)]) {
    assert.match(prompt, /深蓝黑色/);
    assert.match(prompt, /纽扣总数：6颗（按新图识别）/);
    assert.match(prompt, /纽扣颜色：金色/);
    assert.match(prompt, /领下窄开口接中线门襟/);
    assert.doesNotMatch(prompt, /米白色|5颗|可能有开衩|斜插袋/);
  }
});

test("图里有多个目标或看不清整体时停止；只看到局部纽扣不填总数", () => {
  const project = oldProject();
  assert.throws(() => specFromNewProductPhoto(project, { ...analysis, hasMultipleGarments: true }), /多套或多色/);
  assert.throws(() => specFromNewProductPhoto(project, { ...analysis, freshProduct: { ...analysis.freshProduct, usable: false } }), /未能确认完整款式/);
  const spec = specFromNewProductPhoto(project, { ...analysis, freshProduct: { ...analysis.freshProduct, buttonCountFullyVisible: false } });
  assert.equal(spec.buttonCount, undefined);
  assert.doesNotMatch(confirmedGarmentFacts(spec).join(" "), /纽扣总数/);
});
