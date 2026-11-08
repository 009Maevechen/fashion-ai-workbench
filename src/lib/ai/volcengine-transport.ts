export const VOLCENGINE_MIN_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
export const VOLCENGINE_TCP_KEEPALIVE_MS = 15 * 1000;

export function volcengineRequestTimeoutMs(configuredTimeoutMs: number) {
  const providerOverride = Number(process.env.VOLCENGINE_IMAGE_TIMEOUT_MS || 0);
  return Math.max(
    Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
      ? configuredTimeoutMs
      : 0,
    Number.isFinite(providerOverride) && providerOverride > 0
      ? providerOverride
      : 0,
    VOLCENGINE_MIN_REQUEST_TIMEOUT_MS,
  );
}

function errorChain(error: unknown) {
  const messages: string[] = [];
  const codes: string[] = [];
  const visited = new Set<unknown>();
  let current = error;
  while (current && !visited.has(current)) {
    visited.add(current);
    if (current instanceof Error && current.message) messages.push(current.message);
    if (typeof current === "object") {
      const record = current as { code?: unknown; cause?: unknown };
      if (typeof record.code === "string") codes.push(record.code);
      current = record.cause;
    } else break;
  }
  return {
    message: [...new Set(messages)].join(" → ") || "未知网络错误",
    codes: [...new Set(codes)],
  };
}

export function describeVolcengineConnectionError(
  error: unknown,
  timeoutMs: number,
) {
  const detail = errorChain(error);
  if (
    detail.codes.some((code) => ["ETIMEDOUT", "ABORT_ERR"].includes(code)) ||
    /timeout|timed out|超时/i.test(detail.message)
  )
    return `火山方舟本次生成等待超过 ${Math.round(timeoutMs / 60000)} 分钟，连接已停止；请求可能已经被服务商受理，请先核对调用记录，不要直接重复提交。底层原因：${detail.message}`;
  if (
    detail.codes.some((code) =>
      ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ECONNABORTED", "ERR_HTTP2_STREAM_CANCEL", "ERR_HTTP2_PING_CANCEL"].includes(code),
    ) ||
    /socket|broken pipe|reset|eof|fetch failed|http2.+cancel|pending stream has been canceled/i.test(detail.message)
  )
    return `火山方舟连接或响应传输被中途关闭；可能来自本机网络、代理或服务端。请求可能已经被服务商受理，请先核对调用记录，不要直接重复提交。底层原因：${detail.message}${detail.codes.length ? `（${detail.codes.join(", ")}）` : ""}`;
  if (
    detail.codes.some((code) =>
      ["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "ECONNREFUSED"].includes(code),
    )
  )
    return `本机当前无法建立到火山方舟的网络连接。底层原因：${detail.message}${detail.codes.length ? `（${detail.codes.join(", ")}）` : ""}`;
  return `无法连接火山方舟：${detail.message}${detail.codes.length ? `（${detail.codes.join(", ")}）` : ""}`;
}
