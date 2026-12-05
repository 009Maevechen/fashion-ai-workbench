import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { GarmentConsistencyCheck, Job } from "../src/lib/db";
import { poseConsistencyJobPatch } from "../src/lib/pose-task-contract";

test("人工审核可确认 AI 未通过的姿势，同时保留 AI 差异和复检前的人工决定", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "pose-manual-confirmation-"));
  process.env.AI_STUDIO_DATA_DIR = path.join(root, "data");
  process.env.AI_STUDIO_PROCESS_DIR = path.join(root, "process");
  const hook = registerHooks({ resolve(specifier, context, next) {
    return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
  } });
  t.after(async () => { hook.deregister(); await rm(root, { recursive: true, force: true }); });
  const db = await import("../src/lib/db");
  const { POST } = await import("../src/app/api/projects/[id]/confirm/route");
  const project = await db.createProject({ sku: "POSE-MANUAL", productName: "测试裤装", productType: "裤装" });
  const first = "/api/files/POSE-MANUAL/pose/first.jpg", second = "/api/files/POSE-MANUAL/pose/second.jpg";
  const issue = "参考图交叉迈步，结果双脚并排";
  const check: GarmentConsistencyCheck = { status: "failed", score: 95, checkedAt: project.createdAt,
    summary: issue, issues: [issue], poseAnatomy: { status: "failed", issues: [issue] } };
  const job = (slot: number, output: string): Job => ({ id: `pose-${slot}`, projectId: project.id, sku: project.sku,
    workflow: "pose", status: "needs_redo", qcStatus: "FAIL", slot, mode: "fast", startedAt: project.createdAt,
    model: "fixture", provider: "fixture", inputImages: [], outputImages: [output], promptVersion: "test", consistencyCheck: check });
  await db.addJob(job(1, first));
  await db.addJob(job(2, second));
  const confirm = (images: string[]) => POST(new Request("http://localhost/api/projects/confirm", {
    method: "POST", body: JSON.stringify({ workflow: "pose", images }),
  }), { params: Promise.resolve({ id: project.id }) });
  assert.equal((await confirm([first, second])).status, 400, "必须先人工审核");
  await db.updateProject(project.id, { poseReviewStates: { "1": "approved", "2": "approved" } });
  assert.equal((await confirm([first])).status, 400);
  assert.equal((await db.getJob("pose-1"))?.status, "needs_redo", "图数不足时不应提前改为已确认");
  assert.equal((await confirm([first, second])).status, 200);
  assert.deepEqual((await db.getProject(project.id))?.confirmedPoseImages, [first, second]);
  const approved = (await db.getJob("pose-1"))!;
  assert.equal(approved.status, "confirmed");
  assert.equal(approved.qcStatus, "FAIL");
  assert.deepEqual(approved.consistencyCheck, check);
  assert.ok(approved.qualityIssues?.some(item => item.includes("用户已人工审核并确认")));
  const rechecked = poseConsistencyJobPatch(approved, check);
  assert.equal(rechecked.status, "confirmed");
  assert.equal(rechecked.qcStatus, "FAIL");
});
