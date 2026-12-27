import "server-only";
import https from "node:https";
import { required, timeout } from "../config";
import type { ProviderRuntimeConfig } from "../provider-settings-types";
import type { GenerateInput, ImageProvider, ProviderResult } from "../types";
import {
  createProxyAwareTlsConnection,
  resolveHttpProxyForUrl,
} from "../network-proxy";
import {
  buildGeminiInteractionRequest,
  GEMINI_API_REVISION,
  GEMINI_DEFAULT_BASE_URL,
  GEMINI_DEFAULT_IMAGE_MODEL,
  geminiInteractionsEndpoint,
  parseGeminiInteractionImage,
  type GeminiInteractionResponse,
} from "../gemini-dashscope-contracts";

const GEMINI_TCP_KEEPALIVE_MS = 15_000;

function apiError(data: GeminiInteractionResponse): string {
  if (typeof data.error === "string") return data.error;
  if (data.error?.message) {
    return [data.error.status || data.error.code, data.error.message]
      .filter(Boolean)
      .join("：");
  }
  return data.message || "未知错误";
}

function postGeminiJson(
  urlString: string,
  apiKey: string,
  payload: unknown,
  requestTimeoutMs: number,
): Promise<GeminiInteractionResponse> {
  const endpoint = new URL(urlString);
  if (endpoint.protocol !== "https:") {
    throw new Error("Gemini API Base URL 必须使用 HTTPS");
  }
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    let settled = false;
    let totalBytes = 0;
    let statusCode = 0;
    const chunks: Buffer[] = [];
    let deadline: NodeJS.Timeout | null = null;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      cb();
    };
    const proxyUrl = resolveHttpProxyForUrl(endpoint.toString());
    const requestHandle = https.request(
      {
        protocol: "https:",
        hostname: endpoint.hostname,
        port: endpoint.port || 443,
        method: "POST",
        path: `${endpoint.pathname}${endpoint.search}`,
        agent: false,
        ...(proxyUrl
          ? { createConnection: createProxyAwareTlsConnection(proxyUrl, 20_000) }
          : {}),
        headers: {
          "x-goog-api-key": apiKey,
          "Api-Revision": GEMINI_API_REVISION,
          "content-type": "application/json",
          accept: "application/json",
          "content-length": String(Buffer.byteLength(body)),
          connection: "close",
        },
      },
      (response) => {
        statusCode = response.statusCode || 0;
        response.on("data", (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > 64 * 1024 * 1024) {
            requestHandle.destroy(new Error("Gemini 响应超过 64MB 安全上限"));
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on("aborted", () =>
          finish(() =>
            reject(new Error("Gemini 在返回完整图片前中断了连接，请检查代理稳定性")),
          ),
        );
        response.on("error", (error) =>
          finish(() => reject(new Error(`Gemini 网络读取失败：${error.message}`))),
        );
        response.on("end", () =>
          finish(() => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let data: GeminiInteractionResponse = {};
            try {
              data = raw ? (JSON.parse(raw) as GeminiInteractionResponse) : {};
            } catch {
              reject(new Error(`Gemini 返回了无法解析的响应（HTTP ${statusCode}）`));
              return;
            }
            if (statusCode < 200 || statusCode >= 300) {
              reject(
                new Error(
                  `Gemini 调用失败（HTTP ${statusCode}）：${apiError(data)}`,
                ),
              );
              return;
            }
            resolve(data);
          }),
        );
      },
    );
    requestHandle.on("socket", (socket) => {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, GEMINI_TCP_KEEPALIVE_MS);
      socket.setTimeout(requestTimeoutMs);
    });
    requestHandle.on("error", (error) =>
      finish(() =>
        reject(new Error(`无法连接 Gemini API（请检查代理或网络）：${error.message}`)),
      ),
    );
    deadline = setTimeout(() => {
      requestHandle.destroy(new Error("Gemini 图像生成等待超时"));
    }, requestTimeoutMs);
    requestHandle.end(body);
  });
}

export class GeminiProvider implements ImageProvider {
  constructor(private readonly config?: ProviderRuntimeConfig) {}

  async generate(input: GenerateInput, model: string): Promise<ProviderResult> {
    const apiKey =
      this.config?.apiKey ||
      process.env.GEMINI_API_KEY ||
      required("GEMINI_API_KEY", "Gemini API Key 未配置");
    const baseUrl =
      this.config?.baseUrl ||
      process.env.GEMINI_API_BASE_URL ||
      GEMINI_DEFAULT_BASE_URL;
    const effectiveModel = model.trim() || GEMINI_DEFAULT_IMAGE_MODEL;
    const url = geminiInteractionsEndpoint(baseUrl);
    const payload = buildGeminiInteractionRequest(input, effectiveModel);
    const data = await postGeminiJson(
      url,
      apiKey,
      payload,
      Math.max(timeout(), 240_000),
    );
    const parsed = parseGeminiInteractionImage(data);
    return {
      provider: this.config?.name || "gemini",
      model: effectiveModel,
      imageBase64: parsed.imageBase64,
      mimeType: parsed.mimeType,
    };
  }
}
