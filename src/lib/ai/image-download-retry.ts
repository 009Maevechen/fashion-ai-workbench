export function unwrapDownloadError(error: unknown): string {
  const parts: string[] = [];
  const codes: string[] = [];
  const visited = new Set<unknown>();
  let current: unknown = error;
  while (current && !visited.has(current)) {
    visited.add(current);
    if (current instanceof Error) {
      if (current.message) parts.push(current.message);
      const code = (current as Error & { code?: unknown }).code;
      if (typeof code === "string" && code) codes.push(code);
      current = current.cause;
    } else if (typeof current === "object") {
      const obj = current as { message?: unknown; code?: unknown; cause?: unknown };
      if (typeof obj.message === "string" && obj.message) parts.push(obj.message);
      if (typeof obj.code === "string" && obj.code) codes.push(obj.code);
      current = obj.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  const uniqueMsgs = [...new Set(parts)].filter((item) => item && item !== "fetch failed");
  const detail = uniqueMsgs.join(" → ") || parts[0] || "未知下载错误";
  const uniqueCodes = [...new Set(codes)];
  return uniqueCodes.length && !uniqueCodes.some((c) => detail.includes(c))
    ? `${detail}（${uniqueCodes.join(", ")}）`
    : detail;
}

export function retryableImageDownloadError(error: unknown) {
  const text = `${error instanceof Error ? `${error.name}: ${error.message}` : String(error)} ${unwrapDownloadError(error)}`;
  return /fetch failed|network|socket|ECONNRESET|ECONNABORTED|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|aborted|terminated|timeout|timed out|TLS|SSL|LibreSSL|Empty reply|curl:\s*\((?:6|7|18|28|35|52|55|56|92)\)|HTTP (?:408|429|5\d\d)/i.test(
    text,
  );
}
