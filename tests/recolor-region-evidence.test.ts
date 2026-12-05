import assert from "node:assert/strict";
import test from "node:test";
import type { Job, TargetColor } from "../src/lib/db";
import { auditRecolorRegions, RECOLOR_REGION_ANALYSIS_VERSION } from "../src/lib/recolor-region-evidence";
import { buildRecolorTask } from "../src/lib/recolor-task";
import { currentRecolorEditInstruction, currentRecolorPrompt, currentRecolorQcPrompt } from "../src/lib/ai/prompts/recolor-task";

const color: TargetColor = {
  id: "olive", name: "橄榄绿", status: "ready", userConfirmedHex: "#6E6E53", userConfirmedName: "橄榄绿", colorSelectionMode: "uniform_override",
  cropImage: "/api/files/current-olive.jpg", colorMap: { mainBody: "#6E6E53" },
  colorRegions: [{ part: "侧边蕾丝装饰带", colorName: "旧金色", hex: "#C9A961", confidence: .95 }],
  referenceRegionAnalysis: { version: RECOLOR_REGION_ANALYSIS_VERSION, image: "/api/files/current-olive.jpg", signature: "actual-reference-hash", analyzedAt: "2026-11-27T04:00:00Z", profile: {
    primaryColor: "橄榄绿", primaryHex: "#707451", confidence: .96,
    trimColors: [{ part: "侧边蕾丝纱线", colorName: "白色", hex: "#F5F2E9" }, { part: "侧边第1道条纹", colorName: "白色", hex: "#F8F6EF" }, { part: "侧边第2道条纹", colorName: "白色", hex: "#F8F6EF" }],
  } },
};

test("GYF24182 回归：主体取色不再丢弃白色蕾丝与白条纹，也不能混回底图旧金色", () => {
  const before = structuredClone(color);
  const task = buildRecolorTask(color, "裤子");
  assert.deepEqual(task.referenceImages, [color.cropImage]);
  assert.equal(task.mainColor.hex, "#6E6E53");
  assert.equal(task.colorMap.mainBody, "#6E6E53");
  assert.equal(task.colorMap["侧边蕾丝纱线"], "#F5F2E9");
  assert.equal(task.colorMap["侧边第2道条纹"], "#F8F6EF");
  assert.equal(task.referenceRegionsVerified, true);
  assert.doesNotMatch(JSON.stringify(task), /#C9A961|旧金色/);
  const prompt = currentRecolorPrompt(task);
  assert.match(prompt, /第2至第2张/);
  assert.match(prompt, /蕾丝纱线.*#F5F2E9/);
  assert.match(currentRecolorEditInstruction(task), /#F5F2E9/);
  const qc = currentRecolorQcPrompt({ recolorTask: task } as Job);
  assert.match(qc, /regionChecks/);
  assert.match(qc, /不能仅看主体色/);
  assert.deepEqual(color, before);
});

test("分区结果不能跨参考图复用，单一主色及条纹局部编辑保留原行为", () => {
  assert.notEqual(buildRecolorTask({ ...color, cropImage: "/api/files/new.jpg" }, "裤子").referenceRegionsVerified, true);
  const simple = buildRecolorTask({ id: "red", name: "红", status: "ready", userConfirmedHex: "#AA1122", colorSelectionMode: "uniform_override", cropImage: "/api/files/old.jpg", isUniformColor: true }, "上衣");
  assert.deepEqual(simple.referenceImages, []);
  assert.deepEqual(simple.colorMap, { mainBody: "#AA1122" });
  const partial = buildRecolorTask({ ...color, sampledStripe: { name: "蓝", hex: "#1122AA", regions: ["第2道"] }, colorSelectionMode: "reference_regions" }, "裤子");
  assert.equal(partial.partOnly, true);
  assert.notEqual(partial.referenceRegionsVerified, true);
});

test("白色不是固定规则：局部色由当前参考图分别决定", () => {
  const other = structuredClone(color);
  other.referenceRegionAnalysis!.profile.trimColors![0] = { part: "侧边蕾丝纱线", colorName: "黑色", hex: "#181818" };
  assert.equal(buildRecolorTask(other, "裤子").colorMap["侧边蕾丝纱线"], "#181818");
});

test("逐区域质检不能漏掉蕾丝，也不能用主体合格抵消蕾丝错色", () => {
  const map = buildRecolorTask(color, "裤子").colorMap;
  assert.throws(() => auditRecolorRegions(map, undefined), /缺少逐区域/);
  assert.throws(() => auditRecolorRegions(map, [{ part: "mainBody", matched: true }]), /没有完整核对/);
  const checks = auditRecolorRegions(map, Object.keys(map).map(part => ({ part, matched: part !== "侧边蕾丝纱线", reason: "仍为金色" })));
  assert.equal(checks.find(item => item.part === "侧边蕾丝纱线")!.matched, false);
});
