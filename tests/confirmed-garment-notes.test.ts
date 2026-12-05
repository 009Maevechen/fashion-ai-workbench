import assert from "node:assert/strict";
import test from "node:test";
import type { Job, Project } from "../src/lib/db";
import { confirmedGarmentInputSchema, confirmedGarmentNotesSignature, confirmedGarmentSourceSignature, confirmGarmentForProject, mergeConfirmedGarmentNotes } from "../src/lib/confirmed-garment";
import { buildConfirmedTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";

function fixture() {
  const input = confirmedGarmentInputSchema.parse({ productType: "套装", buttonCount: 5, neckline: "翻领", sleeve: "无袖", pockets: "无口袋", detailKeys: ["productFrontImage", "productDetailImage", "buttonCloseupImage"] });
  const p = { assets: { garmentImage: "/api/files/main.jpg", productFrontImage: "/api/files/front.jpg", productDetailImage: "/api/files/detail.jpg", buttonCloseupImage: "/api/files/buttons.jpg" },
    assetEvidence: {
      productFrontImage: { source: "manual_crop", confirmed: true, note: "无袖马甲，翻领，领尖圆钝；纽扣间距均匀；前片腰部以下有左右对称的斜向分割线，分割线从腰侧延伸至下摆；下摆左右各有一个尖角设计；没有口袋；面料平整无明显纹理" },
      productDetailImage: { source: "manual_crop", confirmed: true, note: "衣服侧面有褶皱" },
      buttonCloseupImage: { source: "manual_crop", confirmed: true, note: "等间距排列，扣子直径约为门襟宽度的三分之一；表面光滑平整；门襟为明门襟，左襟压右襟；门襟边缘无滚边装饰" },
    },
  } as unknown as Project;
  p.confirmedGarmentSpec = confirmGarmentForProject(p, { spec: input, revision: 0, sourceSignature: confirmedGarmentSourceSignature(p, input.detailKeys) });
  return { p, input };
}

test("综合细节和已确认说明归入唯一资料，保留五颗、不推测面料类型或尺寸", () => {
  const { p, input } = fixture(), before = structuredClone(p);
  const result = mergeConfirmedGarmentNotes(p, input);
  assert.equal(result.conflicts.length, 0);
  assert.match(result.spec.hem, /左右各有一个尖角/);
  assert.match(result.spec.construction, /斜向分割线/);
  assert.match(result.spec.construction, /左襟压右襟/);
  assert.match(result.spec.neckline, /领尖圆钝/);
  assert.doesNotMatch(result.spec.neckline, /无袖|马甲/);
  assert.match(result.spec.material, /面料平整无明显纹理/);
  assert.match(result.spec.notes, /综合细节：衣服侧面有褶皱/);
  assert.equal(result.spec.buttonCount, 5); assert.equal(result.spec.pockets, "无口袋"); assert.equal(result.spec.sleeve, "无袖");
  assert.doesNotMatch(JSON.stringify(result.spec), /亚麻|梭织|cm|脚踝上方5/);
  assert.deepEqual(p, before); assert.equal(input.notes, "");
});

test("扣面表面说明不会被归到服装面料；重复间距与领型只留一次", () => {
  const { p, input } = fixture(), result = mergeConfirmedGarmentNotes(p, input);
  assert.doesNotMatch(result.spec.material, /表面光滑/);
  assert.match(result.spec.notes, /纽扣：表面光滑平整/);
  assert.match(result.spec.notes, /纽扣：扣子直径约为门襟宽度的三分之一/);
  assert.equal((result.spec.neckline.match(/翻领/g) || []).length, 1);
  assert.equal((result.spec.notes.match(/间距均匀|等间距排列/g) || []).length, 1);
  const again = mergeConfirmedGarmentNotes(p, result.spec, true);
  assert.deepEqual(again.spec, result.spec); assert.equal(again.added, 0);
});

test("旧AI细节锁、长描述、未选素材、未确认的AI备注都不自动恢复", () => {
  const { p, input } = fixture();
  p.profile = { detailDescription: "领宽4cm，整件7颗纽扣" };
  p.garmentDetailLock = { protectedDetails: ["露背，裤脚高于脚踝5cm"] } as Project["garmentDetailLock"];
  p.assets.productBackImage = "/api/files/back.jpg";
  p.assetEvidence!.productBackImage = { source: "manual_crop", confirmed: true, note: "未选背面说明" } as NonNullable<Project["assetEvidence"]>["productBackImage"];
  p.assetEvidence!.productDetailImage = { source: "ai_crop", confirmed: false, note: "未确认的AI特写说明" } as NonNullable<Project["assetEvidence"]>["productDetailImage"];
  const result = mergeConfirmedGarmentNotes(p, input);
  assert.doesNotMatch(JSON.stringify(result.spec), /4cm|7颗|露背|脚踝|未选背面|未确认的AI/);
  const withoutFront = mergeConfirmedGarmentNotes(p, { ...input, detailKeys: ["productDetailImage"] }, true);
  assert.equal(withoutFront.spec.hem, ""); assert.equal(withoutFront.added, 0);
});

test("与已填总数、领型、口袋矛盾的内容只列待核对，不覆盖人工标准", () => {
  const { p, input } = fixture();
  p.assetEvidence!.productFrontImage!.note = "立领；有两个口袋；单排6颗花形纽扣";
  const result = mergeConfirmedGarmentNotes(p, input);
  assert.deepEqual(new Set(result.conflicts.map(item => item.field)), new Set(["neckline", "pockets", "buttonCount"]));
  assert.equal(result.spec.neckline, "翻领"); assert.equal(result.spec.pockets, "无口袋"); assert.equal(result.spec.buttonCount, 5);
  assert.doesNotMatch(JSON.stringify(result.spec), /立领|两个口袋|6颗/);
});

test("局部计数不推断整件总数，重复的正确总数不再另写一份", () => {
  const { p, input } = fixture();
  p.assetEvidence!.buttonCloseupImage!.note = "框内可见3颗纽扣";
  const result = mergeConfirmedGarmentNotes(p, input);
  assert.equal(result.spec.buttonCount, 5); assert.ok(result.conflicts.some(item => item.field === "buttonCount"));
  p.assetEvidence!.buttonCloseupImage!.note = "总共5颗纽扣；5颗圆形纽扣；表面光滑";
  const repeated = mergeConfirmedGarmentNotes(p, input);
  assert.equal(repeated.conflicts.length, 0); assert.doesNotMatch(repeated.spec.notes, /5颗|共纽扣/);
  assert.match(repeated.spec.notes, /圆形纽扣/);
});

test("不确定说明与超长说明不自动入库，不截断丢字", () => {
  const { p, input } = fixture();
  p.assetEvidence!.productDetailImage!.note = `可能有暗袋；${"下摆装饰".repeat(60)}`;
  const result = mergeConfirmedGarmentNotes(p, input);
  assert.ok(result.conflicts.some(item => /不确定/.test(item.reason)));
  assert.ok(result.conflicts.some(item => /字数/.test(item.reason) && item.text.length === 240));
  assert.ok(!result.spec.notes.includes("可能有暗袋"));
});

test("保存后不反复导入旧备注，用户手动删掉的内容不会偷偷加回来", () => {
  const { p, input } = fixture(), result = mergeConfirmedGarmentNotes(p, input);
  p.confirmedGarmentSpec = confirmGarmentForProject(p, { spec: result.spec, revision: 1, sourceSignature: confirmedGarmentSourceSignature(p, input.detailKeys), detailNotesSignature: result.signature });
  const cleared = { ...result.spec, hem: "", notes: "" };
  const after = mergeConfirmedGarmentNotes(p, cleared);
  assert.deepEqual(after.spec, cleared); assert.equal(after.added, 0);
  assert.match(mergeConfirmedGarmentNotes(p, cleared, true).spec.hem, /尖角/);
});

test("素材备注在编辑期间变化时拒绝旧确认；后来的新备注可重新整理", () => {
  const { p, input } = fixture(), result = mergeConfirmedGarmentNotes(p, input);
  p.assetEvidence!.productDetailImage!.note = "侧面可见一条纵向拼接线";
  assert.notEqual(result.signature, confirmedGarmentNotesSignature(p, input.detailKeys));
  assert.throws(() => confirmGarmentForProject(p, { spec: result.spec, revision: 1, sourceSignature: confirmedGarmentSourceSignature(p, input.detailKeys), detailNotesSignature: result.signature }), /素材说明已变化/);
  assert.match(mergeConfirmedGarmentNotes(p, input).spec.construction, /纵向拼接线/);
});

test("整理后生成与质检共用同一份综合细节快照，每条观察只输出一次", () => {
  const { p, input } = fixture(), result = mergeConfirmedGarmentNotes(p, input);
  const spec = confirmGarmentForProject(p, { spec: result.spec, revision: 1, sourceSignature: confirmedGarmentSourceSignature(p, input.detailKeys), detailNotesSignature: result.signature });
  const task = buildConfirmedTryOnEditTask(spec);
  const job = { workflow: "tryon", tryonEditTask: task } as unknown as Job;
  for (const prompt of [tryOnEditTaskPrompt(task), garmentConsistencyPrompt("tryon", p, job)]) {
    assert.match(prompt, /斜向分割线/); assert.match(prompt, /尖角/); assert.match(prompt, /综合细节：衣服侧面有褶皱/);
    assert.equal(prompt.split("衣服侧面有褶皱").length - 1, 1);
    assert.equal(prompt.split("纽扣总数：5颗").length - 1, 1);
  }
});
