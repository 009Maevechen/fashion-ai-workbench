import { execFileSync } from "node:child_process";
import http from "node:http";
import type { ClientRequestArgs } from "node:http";
import { isIP } from "node:net";
import tls from "node:tls";

const PROXY_CACHE_TTL_MS = 20_000;
let cachedDarwinProxy: { checkedAt: number; proxyUrl?: string } | undefined;

function normalizeProxyHost(host: string) {
  const trimmed = host.trim();
  return trimmed.includes(":") && !trimmed.startsWith("[")
    ? `[${trimmed}]`
    : trimmed;
}

/**
 * 解析 macOS `scutil --proxy` 输出，提取正在生效的 HTTP / HTTPS 本地代理地址。
 * Electron 从桌面图标启动时默认不会继承终端里的 `HTTP_PROXY` / `HTTPS_PROXY`，
 * 读取系统代理后可让长连接生成接口与结果图片下载同样稳定走本机代理隧道。
 */
export function parseScutilProxyOutput(raw: string): string | undefined {
  const values = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/);
    if (match) values.set(match[1], match[2]);
  }
  const candidates: Array<{ enabledKey: string; hostKey: string; portKey: string }> = [
    { enabledKey: "HTTPSEnable", hostKey: "HTTPSProxy", portKey: "HTTPSPort" },
    { enabledKey: "HTTPEnable", hostKey: "HTTPProxy", portKey: "HTTPPort" },
  ];
  for (const candidate of candidates) {
    if (values.get(candidate.enabledKey) !== "1") continue;
    const host = values.get(candidate.hostKey);
    const port = Number(values.get(candidate.portKey));
    if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
      return `http://${normalizeProxyHost(host)}:${port}`;
    }
  }
  return undefined;
}

function normalizeHttpProxyUrl(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (!["http:", "https:"].includes(parsed.protocol)) return undefined;
    if (!parsed.hostname || !parsed.port) return undefined;
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

export function shouldBypassProxy(hostname: string, env: Record<string, string | undefined> = process.env): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  if (host === "127.0.0.1" || host === "::1") return true;
  if (isIP(host) === 4 && (host.startsWith("10.") || host.startsWith("192.168."))) {
    return true;
  }
  const noProxyRaw = env.NO_PROXY || env.no_proxy || "";
  if (!noProxyRaw) return false;
  for (const token of noProxyRaw.split(",")) {
    const item = token.trim().toLowerCase();
    if (!item) continue;
    if (item === "*") return true;
    const normalized = item.startsWith(".") ? item.slice(1) : item.replace(/^\*\./, "");
    if (host === normalized || host.endsWith(`.${normalized}`)) return true;
  }
  return false;
}

/**
 * 解析当前环境对指定公网 URL 应使用的 HTTP CONNECT 代理地址。
 * 本地地址 / localhost / NO_PROXY 目标始终返回 undefined，绝不误走代理。
 */
export function resolveHttpProxyForUrl(
  targetUrl: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  let hostname = "";
  try {
    hostname = new URL(targetUrl).hostname;
  } catch {
    return undefined;
  }
  if (shouldBypassProxy(hostname, env)) return undefined;

  const envCandidates = [
    env.AI_STUDIO_SYSTEM_PROXY,
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    env.ALL_PROXY,
    env.all_proxy,
  ];
  for (const candidate of envCandidates) {
    const parsed = normalizeHttpProxyUrl(candidate);
    if (parsed) return parsed;
  }

  if (process.platform === "darwin" && env === process.env) {
    const now = Date.now();
    if (!cachedDarwinProxy || now - cachedDarwinProxy.checkedAt > PROXY_CACHE_TTL_MS) {
      let proxyUrl: string | undefined;
      try {
        const output = execFileSync("scutil", ["--proxy"], {
          encoding: "utf8",
          timeout: 800,
          stdio: ["ignore", "pipe", "ignore"],
        });
        proxyUrl = parseScutilProxyOutput(output);
      } catch {
        proxyUrl = undefined;
      }
      cachedDarwinProxy = { checkedAt: now, proxyUrl };
    }
    return cachedDarwinProxy.proxyUrl;
  }
  return undefined;
}

/**
 * 为 `https.request({ agent: false, createConnection })` 构造带 HTTP CONNECT 代理隧道与
 * 超时保护的 TLS 连接器。若代理在建立 CONNECT 隧道阶段本身不可达，才安全回退直连；
 * 一旦进入 TLS/HTTP 阶段即保持单次连接，绝不重复提交 HTTP 请求。
 */
export function createProxyAwareTlsConnection(
  proxyUrl: string,
  connectTimeoutMs = 20_000,
): NonNullable<ClientRequestArgs["createConnection"]> {
  const proxy = new URL(proxyUrl);
  const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);

  return (options, callback) => {
    const onconnect = callback as ((err: Error | null, socket?: tls.TLSSocket) => void) | undefined;
    const rawHost = String(options.hostname || options.host || "").replace(/^\[|\]$/g, "");
    const servername = String((options as { servername?: string }).servername || rawHost);
    const port = Number(options.port) || 443;
    const safeCb = (err: Error | null, sock?: tls.TLSSocket) => {
      if (onconnect) onconnect(err, sock);
    };

    const connectDirect = () => {
      const directSocket = tls.connect({
        host: rawHost,
        port,
        servername,
      });
      safeCb(null, directSocket);
    };

    let tunnelSettled = false;
    const authHeader =
      proxy.username || proxy.password
        ? {
            "Proxy-Authorization": `Basic ${Buffer.from(
              `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`,
            ).toString("base64")}`,
          }
        : undefined;

    const req = http.request({
      host: proxy.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: `${rawHost}:${port}`,
      headers: {
        Host: `${rawHost}:${port}`,
        ...(authHeader || {}),
      },
    });

    const connectTimer = setTimeout(() => {
      if (tunnelSettled) return;
      tunnelSettled = true;
      req.destroy();
      connectDirect();
    }, Math.min(connectTimeoutMs, 10_000));

    req.once("connect", (res, socket, head) => {
      clearTimeout(connectTimer);
      if (tunnelSettled) {
        socket.destroy();
        return;
      }
      tunnelSettled = true;
      if (res.statusCode !== 200) {
        socket.destroy();
        connectDirect();
        return;
      }
      if (head && head.length) socket.unshift(head);
      const tlsSocket = tls.connect({
        socket,
        servername,
      });
      safeCb(null, tlsSocket);
    });

    req.once("error", () => {
      clearTimeout(connectTimer);
      if (tunnelSettled) return;
      tunnelSettled = true;
      connectDirect();
    });

    req.end();
    // Node `createConnection(options, cb)` allows asynchronous callback when returning undefined.
    return undefined as unknown as tls.TLSSocket;
  };
}
