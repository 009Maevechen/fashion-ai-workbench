import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { runtimeDataDir } from "../runtime-paths";

export type QcCheckItem =
  | "image_saved"
  | "qc_queued"
  | "qc_start"
  | "garment_vision"
  | "pose_anatomy"
  | "pose_skeleton"
  | "tryon_subject"
  | "recolor_group"
  | "qc_write"
  | "qc_timeout"
  | "qc_dedup_hit"
  | "qc_stale_ignored";

export type QcStageDiagnostic = {
  workflow: string;
  projectId: string;
  jobId: string;
  slot?: number;
  checkItem: QcCheckItem;
  durationMs?: number;
  outcome: "ok" | "timeout" | "error" | "dedup_hit" | "stale_ignored";
  model?: string;
  scope?: string;
  /** 简短的脱敏原因码，绝不记录密钥、完整提示词或图片内容 */
  note?: string;
};

const safeText = (value?: string) =>
  value ? value.replace(/[\r\n\u0000-\u001f]/g, " ").trim().slice(0, 140) : undefined;

export function safeQcDiagnostic(record: QcStageDiagnostic) {
  return {
    timestamp: new Date().toISOString(),
    workflow: safeText(record.workflow),
    projectId: safeText(record.projectId),
    jobId: safeText(record.jobId),
    ...(record.slot === undefined ? {} : { slot: record.slot }),
    checkItem: record.checkItem,
    ...(record.durationMs === undefined ? {} : { durationMs: Math.max(0, Math.round(record.durationMs)) }),
    outcome: record.outcome,
    ...(record.model ? { model: safeText(record.model) } : {}),
    ...(record.scope ? { scope: safeText(record.scope) } : {}),
    ...(record.note ? { note: safeText(record.note) } : {}),
  };
}

export async function appendQcStageDiagnostic(record: QcStageDiagnostic) {
  const configured = process.env.AI_STUDIO_LOG_DIR;
  const directory = configured && path.isAbsolute(configured) ? configured : runtimeDataDir();
  try {
    await fs.mkdir(directory, { recursive: true });
    await fs.appendFile(
      path.join(directory, "qc-stage-diagnostics.jsonl"),
      `${JSON.stringify(safeQcDiagnostic(record))}\n`,
      { mode: 0o600 },
    );
  } catch {
    // 诊断日志写入失败不得影响正常质检流程或触发重复请求
  }
}
