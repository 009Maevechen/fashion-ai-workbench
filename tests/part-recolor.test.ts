import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Job, PartColorOverride, Project, TargetColor } from "../src/lib/db";
import {
  describePartOverride,
  normalizePartOverrides,
  unconfirmedPartOverrides,
  usesPartRecolor,
} from "../src/lib/part-recolor";
import { recolorPrompt } from "../src/lib/ai/prompts/recolor";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";

const stripe: PartColorOverride = {
  part: "stripe", location: "全部条纹", colorName: "墨绿色", hex: "#1F5D45",
  baseColorName: "黑色", baseHex: "#111111", confidence: 0.9, source: "ai", confirmed: false,
};

test("识别结果整理：未知部位归入其他，颜色名和色号都没有的条目丢弃，重复部位去重", () => {
  const result = normalizePartOverrides([
    { part: "stripe", location: "全部条纹", colorName: "墨绿色", hex: "1f5d45", confidence: 0.92 },
    { part: "stripe", location: "全部条纹", colorName: "重复", confidence: 0.5 },
    { part: "sleeve-x", colorName: "红色", confidence: 2 },
    { part: "collar", confidence: 0.9 },
    "bad",
    null,
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].hex, "#1F5D45");
  assert.equal(result[1].part, "other");
  assert.equal(result[1].confidence, 1);
  assert.equal(result[1].source, "ai");
});

test("手动添加的部位视为已确认，低置信度的识别结果需要用户确认", () => {
  const manual = normalizePartOverrides([{ part: "cuff", colorName: "红色", source: "manual", confidence: 0.2 }]);
  assert.equal(manual[0].confirmed, true);
  const color = { partRecolor: { enabled: true, parts: [stripe, { ...stripe, part: "collar", confidence: 0.5 }] } } as TargetColor;
  assert.deepEqual(unconfirmedPartOverrides(color).map((item) => item.part), ["collar"]);
});

test("只有开启且至少有一个部位时才启用局部换色", () => {
  assert.equal(usesPartRecolor(undefined), false);
  assert.equal(usesPartRecolor({ partRecolor: { enabled: true, parts: [] } } as unknown as TargetColor), false);
  assert.equal(usesPartRecolor({ partRecolor: { enabled: false, parts: [stripe] } } as unknown as TargetColor), false);
  assert.equal(usesPartRecolor({ partRecolor: { enabled: true, parts: [stripe] } } as unknown as TargetColor), true);
  assert.match(describePartOverride(stripe), /条纹（全部条纹）：黑色\(#111111\) → 墨绿色\(#1F5D45\)/);
});

const call = (parts: PartColorOverride[]) =>
  recolorPrompt("上衣", "奶白色", "#F5F0E6", [], "", false, "", "", [], "", "", "perVariant", [], false, 0,
    "none", "visible_only", "", "same_style", [], 0, {}, "independent", "reference", "上衣", parts);

test("局部换色提示词只改列出的部位，主体色和其他部位保持底图原样", () => {
  const prompt = call([stripe]);
  assert.match(prompt, /局部换色/);
  assert.match(prompt, /条纹（全部条纹）：黑色\(#111111\) → 墨绿色\(#1F5D45\)/);
  assert.match(prompt, /衣身主体色保持第1张底图原色/);
  assert.match(prompt, /没有列出的部位一律保持第1张底图的原颜色/);
  assert.match(prompt, /参考图里衣身主体、其他部位的颜色.*都不是依据/);
  assert.match(prompt, /只有“位置”一栏列出的那几处才改色/);
  assert.doesNotMatch(prompt, /严禁：沿用三姿势底图的原主体颜色/);
});

test("没有部位时仍使用整件复色提示词", () => {
  const prompt = call([]);
  assert.match(prompt, /同款不同色/);
  assert.doesNotMatch(prompt, /局部换色 · 最高规则/);
});

test("质检在局部换色时只放行列出的部位变化，误改主体色或其他部位判失败", () => {
  const color = {
    id: "c1", name: "墨绿条纹", status: "success",
    partRecolor: { enabled: true, parts: [stripe] },
    referenceImages: [{ id: "r", path: "/api/files/r.jpg", isPrimary: true, role: "primary", hash: "h" }],
  } as unknown as TargetColor;
  const project = { assets: { garmentImage: "/g.jpg" }, targetColors: [color], settings: {} } as unknown as Project;
  const prompt = garmentConsistencyPrompt("recolor", project, { targetColorId: "c1", slot: 1 } as Job);
  assert.match(prompt, /局部换色/);
  assert.match(prompt, /只允许这些部位改成目标颜色/);
  assert.match(prompt, /regionIsolation=false/);
  assert.match(prompt, /条纹多了、少了、变宽、移位/);
  assert.doesNotMatch(prompt, /当前颜色款必须作为独立档案验收/);
  const normal = garmentConsistencyPrompt("recolor", { ...project, targetColors: [{ ...color, partRecolor: undefined }] } as Project, { targetColorId: "c1", slot: 1 } as Job);
  assert.doesNotMatch(normal, /这是“局部换色”结果/);
});

test("复色接口在局部模式下跳过整件主体色要求并带上部位，生成时主体色按底图校验", () => {
  const route = fs.readFileSync(new URL("../src/app/api/recolor/route.ts", import.meta.url), "utf8");
  assert.match(route, /usesPartRecolor\(targetColor\)/);
  assert.match(route, /!partMode &&\s*evidence\.images\.length &&\s*!\/\^#\[0-9A-Fa-f\]\{6\}\$\/\.test\(evidence\.promptHex\)/);
  assert.match(route, /variantPartOverrides: targetColor!\.partRecolor!\.parts/);
  const workflow = fs.readFileSync(new URL("../src/lib/workflow.ts", import.meta.url), "utf8");
  assert.match(workflow, /recolorPartMode: Boolean\(v\.variantPartOverrides\?\.length\)/);
  assert.match(workflow, /args\.workflow === "recolor" && args\.recolorPartMode/);
  assert.match(workflow, /!v\.variantPartOverrides\?\.length &&\s*\/\^#\[0-9A-F\]\{6\}\$\/\.test\(expectedMainHexCandidate\)/);
});

test("单张重新生成使用颜色款当前保存的部位，而不是旧任务冻结的部位", () => {
  const runner = fs.readFileSync(new URL("../src/lib/job-runner.ts", import.meta.url), "utf8");
  assert.match(runner, /payload\.variantPartOverrides=color\.partRecolor!\.parts/);
  assert.match(runner, /else delete payload\.variantPartOverrides/);
});
