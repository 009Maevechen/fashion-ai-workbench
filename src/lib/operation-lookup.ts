import type { Job, Operation } from "./db";

/**
 * 找到生成任务对应的原始请求。优先用请求里记录的任务编号；旧数据里，应用中途重启或
 * 生成后质检未结束的请求没有写入任务编号，这时只接受同一项目、同一流程（复色还要同一颜色）
 * 中，在该任务开始之前创建的最近一次请求，并且那次请求必须一个任务编号都没记录，避免认错请求。
 */
export function findOperationForJob(
  job: Pick<Job, "id" | "projectId" | "workflow" | "startedAt" | "targetColorId" | "colorName">,
  operations: Operation[],
) {
  const linked = operations.find((item) => item.jobIds.includes(job.id));
  if (linked) return linked;
  if (!job.startedAt) return undefined;
  const sameScope = operations
    .filter((item) => item.projectId === job.projectId && item.workflow === job.workflow)
    .filter((item) => item.createdAt <= job.startedAt!)
    .filter((item) => {
      if (job.workflow !== "recolor") return true;
      const payload = (item.payload || {}) as Record<string, unknown>;
      if (typeof payload.targetColorId === "string" && payload.targetColorId)
        return payload.targetColorId === job.targetColorId;
      return String(payload.colorName || "").trim() === String(job.colorName || "").trim();
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const nearest = sameScope[0];
  return nearest && nearest.jobIds.length === 0 ? nearest : undefined;
}
