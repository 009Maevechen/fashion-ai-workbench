import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import type { ColorVariantColorProfile, TargetColor } from "../src/lib/db";

test("生成前内部分析当前色款并持久化：缓存、图像内容变化、失败与并发修改均受控", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "recolor-reference-regions-"));
  const env = { AI_STUDIO_DATA_DIR: path.join(root, "data"), AI_STUDIO_PROCESS_DIR: path.join(root, "images"), AI_STUDIO_OUTPUTS_DIR: path.join(root, "images") };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const hook = registerHooks({ resolve(specifier, context, nextResolve) { return nextResolve(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context); } });
  t.after(() => { hook.deregister(); for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; rmSync(root, { recursive: true, force: true }); });
  const [db, storage, { ensureRecolorRegionAnalysis }, { buildRecolorTask }, { parseColorVariantProfile }] = await Promise.all([
    import("../src/lib/db"), import("../src/lib/ai/storage"), import("../src/lib/ai/recolor-region-analysis"), import("../src/lib/recolor-task"),
    import("../src/lib/color-variant"),
  ]);
  const p = await db.createProject({ sku: "GYF24182-TEST", productName: "蕾丝拼接裤", productType: "裤装" });
  const bytes = await sharp({ create: { width: 120, height: 240, channels: 3, background: "#6E6E53" } }).jpeg().toBuffer();
  const image = await storage.saveOutput(p.sku, "source", "olive.jpg", bytes);
  const color: TargetColor = { id: "olive", name: "橄榄绿", status: "ready", userConfirmedHex: "#6E6E53", colorSelectionMode: "uniform_override", cropImage: image, colorRegions: [{ part: "侧边蕾丝带", colorName: "旧金色", hex: "#C9A961", confidence: .9 }] };
  await db.updateProject(p.id, { targetColors: [color] });
  let calls = 0;
  const profile: ColorVariantColorProfile = { primaryColor: "橄榄绿", primaryHex: "#747754", trimColors: [{ part: "侧边蕾丝带", colorName: "白色", hex: "#F5F3ED" }], confidence: .95, conflicts: [] };
  const analyze = async (references: Array<{ path: string }>) => { calls++; assert.deepEqual(references.map(item => item.path), [image]); return profile; };
  const updated = await ensureRecolorRegionAnalysis(p.id, color.id, analyze);
  assert.equal(calls, 1);
  assert.equal(updated.userConfirmedHex, "#6E6E53");
  assert.equal(buildRecolorTask(updated, "裤子").colorMap["侧边蕾丝带"], "#F5F3ED");
  assert.ok((await db.getProject(p.id))!.targetColors![0].referenceRegionAnalysis?.signature);
  await ensureRecolorRegionAnalysis(p.id, color.id, analyze);
  assert.equal(calls, 1);
  const changedBytes = await sharp({ create: { width: 120, height: 240, channels: 3, background: "#747754" } }).jpeg().toBuffer();
  await writeFile(path.join(root, "images", ...image.slice("/api/files/".length).split("/").map(decodeURIComponent)), changedBytes);
  await ensureRecolorRegionAnalysis(p.id, color.id, analyze);
  assert.equal(calls, 2, "相同 URL 的图片内容变化也会重新识别");

  await db.updateProject(p.id, { targetColors: [color] });
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, color.id, async () => ({ ...profile, confidence: .5 })), /尚未可靠识别/);
  assert.equal((await db.getProject(p.id))!.targetColors![0].referenceRegionAnalysis, undefined);
  assert.match((await db.getProject(p.id))!.targetColors![0].referenceRegionReview!.issues.join("；"), /识别把握不足/);
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, color.id, async () => ({ ...profile, trimColors: [{ part: "条纹", colorName: "白", hex: "#FFFFFF" }] })), /尚未可靠识别/);
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, color.id, async () => {
    await db.updateProject(p.id, { targetColors: [{ ...color, userConfirmedHex: "#000000" }] }); return profile;
  }), /识别期间参考图、轮次或目标配色已变化/);
  assert.equal((await db.getProject(p.id))!.targetColors![0].userConfirmedHex, "#000000");
  const pure: TargetColor = { id: "pure", name: "酒红", userConfirmedHex: "#7D404F", cropImage: image, status: "ready", isUniformColor: false,
    colorRegions: [{ part: "纽扣", colorName: "金色", hex: "#C9A961", confidence: .9 }] };
  await db.updateProject(p.id, { targetColors: [pure] });
  const pureResult = await ensureRecolorRegionAnalysis(p.id, pure.id, async () => ({ primaryColor: "酒红", primaryHex: "#7D404F", isUniformColor: true,
    buttonColors: [{ part: "纽扣", colorName: "金", hex: "#C9A961" }], confidence: .95, conflicts: [] }));
  assert.deepEqual(pureResult.colorMap, { mainBody: "#7D404F", buttons: "#C9A961" });
  assert.deepEqual(pureResult.colorRegions, []);
  assert.equal(pureResult.isUniformColor, true);
  await db.updateProject(p.id, { targetColors: [{ ...pure, colorRegions: undefined }] });
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, pure.id, async () => ({ primaryHex: "#7D404F", isUniformColor: false, confidence: .95 })), /也没有可靠的局部配色/);
  assert.deepEqual(await db.listOperations(p.id), []);
  await db.updateProject(p.id, { targetColors: [pure] });
  const firstRound = await db.startRecolorRound(p.id);
  let roundCalls = 0;
  const roundAnalyze = async () => { roundCalls++; return { primaryHex: "#7D404F", isUniformColor: true, confidence: .95 }; };
  await ensureRecolorRegionAnalysis(p.id, pure.id, roundAnalyze, { roundId: firstRound.recolorRound!.id, area: "下装" });
  await ensureRecolorRegionAnalysis(p.id, pure.id, roundAnalyze, { roundId: firstRound.recolorRound!.id, area: "下装" });
  assert.equal(roundCalls, 1, "同一轮可以使用本轮已完成的识别");
  const secondRound = await db.startRecolorRound(p.id);
  await ensureRecolorRegionAnalysis(p.id, pure.id, roundAnalyze, { roundId: secondRound.recolorRound!.id, area: "下装" });
  assert.equal(roundCalls, 2, "同一参考图在下一轮也必须重新识别");

  // ZS01211 历史预检把这两条“相邻衣物可以区分”的观察误放进 conflicts。
  // 用同样的内容复现旧拒绝，再校验采用明确目标归属的新格式。
  for (const sample of [
    { id: "black", name: "纯黑色", selected: "#000000", observed: "#1A1A1A", uniform: false,
      note: "图中存在三件不同颜色的衣物悬挂在一起（白色、黑色、米白色），中央黑色上衣为当前分析目标，左右两侧衣物不纳入配色档案" },
    { id: "warm-white", name: "暖白色（2）", selected: "#FFFCF5", observed: "#F5F5F5", uniform: true,
      note: "图片左侧边缘出现黑色衣物，但该黑色衣物与中央白色上衣明显分离，可清晰区分当前分析目标为右侧白色上衣" },
  ]) {
    const currentColor: TargetColor = { id: sample.id, name: sample.name, userConfirmedHex: sample.selected,
      status: "ready", cropImage: image, colorSelectionMode: "uniform_override", manualReviewConfirmed: true,
      recolorRoundId: secondRound.recolorRound!.id };
    await db.updateProject(p.id, { targetColors: [currentColor] });
    const legacyProfile = { primaryHex: sample.observed, isUniformColor: sample.uniform, conflicts: [sample.note], confidence: .92 };
    const context = { roundId: secondRound.recolorRound!.id, area: "上衣" };
    await assert.rejects(ensureRecolorRegionAnalysis(p.id, sample.id, async () => legacyProfile, context), /尚未可靠识别/);
    const evidence = { targetIsolation: "separable", fabricColors: "uniform", observations: [sample.note] } as const;
    await assert.rejects(ensureRecolorRegionAnalysis(p.id, sample.id, async () => ({
      ...legacyProfile, isUniformColor: false, conflicts: [], referenceEvidence: { ...evidence, observations: [...evidence.observations] },
    }), context), /相互矛盾/);
    await assert.rejects(ensureRecolorRegionAnalysis(p.id, sample.id, async () => ({
      ...legacyProfile, isUniformColor: true, conflicts: [], referenceEvidence: { targetIsolation: "ambiguous", fabricColors: "uniform" },
    }), context), /无法可靠分开/);
    const accepted = await ensureRecolorRegionAnalysis(p.id, sample.id, async () => ({
      primaryHex: sample.observed, confidence: .92, conflicts: [], referenceEvidence: { ...evidence, observations: [...evidence.observations] },
    }), context);
    assert.equal(buildRecolorTask(accepted, "上衣").colorMap.mainBody, sample.selected);
    assert.equal(accepted.isUniformColor, true);
    assert.equal(accepted.referenceRegionReview, undefined);
  }

  const coldWhite: TargetColor = { id: "cold-white", name: "冷白色", status: "ready", cropImage: image,
    userConfirmedHex: "#F5F8FF", colorSelectionMode: "uniform_override", recolorRoundId: secondRound.recolorRound!.id };
  const coldContext = { roundId: secondRound.recolorRound!.id, area: "上衣" };
  await db.updateProject(p.id, { targetColors: [coldWhite] });
  // 线上记录只有“五金配色格式不正确”，这里模拟该字段的不完整返回。
  const coldProfile = {
    referenceEvidence: { targetIsolation: "separable", fabricColors: "uniform", observations: ["相邻衣物可以分开"] },
    primaryHex: "#FAFAFA",
    buttonColors: [{ part: "前襟纽扣", colorName: "银色", hex: "#B0B7BC" }, { part: "拉链", colorName: "白色", hex: null }, "无法确认"],
    confidence: .92,
  };
  assert.throws(() => parseColorVariantProfile({ ...coldProfile, trimColors: [{ part: "蕾丝", colorName: "白色", hex: "invalid" }] }), /颜色色号格式不正确/);
  assert.throws(() => parseColorVariantProfile({ ...coldProfile, conflicts: { ambiguous: true } }), /参考图待确认事项应为列表/);
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, coldWhite.id, async () => parseColorVariantProfile({
    ...coldProfile, conflicts: ["前襟白色蕾丝与透底颜色无法分开"],
  }), coldContext), /前襟白色蕾丝与透底颜色无法分开/);
  const acceptedCold = await ensureRecolorRegionAnalysis(p.id, coldWhite.id, async () => parseColorVariantProfile(coldProfile), coldContext);
  assert.deepEqual(acceptedCold.referenceRegionAnalysis?.profile.buttonColors, [
    { part: "前襟纽扣", colorName: "银色", hex: "#B0B7BC" }, { part: "拉链", colorName: "白色" },
  ]);
  assert.match(acceptedCold.referenceRegionAnalysis?.profile.referenceEvidence?.observations?.join(" ") || "", /五金配色返回格式不完整/);
  const coldTask = buildRecolorTask(acceptedCold, "上衣");
  assert.deepEqual(coldTask.buttons, { mode: "preserve" });
  assert.deepEqual(coldTask.colorMap, { mainBody: "#F5F8FF" });

  const lace = { ...color, recolorRoundId: secondRound.recolorRound!.id };
  const laceContext = { roundId: secondRound.recolorRound!.id, area: "裤子" };
  await db.updateProject(p.id, { targetColors: [lace] });
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, lace.id, async () => ({
    ...profile, referenceEvidence: { targetIsolation: "isolated", fabricColors: "uniform" },
  }), laceContext), /单色，但清单中有独立的面料辅色/);
  await assert.rejects(ensureRecolorRegionAnalysis(p.id, lace.id, async () => ({
    ...profile, referenceEvidence: { targetIsolation: "isolated", fabricColors: "uncertain" },
  }), laceContext), /尚未确认的局部配色/);
  const acceptedLace = await ensureRecolorRegionAnalysis(p.id, lace.id, async () => ({
    ...profile, referenceEvidence: { targetIsolation: "isolated", fabricColors: "mapped" },
  }), laceContext);
  assert.equal(buildRecolorTask(acceptedLace, "裤子").colorMap["侧边蕾丝带"], "#F5F3ED");
});
