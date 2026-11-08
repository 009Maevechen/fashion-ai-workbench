import test from "node:test";
import assert from "node:assert/strict";
import { isSafePreRequestFailure } from "../src/lib/ai/provider-retry-policy";

test("请求发送前的连接故障允许安全重试", () => {
  assert.equal(isSafePreRequestFailure(new Error("getaddrinfo ENOTFOUND api.example.com")), true);
  assert.equal(isSafePreRequestFailure(new Error("ECONNREFUSED: connection refused")), true);
  assert.equal(isSafePreRequestFailure(new Error("UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error")), true);
});

test("可能已完成推理计费的断连不得自动重试", () => {
  assert.equal(isSafePreRequestFailure(new Error("ECONNRESET: socket hang up")), false);
  assert.equal(isSafePreRequestFailure(new Error("Remote end closed connection without response")), false);
  assert.equal(isSafePreRequestFailure(new Error("response timeout after 180 seconds")), false);
});
