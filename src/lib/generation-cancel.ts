import type {Job} from "./db";
import type {WorkflowType} from "./ai/types";

// 运行中的阶段：这些阶段内点击「暂停生图」会立即标记中断。
export const RUNNING_PHASES = ["queued", "uploading", "submitting", "waiting_provider", "downloading", "validating", "optimizing", "saving", "generating"] as const;

export function isJobRunning(job: Job): boolean {
  if ((job.phase && RUNNING_PHASES.includes(job.phase as (typeof RUNNING_PHASES)[number])) || job.status === "generating" || job.status === "queued") return true;
  return false;
}

export function isWorkflowGenerating(jobs: Job[], workflow: WorkflowType): boolean {
  return jobs.some((job) => job.workflow === workflow && isJobRunning(job));
}

// 取消标记按“任务编号”记录，而不是按项目+工作流：暂停只作用于当时已存在的任务，
// 之后重新开始的一批有新的任务编号，不会被旧的取消影响，旧任务也不会因重新开始而恢复。
type CancelRuntime = typeof globalThis & { __workbenchCancelledOperations?: Set<string> };

const cancelled = () => {
  const runtime = globalThis as CancelRuntime;
  return (runtime.__workbenchCancelledOperations ??= new Set<string>());
};

export function markOperationsCancelled(operationIds: Iterable<string>) {
  for (const id of operationIds) cancelled().add(id);
}

export function isOperationCancelled(operationId?: string) {
  return Boolean(operationId && cancelled().has(operationId));
}

/** 任务彻底结束（或确认不会再执行）后释放标记，避免集合无限增长。 */
export function releaseOperationCancellation(operationId: string) {
  cancelled().delete(operationId);
}
