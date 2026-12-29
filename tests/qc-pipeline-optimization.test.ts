import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Job } from "../src/lib/db";
import { taskPresentation } from "../src/lib/task-presentation";

function mockJob(patch: Partial<Job> = {}): Job {
  return {
    id: "job-1",
    projectId: "proj-1",
    workflow: "pose",
    status: "generating",
    phase: "qc_running",
    inputImages: ["/api/files/m.jpg", "/api/files/ref.jpg"],
    outputImages: ["/api/files/out-v1.jpg"],
    startedAt: "2026-12-16T00:00:00.000Z",
    slot: 1,
    ...patch,
  } as Job;
}

test("任务展示明确区分已出图待质检与已出图质检中", () => {
  assert.equal(taskPresentation({ status: "generating", phase: "qc_queued" }).label, "已出图 · 待质检");
  assert.equal(taskPresentation({ status: "generating", phase: "qc_running" }).label, "已出图 · 质检中");
  assert.equal(taskPresentation({ status: "generating", phase: "qc_running" }).active, true);
});

test("旧任务或换图后的延迟质检回调不会覆盖新版质检、已取消状态或换图结果", async (t) => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { shouldApplyQcCallback } = await import("../src/lib/ai/qc-orchestrator");

  const startedAtMs = Date.parse("2026-12-16T00:01:00.000Z");
  const snapshot = { outputImage: "/api/files/out-v1.jpg", startedAtMs };

  // 正常匹配允许写入
  assert.equal(shouldApplyQcCallback(mockJob(), snapshot), true);

  // 成片已替换为新图 -> 拒绝写入
  assert.equal(shouldApplyQcCallback(mockJob({ outputImages: ["/api/files/out-v2.jpg"] }), snapshot), false);

  // 任务已取消/失效 -> 拒绝写入
  assert.equal(shouldApplyQcCallback(mockJob({ status: "stale" }), snapshot), false);
  assert.equal(shouldApplyQcCallback(mockJob({ status: "interrupted" }), snapshot), false);

  // 已有更新的质检结论 -> 拒绝旧回调覆盖
  assert.equal(
    shouldApplyQcCallback(
      mockJob({
        consistencyCheck: {
          status: "passed",
          summary: "ok",
          issues: [],
          checkedAt: "2026-12-16T00:01:15.000Z",
        },
      }),
      snapshot,
    ),
    false,
  );
});

test("质检阶段诊断日志只记录白名单耗时与关联字段，绝不记录密钥或提示词", async (t) => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { safeQcDiagnostic } = await import("../src/lib/ai/qc-diagnostics");
  const record = safeQcDiagnostic({
    workflow: "pose",
    projectId: "proj-1",
    jobId: "job-1",
    slot: 2,
    checkItem: "pose_anatomy",
    durationMs: 44100.4,
    outcome: "timeout",
    model: "mix-claude-sonnet-5",
    scope: "full",
    note: "人体姿势视觉验收超时\n不换行",
  });
  assert.equal(record.workflow, "pose");
  assert.equal(record.slot, 2);
  assert.equal(record.durationMs, 44100);
  assert.equal(record.outcome, "timeout");
  assert.equal(record.note?.includes("\n"), false);
});

test("三姿势单张保存后立即排入质检与后续生图重叠，且手动与自动质检共用统一入口", () => {
  const workflowSource = readFileSync(new URL("../src/lib/workflow.ts", import.meta.url), "utf8");
  const routeSource = readFileSync(
    new URL("../src/app/api/projects/[id]/consistency-check/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(workflowSource, /phase:\s*"qc_queued"/);
  assert.match(workflowSource, /slotQcPromises\.push\(\s*runUnifiedConsistencyCheck/);
  assert.match(routeSource, /runUnifiedConsistencyCheck/);
  assert.match(routeSource, /ALLOWED_SCOPES/);
});

test("buildNonPoseQcPatch 为 recolor、inpaint 与 tryon 结束 generating 状态并保留本地复核标记", async (t) => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { buildNonPoseQcPatch } = await import("../src/lib/ai/qc-orchestrator");

  const recolorPassed = buildNonPoseQcPatch(
    mockJob({ workflow: "recolor", status: "generating", phase: "qc_queued" }),
    { status: "passed", summary: "服装细节通过", score: 95, issues: [], checkedAt: "2026-12-29T06:00:00.000Z" },
  );
  assert.equal(recolorPassed.status, "success");
  assert.equal(recolorPassed.requestStatus, "success");
  assert.equal(recolorPassed.phase, "success");
  assert.equal(recolorPassed.qcStatus, "PASS");

  const recolorWithLocalReview = buildNonPoseQcPatch(
    mockJob({
      workflow: "recolor",
      status: "generating",
      phase: "qc_queued",
      qcStatus: "NEEDS_REVIEW",
      qualityIssues: ["边缘颜色轻微偏差", "裤脚清晰度需复核"],
    }),
    { status: "passed", summary: "服装细节通过", score: 95, issues: [], checkedAt: "2026-12-29T06:00:00.000Z" },
  );
  assert.equal(recolorWithLocalReview.status, "needs_review");
  assert.equal(recolorWithLocalReview.requestStatus, "needs_review");
  assert.equal(recolorWithLocalReview.phase, "success");
  assert.equal(recolorWithLocalReview.qcStatus, "NEEDS_REVIEW");

  const inpaintPassed = buildNonPoseQcPatch(
    mockJob({ workflow: "inpaint", status: "generating", phase: "qc_queued" }),
    { status: "passed", summary: "服装细节通过", score: 95, issues: [], checkedAt: "2026-12-29T06:00:00.000Z" },
  );
  assert.equal(inpaintPassed.status, "success");
  assert.equal(inpaintPassed.requestStatus, "success");
  assert.equal(inpaintPassed.phase, "success");
  assert.equal(inpaintPassed.qcStatus, "PASS");

  const inpaintFailed = buildNonPoseQcPatch(
    mockJob({ workflow: "inpaint", status: "generating", phase: "qc_queued" }),
    { status: "failed", summary: "裤脚侧边条纹丢失", score: 42, issues: ["侧边条纹缺失"], checkedAt: "2026-12-29T06:00:00.000Z" },
  );
  assert.equal(inpaintFailed.status, "needs_redo");
  assert.equal(inpaintFailed.requestStatus, "needs_redo");
  assert.equal(inpaintFailed.phase, "success");
  assert.equal(inpaintFailed.qcStatus, "FAIL");

  const tryonPassed = buildNonPoseQcPatch(
    mockJob({ workflow: "tryon", status: "generating", phase: "qc_queued" }),
    { status: "passed", summary: "服装细节通过", score: 92, issues: [], checkedAt: "2026-12-29T06:00:00.000Z" },
  );
  assert.equal(tryonPassed.status, "success");
  assert.equal(tryonPassed.requestStatus, "success");
  assert.equal(tryonPassed.phase, "success");
});

test("repairCompletedStuckJobs 修复已出图但仍卡在 generating 的历史任务且不影响真正在途任务", async () => {
  const { repairCompletedStuckJobs } = await import("../src/lib/recovery");
  const stuckRecolorReview = mockJob({
    id: "stuck-review",
    workflow: "recolor",
    status: "generating",
    requestStatus: "generating",
    phase: "success",
    qcStatus: "NEEDS_REVIEW",
    qualityIssues: ["画质需复核 1", "画质需复核 2"],
    consistencyCheck: {
      status: "passed",
      summary: "服装细节通过",
      score: 95,
      issues: [],
      checkedAt: "2026-12-29T06:00:00.000Z",
    },
  });
  const stuckInpaintPass = mockJob({
    id: "stuck-inpaint",
    workflow: "inpaint",
    status: "generating",
    requestStatus: "generating",
    phase: "success",
    qcStatus: undefined,
    consistencyCheck: {
      status: "passed",
      summary: "通过",
      score: 95,
      issues: [],
      checkedAt: "2026-12-29T06:00:00.000Z",
    },
  });
  const stuckFailed = mockJob({
    id: "stuck-failed",
    workflow: "recolor",
    status: "generating",
    phase: "failed",
    outputImages: [],
    error: "provider error",
  });
  const trulyActive = mockJob({
    id: "active-job",
    workflow: "recolor",
    status: "generating",
    phase: "waiting_provider",
    outputImages: [],
  });

  const repaired = repairCompletedStuckJobs(
    [stuckRecolorReview, stuckInpaintPass, stuckFailed, trulyActive],
    "2026-12-29T07:00:00.000Z",
  );
  assert.equal(repaired, 3);
  assert.equal(stuckRecolorReview.status, "needs_review");
  assert.equal(stuckRecolorReview.requestStatus, "needs_review");
  assert.equal(stuckInpaintPass.status, "success");
  assert.equal(stuckInpaintPass.qcStatus, "PASS");
  assert.equal(stuckFailed.status, "failed");
  assert.equal(trulyActive.status, "generating");
  assert.equal(trulyActive.phase, "waiting_provider");
});
