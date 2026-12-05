import { parseSycImageResponse } from "./response-parser";

type StreamRecord = Record<string, unknown>;

export type SycImageStreamResult = {
  payload: unknown;
  eventCount: number;
  partialImageCount: number;
};

function eventData(frame: string) {
  return frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
    .trim();
}

function eventType(frame: string) {
  return frame.split(/\r?\n/).find((line) => line.startsWith("event:"))?.slice(6).trim() || "";
}

function streamError(payload: StreamRecord): string | undefined {
  const error = payload.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as StreamRecord).message;
    if (typeof message === "string") return message;
  }
  if (payload.response && typeof payload.response === "object") {
    const nested = streamError(payload.response as StreamRecord);
    if (nested) return nested;
  }
  return typeof payload.message === "string" ? payload.message : undefined;
}

function isCompletedEvent(type: string) {
  return type === "image_generation.completed" || type === "image_edit.completed";
}

function isPartialEvent(type: string) {
  return type === "image_generation.partial_image" || type === "image_edit.partial_image";
}

/**
 * Consume an OpenAI-compatible image SSE response as bytes arrive. Reading the
 * body incrementally is important: each partial-image event keeps a long SYC
 * edit request active through the CDN instead of waiting silently for one JSON
 * response. Only a completed event is accepted as the generated result.
 */
export async function readSycImageStream(
  response: Response,
): Promise<SycImageStreamResult> {
  if (!response.body) throw new Error("SYC 图片流没有可读取的响应内容");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let finalPayload: unknown;
  let eventCount = 0;
  let partialImageCount = 0;

  const consumeFrame = (frame: string) => {
    const data = eventData(frame);
    if (!data || data === "[DONE]") return;
    const namedType = eventType(frame);

    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      if (namedType === "error") throw new Error(`SYC 图片流返回错误：${data.slice(0, 600)}`);
      throw new Error("SYC 图片流返回了无法解析的事件数据");
    }
    eventCount += 1;
    if (!payload || typeof payload !== "object") return;

    const record = payload as StreamRecord;
    const type = typeof record.type === "string" && record.type ? record.type : namedType;
    const detail = streamError(record);
    const status = record.status_code ?? record.status;
    const httpStatus = typeof status === "number" || typeof status === "string" && /^\d{3}$/.test(status)
      ? Number(status) : undefined;
    if (namedType === "error" || type === "error" || type.endsWith(".failed") || record.error ||
      record.status === "failed" || record.success === false || httpStatus && httpStatus >= 400) {
      const code = httpStatus && httpStatus >= 400 ? `（HTTP ${httpStatus}）` : "";
      throw new Error(`SYC 图片流返回错误${code}：${detail || "未知错误"}`);
    }
    if (isPartialEvent(type)) {
      partialImageCount += 1;
      return;
    }
    if (isCompletedEvent(type)) {
      finalPayload = payload;
      return;
    }

    // Some compatible gateways wrap the ordinary final image JSON in a data
    // event without an event type. Accept it only when it already contains a
    // complete, valid image; never promote a typed partial event to success.
    if (!type) {
      try {
        parseSycImageResponse(payload);
        finalPayload = payload;
      } catch {
        // Heartbeats, usage records and gateway metadata are intentionally ignored.
      }
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let boundary = pending.match(/\r?\n\r?\n/);
    while (boundary?.index !== undefined) {
      const frame = pending.slice(0, boundary.index);
      pending = pending.slice(boundary.index + boundary[0].length);
      consumeFrame(frame);
      boundary = pending.match(/\r?\n\r?\n/);
    }
    if (done) break;
  }
  if (pending.trim()) consumeFrame(pending);

  if (!response.ok) throw new Error(`SYC 图片请求失败（HTTP ${response.status}）；请核对 SYC 使用日志中的上游错误详情`);

  if (!finalPayload) {
    const suffix = partialImageCount
      ? `，仅收到 ${partialImageCount} 个中间图事件`
      : "";
    throw new Error(`SYC 图片流结束，但没有返回最终完成图片${suffix}；请核对 SYC 使用日志中的上游错误详情`);
  }
  return { payload: finalPayload, eventCount, partialImageCount };
}
