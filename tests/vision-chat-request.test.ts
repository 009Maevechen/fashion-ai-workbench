import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { registerHooks } from "node:module";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ProviderRuntimeConfig } from "../src/lib/ai/provider-settings-types";

// Next 编译器注入 server-only；测试进程只替换这个空标记，不替换真实请求代码。
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") return nextResolve("next/dist/compiled/server-only/empty.js", context);
  return nextResolve(specifier, context);
} });

async function localProbe(
  handler: http.RequestListener,
  run: (runtime: ProviderRuntimeConfig, directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vision-request-offline-"));
  const previousLogDirectory = process.env.AI_STUDIO_LOG_DIR;
  process.env.AI_STUDIO_LOG_DIR = directory;
  const server = http.createServer(handler);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
    });
    await run({ id: "offline-provider", name: "本机模拟", type: "syc-openai-compatible",
      model: "offline-vision", source: "stored", apiKey: "offline-never-log-secret",
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      syc: { stream: false, timeoutSeconds: 600, partialImages: 1, returnBase64: true, codexCliCompatible: false },
    }, directory);
  } finally {
    if (previousLogDirectory === undefined) delete process.env.AI_STUDIO_LOG_DIR;
    else process.env.AI_STUDIO_LOG_DIR = previousLogDirectory;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("真实识别调用发送保存的非流式/流式设置，兼容JSON与SSE且不重发", async () => {
  const { requestVisionJson } = await import("../src/lib/ai/vision-chat");
  const payloads: Array<{ stream: boolean; model: string }> = [];
  await localProbe(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw); payloads.push(payload);
    if (payload.stream) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end('data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}\n\ndata: [DONE]\n\n');
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
    }
  }, async (runtime, directory) => {
    assert.deepEqual(await requestVisionJson(runtime, "data:image/jpeg;base64,offline", "private-system", "private-prompt"), { ok: true });
    runtime.syc!.stream = true;
    assert.deepEqual(await requestVisionJson(runtime, "data:image/jpeg;base64,offline", "private-system", "private-prompt"), { ok: true });
    assert.deepEqual(payloads.map((item) => item.stream), [false, true]);
    assert.deepEqual(payloads.map((item) => item.model), ["offline-vision", "offline-vision"]);
    const log = await readFile(path.join(directory, "vision-request-diagnostics.jsonl"), "utf8");
    const records = log.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(records.length, 2);
    assert.equal(records[0].timeoutMs, 600_000);
    assert.deepEqual(records.map((item) => item.stream), [false, true]);
    assert.doesNotMatch(log, /offline-never-log-secret|data:image|private-system|private-prompt/);
  });
});

test("空499只提交一次，保留模型、流式配置、请求编号和真实计时", async () => {
  const { requestVisionJson } = await import("../src/lib/ai/vision-chat");
  let calls = 0;
  await localProbe((_req, res) => {
    calls++; res.writeHead(499, { "Content-Length": "0", "X-Cache": "BYPASS", "X-Request-Id": "offline-499" }); res.end();
  }, async (runtime, directory) => {
    await assert.rejects(requestVisionJson(runtime, "offline", "system", "prompt"), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /HTTP 499/);
      assert.match(error.message, /模型 offline-vision，非流式，超时 600s/);
      assert.match(error.message, /首段数据 未收到/);
      assert.match(error.message, /request-id=offline-499/);
      return true;
    });
    assert.equal(calls, 1);
    const record = JSON.parse((await readFile(path.join(directory, "vision-request-diagnostics.jsonl"), "utf8")).trim());
    assert.equal(record.status, 499);
    assert.equal(record.outcome, "http_error");
  });
});

test("火山 Seed 2.1 看图关闭默认深度思考，纯文本和其他提供商不受影响", async () => {
  const { requestVisionJson, requestTextJson } = await import("../src/lib/ai/vision-chat");
  const payloads: Array<{ thinking?: { type: string }; temperature?: number }> = [];
  await localProbe(async (req, res) => {
    let raw = ""; for await (const chunk of req) raw += chunk;
    payloads.push(JSON.parse(raw));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  }, async runtime => {
    runtime.type = "volcengine"; runtime.model = "doubao-seed-2-1-pro-260915";
    assert.deepEqual(await requestVisionJson(runtime, "offline", "system", "prompt"), { ok: true });
    assert.deepEqual(await requestTextJson(runtime, "system", "prompt"), { ok: true });
    runtime.type = "syc-openai-compatible";
    assert.deepEqual(await requestVisionJson(runtime, "offline", "system", "prompt"), { ok: true });
    runtime.type = "volcengine"; runtime.model = "unrelated-vision";
    assert.deepEqual(await requestVisionJson(runtime, "offline", "system", "prompt"), { ok: true });
    assert.equal(payloads.length, 4, "每张只提交一次");
    assert.deepEqual(payloads[0].thinking, { type: "disabled" });
    assert.equal(payloads[0].temperature, undefined);
    for (const payload of payloads.slice(1)) {
      assert.equal(payload.thinking, undefined);
      assert.equal(payload.temperature, 0);
    }
  });
});

test("流式选项开启但服务端返回JSON时直接解析，不再请求一次", async () => {
  const { requestVisionJson } = await import("../src/lib/ai/vision-chat");
  let calls = 0;
  await localProbe((_req, res) => {
    calls++; res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  }, async (runtime) => {
    runtime.syc!.stream = true;
    assert.deepEqual(await requestVisionJson(runtime, "offline", "system", "prompt"), { ok: true });
    assert.equal(calls, 1);
  });
});

test("响应体断连只提交一次，不能把截断结果当成功或切换接口", async () => {
  const { requestVisionJson } = await import("../src/lib/ai/vision-chat");
  let calls = 0;
  await localProbe((_req, res) => {
    calls++; res.writeHead(200); res.write('{"choices":[');
    setTimeout(() => res.destroy(), 20);
  }, async (runtime) => {
    await assert.rejects(requestVisionJson(runtime, "offline", "system", "prompt"), /ECONNRESET|aborted/);
    assert.equal(calls, 1);
  });
});

test("看图请求不进入SYC生图队列：第一张正文未结束时第二张照样提交，且每张只提交一次", async () => {
  const { requestVisionJson } = await import("../src/lib/ai/vision-chat");
  let calls = 0, finishFirst!: () => void, announceFirst!: () => void;
  const firstArrived = new Promise<void>((resolve) => { announceFirst = resolve; });
  const body = JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] });
  await localProbe((_req, res) => {
    calls++; res.writeHead(200, { "Content-Type": "application/json" }); res.flushHeaders();
    if (calls === 1) { finishFirst = () => res.end(body); announceFirst(); }
    else res.end(body);
  }, async (runtime) => {
    const first = requestVisionJson(runtime, "offline-1", "system", "prompt");
    const second = requestVisionJson(runtime, "offline-2", "system", "prompt");
    await firstArrived;
    try {
      assert.deepEqual(await second, { ok: true });
      assert.equal(calls, 2);
    } finally { finishFirst(); }
    assert.deepEqual(await first, { ok: true });
    assert.equal(calls, 2);
  });
});
