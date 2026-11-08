import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { freshVisionFetch, visionStreamEnabled, visionTimeoutMs, type VisionTransportTiming } from "../src/lib/ai/vision-transport";
import { safeVisionDiagnostic, visionRequestTrace, type VisionRequestDiagnostic } from "../src/lib/ai/vision-request-diagnostics";

async function withServer(handler: http.RequestListener, run: (url: string) => Promise<void>) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`); }
  finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("识别流式开关遵循保存配置，600秒设置不再被180秒覆盖", () => {
  assert.equal(visionStreamEnabled({ type: "syc-openai-compatible", syc: { stream: false } }), false);
  assert.equal(visionStreamEnabled({ type: "syc-openai-compatible", syc: { stream: true } }), true);
  assert.equal(visionStreamEnabled({ type: "syc-openai-compatible" }), false);
  assert.equal(visionTimeoutMs({ syc: { timeoutSeconds: 600 } }), 600_000);
  assert.equal(visionTimeoutMs({ syc: { timeoutSeconds: 900 } }), 900_000);
  assert.equal(visionTimeoutMs({}), 180_000);
});

test("收到响应头就返回，首段数据、响应结束各自计时而非整包缓冲", async () => {
  let sendFirst!: () => void, sendEnd!: () => void;
  await withServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "X-Request-Id": "offline-123" });
    res.flushHeaders();
    sendFirst = () => res.write("data: first\n\n");
    sendEnd = () => res.end("data: [DONE]\n\n");
  }, async (url) => {
    const timing: VisionTransportTiming = { startedAt: Date.now() };
    const response = await freshVisionFetch(url, { method: "POST", body: "{}" }, { timeoutMs: 2000, timing });
    assert.ok(timing.headersAt);
    assert.equal(timing.firstByteAt, undefined);
    assert.equal(timing.completedAt, undefined);
    const reader = response.body!.getReader();
    sendFirst();
    const chunk = await reader.read();
    assert.match(new TextDecoder().decode(chunk.value), /first/);
    assert.ok(timing.firstByteAt! >= timing.headersAt!);
    assert.equal(timing.completedAt, undefined);
    sendEnd();
    while (!(await reader.read()).done) { /* drain */ }
    assert.ok(timing.completedAt! >= timing.firstByteAt!);
  });
});

test("空499保留状态和响应头，不伪造JSON或自动重发", async () => {
  let calls = 0;
  await withServer((_req, res) => {
    calls++;
    res.writeHead(499, { "Content-Length": "0", "X-Cache": "BYPASS" }); res.end();
  }, async (url) => {
    const timing: VisionTransportTiming = { startedAt: Date.now() };
    const response = await freshVisionFetch(url, {}, { timeoutMs: 1000, timing });
    assert.equal(response.status, 499);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("x-cache"), "BYPASS");
    assert.equal(calls, 1);
    assert.equal(timing.firstByteAt, undefined);
    assert.ok(timing.completedAt);
  });
});

test("持续收到数据仍受总超时限制，超时后不再次提交", async () => {
  let calls = 0;
  await withServer((_req, res) => {
    calls++; res.writeHead(200); res.flushHeaders();
    const timer = setInterval(() => res.write("x"), 10);
    res.once("close", () => clearInterval(timer));
  }, async (url) => {
    const response = await freshVisionFetch(url, {}, { timeoutMs: 150, idleTimeoutMs: 1000 });
    await assert.rejects(response.text(), /总等待超时|响应体未完成/);
    assert.equal(calls, 1);
  });
});

test("响应头后的空闲超时与总超时区分", async () => {
  await withServer((_req, res) => { res.writeHead(200); res.flushHeaders(); }, async (url) => {
    const response = await freshVisionFetch(url, {}, { timeoutMs: 2000, idleTimeoutMs: 100 });
    await assert.rejects(response.text(), /等待响应数据超时|响应体未完成/);
  });
});

test("未收到响应头也有总超时，不无限挂起", async () => {
  await withServer(() => {}, async (url) => {
    await assert.rejects(freshVisionFetch(url, {}, { timeoutMs: 100, connectTimeoutMs: 1000 }), /总等待超时/);
  });
});

test("响应体半途断开必须失败，不把不完整数据当成功", async () => {
  await withServer((_req, res) => {
    res.writeHead(200); res.write("partial");
    setTimeout(() => res.destroy(), 20);
  }, async (url) => {
    const response = await freshVisionFetch(url, {}, { timeoutMs: 1000 });
    await assert.rejects(response.text(), /ECONNRESET|aborted/);
  });
});

test("主动取消流和无正文响应均释放定时器", async () => {
  await withServer((_req, res) => { res.writeHead(200); res.flushHeaders(); }, async (url) => {
    const timing: VisionTransportTiming = { startedAt: Date.now() };
    const response = await freshVisionFetch(url, {}, { timeoutMs: 1000, timing });
    await response.body!.cancel();
    assert.ok(timing.completedAt);
  });
  await withServer((_req, res) => { res.writeHead(204); res.end(); }, async (url) => {
    const response = await freshVisionFetch(url, {}, { timeoutMs: 1000 });
    assert.equal(response.body, null);
  });
});

test("诊断仅记录白名单，不保存密钥、图片、提示词及响应正文", () => {
  const record: VisionRequestDiagnostic & { apiKey: string; body: string; prompt: string } = {
    providerId: "test", model: "test-vision", endpoint: "chat/completions", stream: false,
    timeoutMs: 600_000, queuedAt: 100, timing: { startedAt: 200, headersAt: 300, completedAt: 500 },
    status: 499, contentLength: "0", requestId: "test\nrequest", outcome: "http_error",
    apiKey: "never-log-secret", body: "data:image/jpeg;base64,private", prompt: "private-prompt",
  };
  const serialized = JSON.stringify(safeVisionDiagnostic(record));
  assert.doesNotMatch(serialized, /never-log-secret|base64|private-prompt|apiKey|body|prompt/);
  assert.equal(safeVisionDiagnostic(record).firstByteMs, null);
  assert.equal(safeVisionDiagnostic(record).requestId, "testrequest");
  assert.match(visionRequestTrace(record), /非流式，超时 600s/);
  assert.match(visionRequestTrace(record), /首段数据 未收到/);
});
