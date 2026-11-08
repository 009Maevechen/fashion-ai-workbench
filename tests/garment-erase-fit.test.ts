import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { decideEraseFit, ERASE_FIT_MIN_CONFIDENCE, type FitFieldLike } from "../src/lib/garment-erase-fit";
import { garmentEraseCacheKey, garmentErasePrompt } from "../src/lib/garment-erase";

const field = (value: string, confidence = 0.8, visibility: FitFieldLike["visibility"] = "visible"): FitFieldLike => ({
  value,
  confidence,
  visibility,
});

test("真实锁定值：FF12361 的“宽松 / 直线H型”和 YN37003 的“宽松 / 落肩宽松袖窿”判为宽松", () => {
  const ff12361 = decideEraseFit({ fit: field("宽松", 0.75), silhouette: field("直线H型", 0.8) });
  assert.equal(ff12361.fit, "loose");
  assert.equal(ff12361.fromLock, true);
  const yn37003 = decideEraseFit({
    fit: field("宽松", 0.75),
    silhouette: field("H型直筒廓形，肩线落肩，袖窿宽松", 0.8),
  });
  assert.equal(yn37003.fit, "loose");
});

test("合体款、收腰款判为合体，只要有一项可信地说合体就用合体底衣", () => {
  assert.equal(decideEraseFit({ fit: field("修身"), silhouette: field("X型收腰") }).fit, "fitted");
  assert.equal(decideEraseFit({ fit: field("宽松"), silhouette: field("收腰") }).fit, "fitted");
  assert.equal(decideEraseFit({ fit: field("合体") }).fromLock, true);
});

test("证据不足、看不清、置信度低时不改变做法，沿用合体底衣", () => {
  for (const fields of [
    undefined,
    {},
    { fit: field("宽松", ERASE_FIT_MIN_CONFIDENCE - 0.01) },
    { fit: field("宽松", 0.9, "not_visible") },
    { fit: field("宽松", 0.9, "not_applicable") },
    { fit: field("无法从图片确认", 0.9) },
    { fit: field("", 0.9) },
  ]) {
    const decision = decideEraseFit(fields as never);
    assert.equal(decision.fit, "fitted");
    assert.equal(decision.fromLock, false);
  }
});

test("否定写法、既松又紧、只有一项宽松另一项看不出来，都不当成宽松", () => {
  assert.equal(decideEraseFit({ fit: field("不宽松，偏合体") }).fit, "fitted");
  assert.equal(decideEraseFit({ fit: field("不是宽松款") }).fit, "fitted");
  assert.equal(decideEraseFit({ fit: field("上衣宽松，裤子修身") }).fit, "fitted");
  const mixed = decideEraseFit({ fit: field("宽松"), silhouette: field("无法判断") });
  assert.equal(mixed.fit, "fitted");
  assert.equal(mixed.fromLock, false);
  // 阔腿裤只是裤型，不能让整套被判成宽松
  assert.equal(decideEraseFit({ fit: field("合体马甲搭配阔腿裤") }).fit, "fitted");
});

test("宽松底衣提示词：不贴身、没有腰线、直筒；合体底衣提示词保持原来的贴身薄打底", () => {
  const loose = garmentErasePrompt("上衣", "loose");
  for (const word of ["不贴身、没有腰线的直筒轮廓", "不收腰、不显出腰线和胸型", "不能顺着人体曲线贴出身形"])
    assert.ok(loose.includes(word), word);
  assert.ok(!loose.includes("紧贴身体的薄打底"));
  const fitted = garmentErasePrompt("上衣");
  assert.ok(fitted.includes("紧贴身体的薄打底"));
  assert.equal(fitted, garmentErasePrompt("上衣", "fitted"));
  // 覆盖范围、皮肤画质这些硬要求两种底衣都必须带上
  for (const prompt of [loose, fitted]) {
    assert.ok(prompt.includes("覆盖范围只允许“和原衣一样或更多”，绝不能更少"));
    assert.ok(prompt.includes("不得磨皮"));
    assert.ok(prompt.includes("不加罗纹边"));
  }
});

test("缓存键区分底衣类型：合体款抹出的底衣不会被宽松款复用", () => {
  const base = { imageBuffer: Buffer.from("model"), model: "m1", productType: "套装" };
  const fitted = garmentEraseCacheKey({ ...base, fit: "fitted" });
  assert.equal(fitted, garmentEraseCacheKey(base));
  assert.notEqual(fitted, garmentEraseCacheKey({ ...base, fit: "loose" }));
});

test("换装流程按锁定的松紧传入底衣类型，且把它记进运行记录", () => {
  const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const workflow = read("lib/workflow.ts");
  assert.match(workflow, /const eraseFit = decideEraseFit\(lock\.fields\);/);
  assert.match(workflow, /fit: eraseFit\.fit,/);
  const run = read("lib/ai/garment-erase-run.ts");
  assert.match(run, /garmentErasePrompt\(input\.productType, input\.fit\)/);
  assert.match(run, /fit: input\.fit \|\| "fitted"/);
  assert.match(run, /也可能是不贴身、没有腰线的直筒底衣（宽松款）/);
});
