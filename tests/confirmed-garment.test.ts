import assert from "node:assert/strict";
import test from "node:test";
import type { Job, Project } from "../src/lib/db";
import { CONFIRMED_DETAIL_KEYS, confirmGarmentForProject, confirmedGarmentCurrent, confirmedGarmentFacts, confirmedGarmentInputSchema, confirmedGarmentSourceSignature, mergeGarmentAiDetails, normalizeGarmentAiDetails, requireConfirmedGarment, suggestedConfirmedGarment, validateConfirmedGarment } from "../src/lib/confirmed-garment";
import { confirmedGarmentLock } from "../src/lib/confirmed-garment-lock";
import { buildConfirmedTryOnEditTask, tryOnEditTaskPrompt } from "../src/lib/tryon-edit-pipeline";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { correctionActionsFromRequest } from "../src/lib/correction-actions";
import { CONFIRMED_SUBJECT_QC_PROMPT, confirmedSubjectQcPrompt } from "../src/lib/ai/prompts/confirmed-garment-qc";

function project(): Project {
  return { id: "test", productType: "裤装", assets: { garmentImage: "/api/files/product.jpg", modelImage: "/api/files/model.jpg", buttonCloseupImage: "/api/files/buttons.jpg" },
    settings: {}, profile: { attributes: { buttonCount: "5", neckline: "错误旧立领" }, manualAttributeKeys: ["buttonCount"] }, garmentProfile: { primaryCategory: "套装" } } as unknown as Project;
}
function input() { return confirmedGarmentInputSchema.parse({ productType: "套装", buttonCount: 5, neckline: "翻折领", detailKeys: ["buttonCloseupImage"] }); }
function confirmed() {
  const p = project();
  p.confirmedGarmentSpec = confirmGarmentForProject(p, { spec: input(), revision: 0, sourceSignature: confirmedGarmentSourceSignature(p, input().detailKeys) }, "2026-11-08T00:00:00Z");
  return p;
}

test("只换上衣时保留下装，生成和人物质检使用同一份替换范围", () => {
  const task = buildConfirmedTryOnEditTask({ ...confirmed().confirmedGarmentSpec!, productType: "上衣" });
  const prompt = tryOnEditTaskPrompt(task);
  assert.match(prompt, /只将上衣替换/);
  assert.match(prompt, /裤子、短裤、半身裙等下装.*原样保留/);
  assert.doesNotMatch(prompt, /把原服装完整替换/);
  const job = { tryonEditTask: task } as Job;
  task.confirmedGarmentSpec!.productType = "套装";
  const qc = confirmedSubjectQcPrompt(job);
  assert.match(qc, /本次只替换上衣/);
  assert.match(qc, /下装.*原样保留/);
  assert.match(qc, /basedOnModel=false/);
});

test("下装任务保留上衣，整套任务仍能替换整套且尊重真实面料与开口", () => {
  for (const productType of ["裤装", "半身裙"] as const) {
    const task = buildConfirmedTryOnEditTask({ ...confirmed().confirmedGarmentSpec!, productType });
    assert.match(tryOnEditTaskPrompt(task), /上衣及其穿着位置、领口、衣长和覆盖范围原样保留/);
  }
  const task = buildConfirmedTryOnEditTask({ ...confirmed().confirmedGarmentSpec!, productType: "套装" });
  assert.match(tryOnEditTaskPrompt(task), /只将套装替换/);
  assert.match(tryOnEditTaskPrompt(task), /真实面料、轮廓、开口和穿着覆盖范围/);
  assert.doesNotMatch(tryOnEditTaskPrompt(task), /保持服装完整、不透明/);
});

test("旧AI识别只提供草稿；有手工确认的5颗可继承但不自动确认整份资料", () => {
  const p = project(), draft = suggestedConfirmedGarment(p);
  assert.equal(draft.buttonCount, 5); assert.equal(draft.productType, "套装");
  assert.equal(p.confirmedGarmentSpec, undefined);
  assert.throws(() => requireConfirmedGarment(p), /先到商品资料确认/);
  assert.equal(draft.material, ""); assert.equal(draft.hem, "");
});

test("AI 草稿可恢复到同一张产品图，保留已填写资料和人工确认的零纽扣", () => {
  const p = confirmed();
  const details = { productType: "上衣", neckline: "识别到立领", buttonCount: 0, sleeve: "长袖" } as const;
  p.confirmedGarmentAiDraft = { revision: p.confirmedGarmentSpec!.revision, detailKeys: ["buttonCloseupImage"],
    sourceSignature: confirmedGarmentSourceSignature(p, ["buttonCloseupImage"]), details };
  const recovered = suggestedConfirmedGarment(p);
  assert.equal(recovered.sleeve, "长袖");
  assert.equal(recovered.neckline, "翻折领");
  assert.equal(recovered.buttonCount, 5);
  assert.equal(recovered.productType, "套装");
  assert.deepEqual(mergeGarmentAiDetails({ ...recovered, buttonCount: undefined }, details, false), { buttonCount: 0 });
  assert.equal(requireConfirmedGarment(p).sleeve, "", "草稿在用户确认之前不进入换装");
  p.assets.buttonCloseupImage = "/api/files/new-button.jpg";
  assert.equal(suggestedConfirmedGarment(p).sleeve, "", "特写变更后草稿不得复用");
});

test("识别出的照片尺寸估算不进入草稿，保留可见设计和已填写的实测数据", () => {
  const details = { neckline: "立领，领高约4cm，领口无翻折", hem: "平直下摆，落在腰线上方约5厘米",
    construction: "前中拉链，链带细窄约0.5cm，深蓝色拼接", notes: "单条水平色块，宽约3cm；左右对称；竖向明线" };
  assert.deepEqual(normalizeGarmentAiDetails(details), { neckline: "立领；领口无翻折", hem: "平直下摆；落在腰线上方",
    construction: "前中拉链；链带细窄；深蓝色拼接", notes: "单条横向色块；竖向明线" });
  const draft = { ...input(), neckline: "立领，实测4cm" };
  assert.equal(mergeGarmentAiDetails(draft, details, false).neckline, undefined);
});

test("确认时校验冲突数量，支持中文数字；不接受重复的第二个标准", () => {
  for (const notes of ["纽扣共6颗", "六个扣子", "扣子数量：六"]) {
    assert.throws(() => validateConfirmedGarment({ ...input(), notes }, project()), /确认资料存在冲突/);
  }
  assert.equal(validateConfirmedGarment({ ...input(), notes: "扣面哑光" }, project()).notes, "扣面哑光");
});

test("其他部位的数量不会被误当纽扣总数；数量必须填在唯一的总数栏", () => {
  assert.doesNotThrow(() => validateConfirmedGarment({ ...input(), notes: "门襟下有两个口袋，纽扣5颗" }, project()));
  assert.throws(() => validateConfirmedGarment({ ...input(), buttonCount: undefined, notes: "纽扣5颗" }, project()), /整件纽扣总数/);
});

test("已填的总数只输出一次；未知项不生成猜测或尺寸", () => {
  const lines = confirmedGarmentFacts({ ...input(), notes: "纽扣5颗；翻折领；扣面哑光" });
  assert.equal(lines.filter(line => /5/.test(line)).length, 1);
  assert.equal(lines.filter(line => /翻折领/.test(line)).length, 1);
  assert.ok(!lines.join(" ").includes("cm")); assert.ok(!lines.join(" ").includes("面料与表面工艺"));
});

test("图片证据只使用勾选的特写；旧备注和未选的AI裁图不进入正式锁", () => {
  const p = confirmed();
  for (const key of CONFIRMED_DETAIL_KEYS) p.assets[key] ||= `/api/files/${key}.jpg`;
  p.assetEvidence = { buttonCloseupImage: { source: "manual", note: "旧7颗纽扣" }, productBackImage: { source: "ai_crop", confirmed: false } } as Project["assetEvidence"];
  assert.doesNotThrow(() => requireConfirmedGarment(p));
  const lock = confirmedGarmentLock(p);
  assert.equal(lock.detailReferences.length, 1); assert.equal(lock.detailReferences[0].image, p.assets.buttonCloseupImage);
  assert.equal(lock.detailReferences[0].note, undefined); assert.equal(lock.fields.buttonCount.value, "5");
  assert.equal(lock.fields.neckline.value, "翻折领"); assert.equal(lock.fields.fabricTexture.visibility, "not_visible");
  assert.throws(() => validateConfirmedGarment({ ...input(), detailKeys: ["productBackImage"] }, p), /尚未人工确认/);
});

test("重新取消已选AI裁图的确认后，生成前必须停止", () => {
  const p = confirmed();
  p.assetEvidence = { buttonCloseupImage: { source: "ai_crop", confirmed: false } } as Project["assetEvidence"];
  assert.throws(() => requireConfirmedGarment(p), /尚未人工确认/);
});

test("换产品图或已选特写后必须重新确认；换模特或未选图不影响服装资料", () => {
  const p = confirmed();
  p.assets.modelImage = "/api/files/new-model.jpg"; p.assets.productSideImage = "/api/files/new-side.jpg";
  assert.equal(confirmedGarmentCurrent(p), true);
  p.assets.buttonCloseupImage = "/api/files/new-buttons.jpg";
  assert.throws(() => requireConfirmedGarment(p), /已变化/);
  const q = confirmed(); q.assets.garmentCropImage = "/api/files/crop.jpg";
  assert.throws(() => requireConfirmedGarment(q), /已变化/);
});

test("确认保存阻止旧页覆盖新版本，也阻止编辑期间更换产品图", () => {
  const p = confirmed(), before = structuredClone(p);
  const body = { spec: input(), revision: 0, sourceSignature: p.confirmedGarmentSpec!.sourceSignature };
  assert.throws(() => confirmGarmentForProject(p, body), /其他页面更新/);
  assert.throws(() => confirmGarmentForProject(p, { ...body, revision: 1, sourceSignature: "old-image" }), /编辑期间/);
  assert.deepEqual(p, before);
  assert.equal(confirmGarmentForProject(p, { ...body, revision: 1 }).revision, 2);
});

test("生成和质检共用同一份冻结资料；后来修改项目不能改变本次验收", () => {
  const p = confirmed(), task = buildConfirmedTryOnEditTask(p.confirmedGarmentSpec!);
  const generation = tryOnEditTaskPrompt(task, "旧7颗立领，衣长约3cm");
  p.confirmedGarmentSpec!.buttonCount = 8; p.confirmedGarmentSpec!.neckline = "后改领口";
  const job = { workflow: "tryon", tryonEditTask: task, inputImages: ["model", "product"] } as unknown as Job;
  const qc = garmentConsistencyPrompt("tryon", p, job);
  for (const prompt of [generation, qc]) {
    assert.match(prompt, /纽扣总数：5颗/); assert.match(prompt, /领口：翻折领/);
    assert.match(prompt, /领下开口的形状、深浅与露出范围/);
    assert.match(prompt, /门襟的叠合方向、首颗纽扣位置/);
    assert.doesNotMatch(prompt, /旧7颗|错误旧立领|后改领口|3cm|8颗/);
    assert.equal(prompt.split("纽扣总数：5颗").length - 1, 1);
  }
  assert.match(qc, /necklineSleeveHem=false/);
});

test("显式咒语改数量或去口袋只影响本次快照，原确认资料不被改写", () => {
  const p = confirmed(); p.confirmedGarmentSpec!.pockets = "两个带盖口袋";
  p.confirmedGarmentSpec!.notes = "前襟5颗纽扣；保持口袋";
  const task = buildConfirmedTryOnEditTask(p.confirmedGarmentSpec!, correctionActionsFromRequest("纽扣改成3颗；去掉口袋"));
  assert.equal(task.confirmedButtonCount, 3); assert.equal(task.confirmedGarmentSpec!.pockets, "");
  assert.doesNotMatch(tryOnEditTaskPrompt(task), /5颗|两个带盖口袋|保持口袋/);
  assert.equal(p.confirmedGarmentSpec!.buttonCount, 5); assert.equal(p.confirmedGarmentSpec!.pockets, "两个带盖口袋");
});

test("复色资料省略原主体色；人物检查不再重复评判扣子或领口", () => {
  const spec = { ...input(), mainColor: "米白色" };
  assert.ok(!confirmedGarmentFacts(spec, true).join(" ").includes("米白色"));
  assert.match(CONFIRMED_SUBJECT_QC_PROMPT, /不要判断扣子、领口/);
  assert.match(CONFIRMED_SUBJECT_QC_PROMPT, /originalGarmentLeak固定为false/);
});
