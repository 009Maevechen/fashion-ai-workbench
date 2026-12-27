"use client";
import { useState } from "react";
import type { Job, Project } from "@/lib/db";
import ExternalRepairDialog from "./ExternalRepairDialog";

/**
 * 统一的外部局部返修能力 hook：管理返修对话框打开状态与结果回调。
 * 复用于换装 / 三姿势 / 复色 / 交付画廊等所有出图步骤。
 */
export function useInpaint({
  project,
  sourceStep,
  submit,
  onResult,
}: {
  project: Project;
  sourceStep: Job["workflow"];
  submit?: (url: string, body: unknown) => Promise<unknown>;
  onResult?: (job: Job) => void;
}) {
  void submit;
  const [repairJob, setRepairJob] = useState<Job | null>(null);

  function openInpaint(job: Job) {
    setRepairJob(job);
  }
  function closeInpaint() {
    setRepairJob(null);
  }

  const dialog = repairJob ? (
    <ExternalRepairDialog
      project={project}
      job={repairJob}
      sourceStep={sourceStep}
      onSaved={(savedJob) => onResult?.(savedJob)}
      onClose={closeInpaint}
    />
  ) : null;

  return { openInpaint, closeInpaint, dialog };
}
