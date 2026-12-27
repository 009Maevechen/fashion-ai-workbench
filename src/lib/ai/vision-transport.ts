import http from "node:http";
import https from "node:https";
import { createProxyAwareTlsConnection, resolveHttpProxyForUrl } from "./network-proxy";

export type VisionTransportTiming = {
  startedAt: number;
  headersAt?: number;
  firstByteAt?: number;
  completedAt?: number;
};

export type VisionTransportOptions = {
  timeoutMs: number;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  timing?: VisionTransportTiming;
};

export function visionTimeoutMs(runtime: { syc?: { timeoutSeconds: number } }) {
  const seconds = runtime.syc?.timeoutSeconds;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : runtime.syc ? 600_000 : 180_000;
}

export function visionStreamEnabled(runtime: { type: string; syc?: { stream: boolean } }) {
  return runtime.type === "syc-openai-compatible" && runtime.syc?.stream === true;
}

function timeoutError(kind: "connect" | "idle" | "total", milliseconds: number) {
  const label = { connect: "建立连接", idle: "等待响应数据", total: "总等待" }[kind];
  const error = new Error(`模型服务${label}超时（${milliseconds / 1000} 秒）`);
  error.name = "TimeoutError";
  Object.assign(error, {
    code: kind === "connect" ? "VISION_CONNECT_TIMEOUT" : "VISION_RESPONSE_TIMEOUT",
  });
  return error;
}

/**
 * 独立连接在收到响应头时就返回 Response，不再等响应体结束后假装收到响应头。
 * 总时限覆盖连接、等待首段数据和完整响应；空闲时限只统计相邻数据间的等待。
 * 此函数不重试，也不读取或记录请求内容、Authorization 或响应正文。
 */
export function freshVisionFetch(
  urlValue: string,
  init: RequestInit,
  options: VisionTransportOptions,
): Promise<Response> {
  const url = new URL(urlValue);
  if (!["https:", "http:"].includes(url.protocol))
    return Promise.reject(new Error("模型服务只支持 HTTP 或 HTTPS 地址"));
  if (init.body && typeof init.body !== "string" && !Buffer.isBuffer(init.body))
    return Promise.reject(new Error("模型请求包含不支持的请求体格式"));
  const transport = url.protocol === "https:" ? https : http;
  const timing = options.timing || { startedAt: Date.now() };
  const connectMs = Math.min(options.connectTimeoutMs ?? 30_000, options.timeoutMs);
  const idleMs = options.idleTimeoutMs ?? options.timeoutMs;
  return new Promise<Response>((resolve, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(connectTimer);
      clearTimeout(totalTimer);
      request.setTimeout(0);
      timing.completedAt = Date.now();
      if (error) {
        controller?.error(error);
        reject(error);
      } else controller?.close();
    };
    const proxyUrl = url.protocol === "https:" ? resolveHttpProxyForUrl(url.toString()) : undefined;
    const request = transport.request(url, {
      method: init.method || "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      agent: false,
      ...(proxyUrl ? { createConnection: createProxyAwareTlsConnection(proxyUrl, connectMs) } : {}),
      signal: init.signal ?? undefined,
    });
    request.once("error", (error) => finish(error));
    request.once("response", (response) => {
      timing.headersAt = Date.now();
      clearTimeout(connectTimer);
      const headers = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
        else if (value !== undefined) headers.set(name, String(value));
      }
      response.once("error", (error) => finish(error));
      response.once("aborted", () => finish(new Error("模型服务响应体未完成即关闭（ECONNRESET）")));
      response.once("end", () => finish());
      const status = response.statusCode || 500;
      const noBody = init.method === "HEAD" || status === 204 || status === 205 || status === 304;
      const body = noBody ? null : new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
          response.on("data", (chunk: Buffer) => {
            if (finished) return;
            if (chunk.length) timing.firstByteAt ??= Date.now();
            streamController.enqueue(new Uint8Array(chunk));
            if ((streamController.desiredSize ?? 1) <= 0) response.pause();
          });
        },
        pull() { response.resume(); },
        cancel() {
          // 取消后不能再向已取消的 Web Stream 发送 error/close。
          controller = undefined;
          finish();
          response.destroy();
          request.destroy();
        },
      });
      resolve(new Response(body, { status, statusText: response.statusMessage, headers }));
      if (noBody) response.resume();
    });
    request.once("socket", (socket) => {
      socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => {
        clearTimeout(connectTimer);
      });
    });
    const connectTimer = setTimeout(() => request.destroy(timeoutError("connect", connectMs)), connectMs);
    const totalTimer = setTimeout(() => request.destroy(timeoutError("total", options.timeoutMs)), options.timeoutMs);
    request.setTimeout(idleMs, () => request.destroy(timeoutError("idle", idleMs)));
    if (init.body) request.write(init.body);
    request.end();
  });
}
