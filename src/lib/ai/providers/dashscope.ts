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
  buildDashScopeImageRequest,
  DASHSCOPE_DEFAULT_BASE_URL,
  DASHSCOPE_DEFAULT_IMAGE_MODEL,
  dashscopeGenerationEndpoint,
  parseDashScopeImage,
  type DashScopeResponse,
} from "../gemini-dashscope-contracts";

const DASHSCOPE_TCP_KEEPALIVE_MS = 15_000;

function trustedDashScopeImageHost(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const hostname = new URL(raw).hostname.toLowerCase();
    if (
      hostname === "aliyuncs.com" ||
      hostname.endsWith(".aliyuncs.com") ||
      hostname === "alicdn.com" ||
      hostname.endsWith(".alicdn.com")
    ) {
      return hostname;
    }
  } catch {}
  return undefined;
}

function apiError(data: DashScopeResponse): string {
  return [data.code, data.message].filter(Boolean).join("：") || "未知错误";
}

function postDashScopeJson(
  urlString: string,
  apiKey: string,
  payload: unknown,
  requestTimeoutMs: number,
): Promise<DashScopeResponse> {
  const endpoint = new URL(urlString);
  if (endpoint.protocol !== "https:") {
    throw new Error("阿里云百炼 Base URL 必须使用 HTTPS");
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
          authorization: `Bearer ${apiKey}`,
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
            requestHandle.destroy(new Error("阿里云百炼响应超过 64MB 安全上限"));
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on("aborted", () =>
          finish(() => reject(new Error("阿里云百炼在返回完整图片前中断了连接"))),
        );
        response.on("error", (error) =>
          finish(() =>
            reject(new Error(`阿里云百炼网络读取失败：${error.message}`)),
          ),
        );
        response.on("end", () =>
          finish(() => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let data: DashScopeResponse = {};
            try {
              data = raw ? (JSON.parse(raw) as DashScopeResponse) : {};
            } catch {
              reject(
                new Error(`阿里云百炼返回了无法解析的响应（HTTP ${statusCode}）`),
              );
              return;
            }
            if (statusCode < 200 || statusCode >= 300 || data.code) {
              reject(
                new Error(
                  `千问图像调用失败（HTTP ${statusCode}）：${apiError(data)}`,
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
      socket.setKeepAlive(true, DASHSCOPE_TCP_KEEPALIVE_MS);
      socket.setTimeout(requestTimeoutMs);
    });
    requestHandle.on("error", (error) =>
      finish(() =>
        reject(new Error(`无法连接阿里云百炼 API：${error.message}`)),
      ),
    );
    deadline = setTimeout(() => {
      requestHandle.destroy(new Error("千问图像生成等待超时"));
    }, requestTimeoutMs);
    requestHandle.end(body);
  });
}

export class DashScopeProvider implements ImageProvider {
  constructor(private readonly config?: ProviderRuntimeConfig) {}

  async generate(input: GenerateInput, model: string): Promise<ProviderResult> {
    const apiKey =
      this.config?.apiKey ||
      process.env.DASHSCOPE_API_KEY ||
      required("DASHSCOPE_API_KEY", "阿里云百炼 API Key 未配置");
    const baseUrl =
      this.config?.baseUrl ||
      process.env.DASHSCOPE_API_BASE_URL ||
      DASHSCOPE_DEFAULT_BASE_URL;
    const effectiveModel = model.trim() || DASHSCOPE_DEFAULT_IMAGE_MODEL;
    const url = dashscopeGenerationEndpoint(baseUrl);
    const payload = buildDashScopeImageRequest(input, effectiveModel);
    const data = await postDashScopeJson(
      url,
      apiKey,
      payload,
      Math.max(timeout(), 240_000),
    );
    const parsed = parseDashScopeImage(data);
    return {
      provider: this.config?.name || "dashscope",
      model: effectiveModel,
      ...parsed,
      trustedImageHost: trustedDashScopeImageHost(parsed.temporaryImageUrl),
    };
  }
}
