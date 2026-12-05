import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Job, TargetColor } from "../src/lib/db";
import { resetColorForRecolorRound, assertRecolorRound, manualRecolorButtonCheck, type RecolorRound } from "../src/lib/recolor-round";
import { buildRecolorTask, refreshRecolorPayload } from "../src/lib/recolor-task";
import { currentRecolorQcPrompt } from "../src/lib/ai/prompts/recolor-task";
import { recolorColorsWithSavedJobs, canManuallyConfirmRecolorJob } from "../src/lib/recolor-collection";

test("下装任务和质检使用同一份下装清单，不再要求圆领、袖窿或上衣变色", () => {
  const color: TargetColor = { id: "gray", name: "中灰", status: "ready", userConfirmedHex: "#6E7061",
    colorRegions: [{ part: "圆领领边", colorName: "灰", hex: "#6E7061", confidence: .9 },
      { part: "无袖袖窿包边", colorName: "灰", hex: "#6E7061", confidence: .9 },
      { part: "上衣下摆边", colorName: "灰", hex: "#6E7061", confidence: .9 },
      { part: "下装腰头", colorName: "灰", hex: "#6E7061", confidence: .9 },
      { part: "裤侧白色蕾丝", colorName: "白", hex: "#FFFFFF", confidence: .9 }], cropImage: "/api/files/gray.jpg" };
  const task = buildRecolorTask(color, "下装");
  assert.deepEqual(Object.keys(task.colorMap), ["mainBody", "下装腰头", "裤侧白色蕾丝"]);
  const qc = currentRecolorQcPrompt({ recolorTask: task } as Job);
  assert.doesNotMatch(qc, /圆领领边|无袖袖窿包边|上衣下摆边/);
  assert.match(qc, /裤侧白色蕾丝/);
});

test("新一轮保留人工色号与素材，重置旧分析、结果和验收结论", () => {
  const color: TargetColor = { id: "red", name: "酒红", userConfirmedHex: "#7D404F", status: "confirmed",
    cropImage: "/api/files/reference.jpg", poseResults: ["/api/files/old.jpg"], confirmedPoseResults: ["/api/files/old.jpg"],
    colorMap: { mainBody: "#FFFFFF", 圆领领边: "#FFFFFF" }, colorProfile: { primaryHex: "#FFFFFF" }, generationError: "旧错误" };
  const fresh = resetColorForRecolorRound(color, { id: "round-2", number: 2, startedAt: "2026-12-01T00:00:00Z" });
  assert.equal(fresh.userConfirmedHex, color.userConfirmedHex);
  assert.equal(fresh.cropImage, color.cropImage);
  assert.deepEqual(fresh.poseResults, []);
  assert.equal(fresh.colorMap, undefined);
  assert.equal(fresh.colorProfile, undefined);
  assert.equal(fresh.generationError, undefined);
  assert.equal(color.poseResults![0], "/api/files/old.jpg");
});

test("人工复核的纽扣轮廓只能用于同一轮次和完全相同的底图", () => {
  const image = "/api/files/pose.jpg", sourceHash = "source-hash";
  const round: RecolorRound = { id: "round-1", number: 1, startedAt: "2026-12-03T00:00:00Z",
    recognitionChecks: [{ image, sourceHash, manuallyLocated: true, model: "人工", checkedAt: "2026-12-03T00:00:00Z", passed: true,
      regions: { complete: true, confidence: 1, buttons: [{ polygon: [{x: .4, y: .4}, {x: .41, y: .4}, {x: .41, y: .41}] }] } }] };
  assert.equal(manualRecolorButtonCheck(round, round.id, image, sourceHash), round.recognitionChecks![0]);
  assert.equal(manualRecolorButtonCheck(round, "round-2", image, sourceHash), undefined);
  assert.equal(manualRecolorButtonCheck(round, round.id, "/api/files/different.jpg", sourceHash), undefined);
  assert.equal(manualRecolorButtonCheck(round, round.id, image, "different-content"), undefined);
});

test("原子创建轮次、保留历史、拒绝跨轮请求，活动任务期间不能开启下一轮", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "recolor-round-"));
  const old = process.env.AI_STUDIO_DATA_DIR;
  const oldProcess = process.env.AI_STUDIO_PROCESS_DIR;
  process.env.AI_STUDIO_DATA_DIR = root;
  process.env.AI_STUDIO_PROCESS_DIR = path.join(root, "process");
  const hook = registerHooks({ resolve(specifier, context, next) { return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context); } });
  t.after(async () => { hook.deregister(); if (old === undefined) delete process.env.AI_STUDIO_DATA_DIR; else process.env.AI_STUDIO_DATA_DIR = old; if(oldProcess===undefined)delete process.env.AI_STUDIO_PROCESS_DIR;else process.env.AI_STUDIO_PROCESS_DIR=oldProcess; await rm(root, { recursive: true, force: true }); });
  const db = await import("../src/lib/db");
  const p = await db.createProject({ sku: "ROUND-TEST", productName: "针织裤", productType: "裤装" });
  await db.updateProject(p.id, { targetColors: [{ id: "gray", name: "灰", hex: "#888888", status: "success", poseResults: ["/api/files/old.jpg"] }] });
  const oldJob = { id: "legacy", projectId: p.id, sku: p.sku, workflow: "recolor", slot: 1, targetColorId: "gray", status: "success",
    outputImages: ["/api/files/old.jpg"], inputImages: [], startedAt: "2026-11-30T00:00:00Z", provider: "offline", model: "offline", mode: "fast", promptVersion: "test" } as Job;
  await db.addJob(oldJob);
  const first = await db.startRecolorRound(p.id);
  const round1 = first.recolorRound!;
  assert.equal(round1.number, 1);
  assert.equal(first.currentStep, 4, "开启新轮次后继续制作应进入复色页");
  assert.equal((await db.listJobs({ projectId: p.id })).length, 1, "历史记录保留");
  assert.deepEqual(recolorColorsWithSavedJobs(first, [oldJob])[0].poseResults, [], "不能从历史自动恢复旧图");
  assert.equal(canManuallyConfirmRecolorJob(first.targetColors![0], oldJob, oldJob.outputImages[0]), false);
  const now = new Date().toISOString();
  await db.addOperation({ id: "active", projectId: p.id, workflow: "recolor", status: "running", payload: { projectId: p.id, recolorRoundId: round1.id }, jobIds: [], createdAt: now, updatedAt: now });
  await assert.rejects(db.startRecolorRound(p.id), /当前还有复色任务/);
  await db.patchOperation("active", { status: "success" });
  const second = await db.startRecolorRound(p.id);
  assert.equal(second.recolorRound!.number, 2);
  assert.throws(() => assertRecolorRound(second, round1.id), /轮次已变化/);
  assert.throws(() => refreshRecolorPayload({ recolorRoundId: round1.id, targetColorId: "gray" }, second), /轮次已变化/);
  await assert.rejects(db.addOperation({ id: "stale", projectId: p.id, workflow: "recolor", status: "queued", payload: { recolorRoundId: round1.id }, jobIds: [], createdAt: now, updatedAt: now }), /旧请求未提交/);
  assert.equal((await db.listOperations(p.id)).some(o => o.id === "stale"), false);
});
