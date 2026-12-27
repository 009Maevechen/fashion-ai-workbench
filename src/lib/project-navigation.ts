import type { Project, StepStatus } from "@/lib/db";

export const PROJECT_SEGMENTS = ["details", "tryon", "pose", "recolor", "final"] as const;
export type ProjectSegment = (typeof PROJECT_SEGMENTS)[number];

export function projectModuleHref(segment: string, currentProjectId: string) {
  if (!PROJECT_SEGMENTS.includes(segment as ProjectSegment)) return null;
  return currentProjectId ? `/projects/${currentProjectId}/${segment}` : `/workbench/${segment}`;
}

export function projectStepHref(projectId: string, step: number) {
  const segment = PROJECT_SEGMENTS[step - 1] || PROJECT_SEGMENTS[0];
  return `/projects/${projectId}/${segment}`;
}

export function projectStepFromPath(pathname: string, fallback: number) {
  const segment = pathname.split("/")[3];
  const routeStep = PROJECT_SEGMENTS.indexOf(segment as ProjectSegment) + 1;
  return routeStep || Math.min(Math.max(fallback || 1, 1), PROJECT_SEGMENTS.length);
}

export function projectResumeHref(project: Pick<Project, "id" | "currentStep" | "stepStatuses">) {
  const needsAttention = PROJECT_SEGMENTS.findIndex((_, index) =>
    ["failed", "needs_redo", "stale", "awaiting_confirmation", "partial_success"].includes(
      project.stepStatuses?.[String(index + 1)] || "",
    ),
  );
  return projectStepHref(project.id, needsAttention >= 0 ? needsAttention + 1 : project.currentStep);
}

export function workbenchSkuHref(sku: string) {
  return `/workbench?sku=${encodeURIComponent(sku)}#sku-project-list`;
}

export const PROJECT_MODULE_LABELS: Record<ProjectSegment, string> = {
  details: "商品资料", tryon: "服装换装", pose: "三种姿势", recolor: "服装复色", final: "最终结果",
};
export const PROJECT_STEP_LABELS: Record<StepStatus, string> = {
  not_started: "未开始", ready: "可开始", generating: "生成中", partial_success: "部分成功",
  awaiting_confirmation: "待确认", confirmed: "已确认", failed: "失败", needs_redo: "细节需重做",
  stale: "需复核", completed: "已完成",
};
