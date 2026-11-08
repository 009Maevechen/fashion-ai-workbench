import fs from "node:fs/promises";
import path from "node:path";
import { runtimeDataDir } from "../runtime-paths";
import type { VisionTransportTiming } from "./vision-transport";

export type VisionRequestDiagnostic = {
  model: string;
  providerId: string;
  endpoint: "chat/completions" | "responses";
  stream: boolean;
  timeoutMs: number;
  queuedAt: number;
  timing: VisionTransportTiming;
  status?: number;
  requestId?: string;
  cache?: string;
  contentLength?: string;
  outcome: "success" | "http_error" | "transport_error";
};

const seconds = (from: number, to?: number) =>
  to === undefined ? "未收到" : `${((to - from) / 1000).toFixed(1)}s`;

export function visionRequestTrace(record: VisionRequestDiagnostic) {
  const { timing } = record;
  return `模型 ${record.model}，${record.stream ? "流式" : "非流式"}，超时 ${record.timeoutMs / 1000}s，排队 ${seconds(record.queuedAt, timing.startedAt)}，响应头 ${seconds(timing.startedAt, timing.headersAt)}，首段数据 ${seconds(timing.startedAt, timing.firstByteAt)}，总计 ${seconds(timing.startedAt, timing.completedAt)}，x-cache=${record.cache || "无"}，content-length=${record.contentLength || "无"}，request-id=${record.requestId || "无"}`;
}

/** 白名单字段：绝不保存密钥、请求体、图片、提示词或服务商返回的正文。 */
export function safeVisionDiagnostic(record: VisionRequestDiagnostic) {
  const safe = (value?: string) => value?.replace(/[\r\n\u0000-\u001f]/g, "").slice(0, 180);
  return {
    timestamp: new Date(record.timing.startedAt).toISOString(),
    providerId: safe(record.providerId), model: safe(record.model),
    endpoint: record.endpoint, stream: record.stream, timeoutMs: record.timeoutMs,
    queueMs: record.timing.startedAt - record.queuedAt,
    headersMs: record.timing.headersAt === undefined ? null : record.timing.headersAt - record.timing.startedAt,
    firstByteMs: record.timing.firstByteAt === undefined ? null : record.timing.firstByteAt - record.timing.startedAt,
    totalMs: (record.timing.completedAt ?? Date.now()) - record.timing.startedAt,
    status: record.status, requestId: safe(record.requestId),
    cache: safe(record.cache), contentLength: safe(record.contentLength), outcome: record.outcome,
  };
}

export async function appendVisionDiagnostic(record: VisionRequestDiagnostic) {
  const configured = process.env.AI_STUDIO_LOG_DIR;
  const directory = configured && path.isAbsolute(configured) ? configured : runtimeDataDir();
  try {
    await fs.mkdir(directory, { recursive: true });
    await fs.appendFile(path.join(directory, "vision-request-diagnostics.jsonl"),
      `${JSON.stringify(safeVisionDiagnostic(record))}\n`, { mode: 0o600 });
  } catch {
    // 请求已经发出，日志写入失败不能导致再次推理或把真实结果丢掉。
    console.warn("视觉请求诊断日志写入失败；没有重新提交模型请求");
  }
}
