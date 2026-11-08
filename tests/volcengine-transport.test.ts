import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  describeVolcengineConnectionError,
  VOLCENGINE_MIN_REQUEST_TIMEOUT_MS,
  volcengineRequestTimeoutMs,
} from "../src/lib/ai/volcengine-transport";

const providerSource=readFileSync(
  new URL("../src/lib/ai/providers/volcengine.ts",import.meta.url),
  "utf8",
);

test("火山生图等待时间不得被全局三分钟上限提前截断",()=>{
  assert.equal(volcengineRequestTimeoutMs(180_000),VOLCENGINE_MIN_REQUEST_TIMEOUT_MS);
  assert.equal(volcengineRequestTimeoutMs(900_000),900_000);
});

test("火山网络错误会保留底层原因并区分超时与响应中断",()=>{
  const timeout=Object.assign(new Error("Seedream 图像生成等待超时"),{code:"ETIMEDOUT"});
  assert.match(describeVolcengineConnectionError(timeout,600_000),/超过 10 分钟/);
  const reset=Object.assign(new Error("socket closed"),{code:"ECONNRESET"});
  const resetMessage=describeVolcengineConnectionError(reset,600_000);
  assert.match(resetMessage,/连接或响应传输被中途关闭/);
  assert.match(resetMessage,/ECONNRESET/);
});

test("嵌套 fetch failed 不再吞掉真正的 socket 错误码",()=>{
  const cause=Object.assign(new Error("other side closed"),{code:"UND_ERR_SOCKET"});
  const error=new TypeError("fetch failed",{cause});
  const message=describeVolcengineConnectionError(error,600_000);
  assert.match(message,/fetch failed → other side closed/);
  assert.match(message,/UND_ERR_SOCKET/);
});

test("HTTP2 PING 被取消时按连接或响应中断解释",()=>{
  const cause=Object.assign(new Error("HTTP2 ping cancelled"),{code:"ERR_HTTP2_PING_CANCEL"});
  const error=Object.assign(new Error("The pending stream has been canceled",{cause}),{code:"ERR_HTTP2_STREAM_CANCEL"});
  const message=describeVolcengineConnectionError(error,600_000);
  assert.match(message,/连接或响应传输被中途关闭/);
  assert.match(message,/ERR_HTTP2_STREAM_CANCEL/);
  assert.match(message,/ERR_HTTP2_PING_CANCEL/);
});

test("火山图片生成使用独立 HTTPS 1.1 长连接且断线后不自动重放",()=>{
  assert.match(providerSource,/import https from "node:https"/);
  assert.match(providerSource,/const requestHandle=https\.request/);
  assert.match(providerSource,/agent:false/);
  assert.match(providerSource,/setKeepAlive\(true,VOLCENGINE_TCP_KEEPALIVE_MS\)/);
  assert.doesNotMatch(providerSource,/import http2 from "node:http2"/);
  assert.doesNotMatch(providerSource,/retry|重试请求/i);
});
