import "server-only";
import { getJob, getProject, patchJob, type GarmentConsistencyCheck, type Job, type Project } from "../db";
import { poseConsistencyJobPatch } from "../pose-task-contract";
import { checkGarmentConsistency, type QcCheckScope } from "./garment-consistency";
import { appendQcStageDiagnostic } from "./qc-diagnostics";

const MAX_QC_CONCURRENCY = Math.max(1, Math.min(4, Number(process.env.QC_MAX_CONCURRENCY) || 2));

let activeQcCount = 0;
const qcWaitQueue: Array<() => void> = [];

async function acquireQcSlot(): Promise<() => void> {
  if (activeQcCount < MAX_QC_CONCURRENCY) {
    activeQcCount++;
    return releaseQcSlot;
  }
  await new Promise<void>((resolve) => qcWaitQueue.push(resolve));
  activeQcCount++;
  return releaseQcSlot;
}

function releaseQcSlot() {
  activeQcCount = Math.max(0, activeQcCount - 1);
  const next = qcWaitQueue.shift();
  if (next) next();
}

export type QcCallbackSnapshot = {
  outputImage: string;
  startedAtMs: number;
};

/**
 * 防止旧任务或旧图片的延迟质检回调覆盖新版质检、已取消状态或换图后的结果。
 */
export function shouldApplyQcCallback(latest: Job | undefined, snapshot: QcCallbackSnapshot): boolean {
  if (!latest) return false;
  if (latest.outputImages[0] !== snapshot.outputImage) return false;
  if (latest.status === "stale" || latest.status === "interrupted") return false;
  const latestCheckedMs = latest.consistencyCheck?.checkedAt ? Date.parse(latest.consistencyCheck.checkedAt) : NaN;
  if (Number.isFinite(latestCheckedMs) && latestCheckedMs > snapshot.startedAtMs) return false;
  return true;
}

function buildNonPoseQcPatch(job: Job, result: GarmentConsistencyCheck): Partial<Job> {
  const label = job.workflow === "tryon" ? "换装细节校验" : job.workflow === "recolor" ? "复色校验" : "服装校验";
  const priorLocalIssues = (job.qualityIssues || []).filter(
    (issue) => !issue.startsWith(`${label}：`) && !issue.startsWith("复色一致性自动校验不可用："),
  );
  const issues =
    result.status === "passed"
      ? priorLocalIssues
      : [...new Set([...priorLocalIssues, ...result.issues.map((issue) => `${label}：${issue}`)])];
  const blocking = result.status === "failed" || result.status === "needs_redo";

  // 人工已确认的任务只更新质检报告，绝不降级 confirmed 状态
  if (job.status === "confirmed") {
    return { consistencyCheck: result, qualityIssues: issues.length ? issues : undefined };
  }

  if (job.workflow === "tryon") {
    if (blocking) {
      return {
        consistencyCheck: result,
        status: "needs_redo",
        requestStatus: "needs_redo",
        phase: "success",
        qcStatus: "FAIL",
        errorMessage: `${label}未通过：${result.summary}`,
        qualityIssues: issues,
      };
    }
    if (result.status === "needs_review") {
      return {
        consistencyCheck: result,
        status: "needs_review",
        requestStatus: "needs_review",
        phase: "success",
        qcStatus: "NEEDS_REVIEW",
        qualityIssues: issues,
      };
    }
    return {
      consistencyCheck: result,
      phase: "success",
      qcStatus: job.qcStatus === "FAIL" ? "FAIL" : "PASS",
      qualityIssues: issues.length ? issues : undefined,
    };
  }

  if (job.workflow === "recolor") {
    const localCheck = job.recolorColorCheck;
    const localConflictRegions =
      localCheck?.regionChecks
        ?.filter((item) => item.status === "fail" || item.status === "insufficient_samples")
        .map((item) => item.label) || [];
    const hasLocalVisualConflict = result.status === "passed" && localCheck && !localCheck.passed;
    if (hasLocalVisualConflict) {
      // 本地颜色检测与 AI 视觉检测冲突时：保留两项真实结果与冲突部位，转为待人工复核而非直接硬判重做。
      const conflictHint = `质检结果冲突（AI视觉检测通过，本地Lab/ΔE00检测发现偏差${localConflictRegions.length ? `：${localConflictRegions.join("、")}` : ""}）：请结合成片放大复核`;
      return {
        consistencyCheck: result,
        status: "needs_review",
        requestStatus: "needs_review",
        phase: "success",
        qcStatus: "NEEDS_REVIEW",
        error: undefined,
        errorMessage: conflictHint,
        qualityIssues: [...new Set([conflictHint, ...issues])],
      };
    }
    if (blocking) {
      return {
        consistencyCheck: result,
        status: "needs_redo",
        requestStatus: "needs_redo",
        phase: "success",
        qcStatus: "FAIL",
        error: `自动复色校验失败：${result.summary}`,
        errorMessage: `自动复色校验失败：${result.summary}`,
        qualityIssues: issues,
      };
    }
    if (result.status === "needs_review") {
      return {
        consistencyCheck: result,
        status: "needs_review",
        requestStatus: "needs_review",
        phase: "success",
        qcStatus: "NEEDS_REVIEW",
        qualityIssues: issues,
      };
    }
    return {
      consistencyCheck: result,
      phase: "success",
      qcStatus: job.qcStatus === "FAIL" ? "FAIL" : "PASS",
      qualityIssues: issues.length ? issues : undefined,
    };
  }

  return { consistencyCheck: result, phase: "success" };
}

const inFlightQcChecks = new Map<string, Promise<GarmentConsistencyCheck>>();

export function activeInFlightQcCount() {
  return inFlightQcChecks.size;
}

/**
 * 自动质检与手动复检统一入口：
 * - 同任务同检查项在途去重（连续点击不重复排队、不重复计费）
 * - 受控并发，避免质检挤占生图额度
 * - 写回前校验任务版本，防止延迟回调覆盖新状态或已确认结果
 */
export async function runUnifiedConsistencyCheck(
  projectOrId: Project | string,
  jobId: string,
  options: { scope?: QcCheckScope; trigger?: "auto" | "manual"; subcheckTimeoutMs?: number } = {},
): Promise<GarmentConsistencyCheck> {
  const scope: QcCheckScope = options.scope || "full";
  const trigger = options.trigger || "manual";
  const fullKey = `${jobId}:full`;
  const scopeKey = `${jobId}:${scope}`;

  const existing = inFlightQcChecks.get(fullKey) || inFlightQcChecks.get(scopeKey);
  if (existing) {
    const projectId = typeof projectOrId === "string" ? projectOrId : projectOrId.id;
    void appendQcStageDiagnostic({
      workflow: "qc",
      projectId,
      jobId,
      checkItem: "qc_dedup_hit",
      outcome: "dedup_hit",
      scope,
      note: `reused_inflight_${trigger}`,
    });
    return existing;
  }

  const task = (async (): Promise<GarmentConsistencyCheck> => {
    const project = typeof projectOrId === "string" ? await getProject(projectOrId) : projectOrId;
    if (!project) throw new Error("商品项目不存在");
    const initialJob = await getJob(jobId);
    if (!initialJob || initialJob.projectId !== project.id) {
      throw new Error("生成任务不存在或不属于当前项目");
    }
    const outputImage = initialJob.outputImages[0];
    if (!outputImage) throw new Error("该任务还没有可检测的生成结果");

    const snapshot: QcCallbackSnapshot = {
      outputImage,
      startedAtMs: Date.now(),
    };

    const release = await acquireQcSlot();
    const runStarted = Date.now();
    try {
      // 仅对活跃中的自动质检任务标记 qc_running，避免改动已审核/已失败任务的展示状态
      if (initialJob.status === "generating") {
        await patchJob(jobId, { phase: "qc_running" }).catch(() => {});
      }
      void appendQcStageDiagnostic({
        workflow: initialJob.workflow,
        projectId: project.id,
        jobId: initialJob.id,
        slot: initialJob.slot,
        checkItem: "qc_start",
        outcome: "ok",
        scope,
        note: trigger,
      });

      const result = await checkGarmentConsistency(project, initialJob, {
        scope,
        subcheckTimeoutMs: options.subcheckTimeoutMs,
      });

      const latest = await getJob(jobId);
      if (!shouldApplyQcCallback(latest, snapshot)) {
        void appendQcStageDiagnostic({
          workflow: initialJob.workflow,
          projectId: project.id,
          jobId: initialJob.id,
          slot: initialJob.slot,
          checkItem: "qc_stale_ignored",
          durationMs: Date.now() - runStarted,
          outcome: "stale_ignored",
          scope,
        });
        return latest?.consistencyCheck || result;
      }

      const qcDurationMs = Date.now() - runStarted;
      const patch =
        latest!.workflow === "pose"
          ? poseConsistencyJobPatch(latest!, result)
          : buildNonPoseQcPatch(latest!, result);
      await patchJob(jobId, {
        ...patch,
        timing: {
          ...(latest!.timing || {}),
          qcMs: qcDurationMs,
        },
      });

      void appendQcStageDiagnostic({
        workflow: initialJob.workflow,
        projectId: project.id,
        jobId: initialJob.id,
        slot: initialJob.slot,
        checkItem: "qc_write",
        durationMs: Date.now() - runStarted,
        outcome: "ok",
        model: result.model,
        scope,
        note: result.status,
      });

      return patch.consistencyCheck || result;
    } catch (error) {
      if (trigger === "auto") {
        const latest = await getJob(jobId);
        if (shouldApplyQcCallback(latest, snapshot)) {
          const prefix =
            latest!.workflow === "pose"
              ? "三姿势一致性自动校验不可用："
              : latest!.workflow === "recolor"
                ? "复色一致性自动校验不可用："
                : "一致性自动校验不可用：";
          await patchJob(jobId, {
            status: latest!.status === "confirmed" ? "confirmed" : latest!.qcStatus === "FAIL" ? "needs_redo" : "needs_review",
            requestStatus: latest!.status === "confirmed" ? "confirmed" : latest!.qcStatus === "FAIL" ? "needs_redo" : "needs_review",
            phase: "success",
            qcStatus: latest!.qcStatus === "FAIL" ? "FAIL" : "NEEDS_REVIEW",
            qualityIssues: [
              ...(latest!.qualityIssues || []),
              `${prefix}${error instanceof Error ? error.message : "未知错误"}`,
            ],
          }).catch(() => {});
        }
      }
      throw error;
    } finally {
      release();
    }
  })().finally(() => {
    inFlightQcChecks.delete(scopeKey);
  });

  inFlightQcChecks.set(scopeKey, task);
  return task;
}
