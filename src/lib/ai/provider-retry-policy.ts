function retryErrorChain(error: unknown) {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current instanceof Error) {
      const code = (current as Error & { code?: string }).code;
      parts.push([code, current.message].filter(Boolean).join(": "));
      current = current.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.filter(Boolean).join(" → ") || "未知网络错误";
}

export function isSafePreRequestFailure(error: unknown) {
  return /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|VISION_CONNECT_TIMEOUT|UND_ERR_CONNECT_TIMEOUT|Connect Timeout Error|before secure TLS connection was established/i.test(
    retryErrorChain(error),
  );
}
