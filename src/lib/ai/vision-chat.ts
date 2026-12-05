import "server-only";
import type { ProviderRuntimeConfig } from "./provider-settings-types";
import { isDoubaoSeed21Model, isMimo26Model } from "../model-capability-utils";
import { MIMO_API_ORIGIN } from "./provider-contracts";
import { isSafePreRequestFailure } from "./provider-retry-policy";
import { parseOpenAiChatStream } from "./openai-stream";
import { freshVisionFetch, visionStreamEnabled, visionTimeoutMs, type VisionTransportTiming } from "./vision-transport";
import { appendVisionDiagnostic, visionRequestTrace, type VisionRequestDiagnostic } from "./vision-request-diagnostics";

export function visionChatEndpoint(baseUrl: string) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname
    .replace(/\/images\/(?:generations|edits)\/?$/i, "")
    .replace(/\/chat\/completions\/?$/i, "")
    .replace(/\/$/, "");
  url.pathname = `${url.pathname}/chat/completions`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function visionResponsesEndpoint(baseUrl: string) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname
    .replace(/\/images\/(?:generations|edits)\/?$/i, "")
    .replace(/\/(?:chat\/completions|responses)\/?$/i, "")
    .replace(/\/$/, "");
  url.pathname = `${url.pathname}/responses`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

type ApiError = { error?: { message?: string } | string; message?: string };

/** 保留 HTTP 状态码，供调用方判断是否回退到 Responses API。 */
class ChatCompletionsError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ChatCompletionsError";
    this.status = status;
  }
}

function errorChain(error: unknown) {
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

function isConnectTimeout(error: unknown) {
  return /VISION_CONNECT_TIMEOUT|UND_ERR_CONNECT_TIMEOUT|Connect Timeout Error|connect(?:ion)? timed? ?out/i.test(
    errorChain(error),
  );
}

/**
 * 只有能确认请求尚未到达服务商的故障才可以自动重试。socket hang up、
 * ECONNRESET、响应超时等可能发生在服务商已经完成推理并计费之后，重试会
 * 造成重复扣费，因此必须立即停止并把真实原因交给用户。
 */
function mayHaveBeenBilled(error: unknown) {
  return /VISION_RESPONSE_TIMEOUT|TimeoutError|AbortError|ECONNRESET|socket hang up|other side closed|response.*(?:timeout|aborted)|UND_ERR_SOCKET|terminated/i.test(
    errorChain(error),
  );
}

async function providerFetch(
  url: string,
  init: RequestInit,
  model: string,
  preferFreshConnection = false,
  timeoutMs = 180_000,
  timing?: VisionTransportTiming,
) {
  let lastError: unknown;
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      // A failed upstream connection can poison or abort its request signal.
      // Give every retry a fresh timeout signal and connection attempt.
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("模型服务总等待超时；没有再次提交请求");
      if (preferFreshConnection)
        return await freshVisionFetch(url, init, { timeoutMs: remaining, timing });
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(remaining),
      });
    } catch (error) {
      lastError = error;
      if (isConnectTimeout(error)) {
        try {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          return await freshVisionFetch(url, init, { timeoutMs: remaining, timing });
        } catch (fallbackError) {
          lastError = fallbackError;
          if (!isSafePreRequestFailure(fallbackError)) break;
        }
      } else if (!isSafePreRequestFailure(error)) {
        break;
      }
      if (attempt < 3)
        await new Promise((resolve) => setTimeout(resolve, attempt * 800));
    }
  }
  const detail = errorChain(lastError);
  if (mayHaveBeenBilled(lastError)) {
    throw new Error(
      `模型服务在提交请求后关闭了连接（${model}）：${detail}。本次可能已被服务商计费，工作台已停止自动重试，避免重复扣费；请到服务商记录核对后再决定是否手动重试`,
    );
  }
  throw new Error(
    `无法连接模型服务（${model}）：${detail}。仅对确认尚未提交的连接故障重试，请检查 Base URL、本机网络或中转站状态`,
  );
}

function errorDetail(data: ApiError, status: number) {
  return (
    (typeof data.error === "string" ? data.error : data.error?.message) ||
    data.message ||
    `HTTP ${status}`
  );
}

function parseJsonText(content: string) {
  let candidate = content
    .replace(/^\uFEFF/, "")
    .match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] || content;
  candidate = candidate.trim();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (typeof parsed === "string") {
        candidate = parsed.trim();
        continue;
      }
      return parsed;
    } catch {
      const objectStart = candidate.indexOf("{");
      const objectEnd = candidate.lastIndexOf("}");
      const arrayStart = candidate.indexOf("[");
      const arrayEnd = candidate.lastIndexOf("]");
      const useArray =
        arrayStart >= 0 &&
        arrayEnd > arrayStart &&
        (objectStart < 0 || arrayStart < objectStart);
      const start = useArray ? arrayStart : objectStart;
      const end = useArray ? arrayEnd : objectEnd;
      if (start < 0 || end <= start) break;
      candidate = candidate.slice(start, end + 1);
    }
  }
  throw new Error("识别模型没有返回有效 JSON");
}

function textFromUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return value.map(textFromUnknown).join("");
  const record = value as Record<string, unknown>;
  for (const key of ["output_text", "text", "content", "value"]) {
    const text = textFromUnknown(record[key]);
    if (text) return text;
  }
  return "";
}

async function requestProviderBody(
  runtime: ProviderRuntimeConfig,
  endpoint: "chat/completions" | "responses",
  payload: object,
  stream: boolean,
) {
  const isSyc = runtime.type === "syc-openai-compatible";
  const timeoutMs = visionTimeoutMs(runtime);
  const queuedAt = Date.now();
  const send = async () => {
    const timing: VisionTransportTiming = { startedAt: Date.now() };
    const diagnostic: VisionRequestDiagnostic = {
      model: runtime.model, providerId: runtime.id, endpoint, stream,
      timeoutMs, queuedAt, timing, outcome: "transport_error",
    };
    try {
      const url = endpoint === "responses"
        ? visionResponsesEndpoint(runtime.baseUrl) : visionChatEndpoint(runtime.baseUrl);
      const response = await providerFetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${runtime.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }, runtime.model, isSyc, timeoutMs, timing);
      timing.headersAt ??= Date.now();
      diagnostic.status = response.status;
      diagnostic.requestId = response.headers.get("x-oneapi-request-id")
        || response.headers.get("x-request-id") || response.headers.get("request-id") || undefined;
      diagnostic.cache = response.headers.get("x-cache") || undefined;
      diagnostic.contentLength = response.headers.get("content-length") || undefined;
      // 持有 SYC 队列到响应体完整读完，再交给上层解析，避免下一张提前提交。
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let raw = "";
      if (reader) {
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (chunk.value.length) timing.firstByteAt ??= Date.now();
            raw += decoder.decode(chunk.value, { stream: true });
          }
          raw += decoder.decode();
        } finally { reader.releaseLock(); }
      }
      timing.completedAt ??= Date.now();
      if (!response.ok) {
        diagnostic.outcome = "http_error";
        let data: ApiError = {};
        try { data = JSON.parse(raw) as ApiError; } catch { /* 空/非 JSON 错误仍保留 HTTP 状态。 */ }
        throw new ChatCompletionsError(
          `${errorDetail(data, response.status)}（${visionRequestTrace(diagnostic)}）`, response.status,
        );
      }
      diagnostic.outcome = "success";
      return { response, raw };
    } catch (error) {
      timing.completedAt ??= Date.now();
      if (error instanceof ChatCompletionsError) throw error;
      throw new Error(`${errorChain(error)}（${visionRequestTrace(diagnostic)}）。请求可能已被受理；已停止，不会自动重复提交或切换模型，请先核对服务商调用记录`, { cause: error });
    } finally { await appendVisionDiagnostic(diagnostic); }
  };
  // 看图请求不再进入 SYC 的串行队列：排队会让质检等在整组生图后面，复色一轮要多等几分钟。
  // 队列只用于 SYC 生图；看图请求各自独立提交，失败也不自动重发。
  return send();
}

export type VisionJsonSchema = { name: string; schema: Record<string, unknown> };

async function requestChatText(runtime: ProviderRuntimeConfig, messages: unknown[], jsonSchema?: VisionJsonSchema) {
  const stream = visionStreamEnabled(runtime);
  // 官方 MiMo 2.6 在默认思考模式下使用服务端的采样参数。
  const usesMimoDefaults = isMimo26Model(runtime.model) &&
    new URL(runtime.baseUrl).origin === MIMO_API_ORIGIN;
  // Seed 2.1 默认深度思考可能让服装配色/质检在返回正文前超时。
  // 仅在火山 Seed 2.1 的看图请求关闭思考，纯文本及其他服务商保留原配置。
  const seedVision = runtime.type === "volcengine" && isDoubaoSeed21Model(runtime.model) &&
    messages.some(message => {
      const content = message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
      return Array.isArray(content) && content.some(part => part && typeof part === "object" && part.type === "image_url");
    });
  const { response, raw } = await requestProviderBody(runtime, "chat/completions", {
    model: runtime.model, ...(usesMimoDefaults || seedVision ? {} : { temperature: 0 }),
    ...(seedVision ? { thinking: { type: "disabled" } } : {}), messages, stream,
    ...(jsonSchema ? { response_format: { type: "json_schema", json_schema: { ...jsonSchema, strict: true } } } : {}),
  }, stream);
  let data: ApiError & {
    choices?: Array<{ message?: { content?: unknown } }>;
  } = {};
  try { data = JSON.parse(raw); } catch { /* SSE 由下面单独解析。 */ }
  // 尊重请求开关，同时兼容中转站实际返回的 JSON/SSE，绝不为格式差异再次提交。
  const eventStream = response.headers.get("content-type")?.includes("text/event-stream")
    || /^\s*(?:data:|:)/.test(raw);
  const content = eventStream ? parseOpenAiChatStream(raw)
    : textFromUnknown(data.choices?.[0]?.message?.content);
  if (!content) throw new Error("模型没有返回可读取文字");
  return content;
}

export async function requestVisionText(
  runtime: ProviderRuntimeConfig,
  imageDataUrl: string,
  system: string,
  prompt: string,
) {
  return requestChatText(runtime, [
    { role: "system", content: system },
    {
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ],
    },
  ]);
}

export async function requestMultiVisionText(
  runtime: ProviderRuntimeConfig,
  imageDataUrls: string[],
  system: string,
  prompt: string,
) {
  if (imageDataUrls.length < 2) throw new Error("多图识别至少需要两张图片");
  return requestChatText(runtime, [
    { role: "system", content: system },
    {
      role: "user",
      content: [
        { type: "text", text: prompt },
        ...imageDataUrls.map((url) => ({ type: "image_url", image_url: { url } })),
      ],
    },
  ]);
}

export async function requestMultiVisionJson(
  runtime: ProviderRuntimeConfig,
  imageDataUrls: string[],
  system: string,
  prompt: string,
) {
  if (imageDataUrls.length < 2) throw new Error("一致性检测至少需要原产品图和生成结果图");
  const content = await requestChatText(runtime, [
    { role: "system", content: `${system} 只输出一个合法 JSON 对象，不要使用 Markdown。` },
    {
      role: "user",
      content: [
        { type: "text", text: prompt },
        ...imageDataUrls.map((url) => ({ type: "image_url", image_url: { url } })),
      ],
    },
  ]);
  return parseJsonText(content);
}

export async function requestTextJson(
  runtime: ProviderRuntimeConfig,
  system: string,
  prompt: string,
) {
  const content = await requestChatText(runtime, [
    { role: "system", content: system },
    { role: "user", content: prompt },
  ]);
  return parseJsonText(content);
}

function shouldTryResponses(status: number, detail: string) {
  return (
    status === 404 ||
    status === 405 ||
    /not supported on the chat completions endpoint|use (?:the )?responses api|unsupported.*chat|chat completions.*not supported/i.test(
      detail,
    )
  );
}

async function requestResponses(
  runtime: ProviderRuntimeConfig,
  imageDataUrl: string,
  system: string,
  prompt: string,
  jsonSchema?: VisionJsonSchema,
) {
  let raw: string;
  try {
    ({ raw } = await requestProviderBody(runtime, "responses", {
        model: runtime.model,
        instructions: system,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: prompt },
              { type: "input_image", image_url: imageDataUrl },
            ],
          },
        ],
        text: { format: jsonSchema ? { type: "json_schema", ...jsonSchema, strict: true } : { type: "json_object" } },
        stream: false,
      }, false));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/model.*not supported|unsupported model|does not support.*image/i.test(detail))
      throw new Error(
        `模型“${runtime.model}”不支持图片识别，请在“产品识别模型”中选择支持图片理解的模型`,
      );
    throw error;
  }
  let data: ApiError & { output_text?: string; output?: unknown } = {};
  try { data = JSON.parse(raw); } catch { /* 下方报告不可读取内容，不再次提交。 */ }
  const content = data.output_text || textFromUnknown(data.output);
  if (!content) throw new Error("识别模型没有返回可读取内容");
  try {
    return parseJsonText(content);
  } catch (error) {
    throw new Error(
      `识别模型返回内容不是有效 JSON：${error instanceof Error ? error.message : "解析失败"}。本次识别可能已经计费，工作台没有自动重试；请检查模型兼容性后再手动重试。`,
    );
  }
}

export async function requestVisionJson(
  runtime: ProviderRuntimeConfig,
  imageDataUrl: string,
  system: string,
  prompt: string,
  jsonSchema?: VisionJsonSchema,
) {
  // 与 requestChatText 共用设置驱动的请求链路：不发送 response_format json_object，
  // 避免 grok 等 OpenAI 兼容模型/中转站不支持该参数时直接重置连接（ECONNRESET）。
  // JSON 由提示词约束 + parseJsonText 兜底解析，兼容 Markdown 代码块。
  // 只对明确支持的火山 Seed 2.1 定位任务启用；其余识别调用及中转站保持原协议。
  const supportedSchema = runtime.type === "volcengine" && isDoubaoSeed21Model(runtime.model) ? jsonSchema : undefined;
  const messages = [
    { role: "system", content: `${system} 只输出一个合法 JSON 对象，不要使用 Markdown。` },
    {
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ],
    },
  ];
  let content: string;
  try {
    content = await requestChatText(runtime, messages, supportedSchema);
  } catch (error) {
    if (
      error instanceof ChatCompletionsError &&
      shouldTryResponses(error.status, error.message)
    )
      return requestResponses(runtime, imageDataUrl, system, prompt, supportedSchema);
    throw error;
  }
  try {
    return parseJsonText(content);
  } catch (error) {
    throw new Error(
      `识别模型返回内容不是有效 JSON：${error instanceof Error ? error.message : "解析失败"}。本次识别可能已经计费，工作台没有自动重试；请检查模型兼容性后再手动重试。`,
    );
  }
}
