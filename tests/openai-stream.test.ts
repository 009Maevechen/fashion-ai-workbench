import test from "node:test";
import assert from "node:assert/strict";
import { parseOpenAiChatStream } from "../src/lib/ai/openai-stream";

test("SYC流式图片识别响应可以还原完整JSON文字", () => {
  const body = [
    'data: {"choices":[{"delta":{"content":"{\\"regions\\":["}}]}',
    'data: {"choices":[{"delta":{"content":"{\\"type\\":\\"frontView\\"}"}}]}',
    'data: {"choices":[{"delta":{"content":"]}"}}]}',
    'data: {"choices":[],"usage":{"prompt_tokens":8000}}',
    "data: [DONE]",
  ].join("\n\n");
  assert.equal(parseOpenAiChatStream(body), '{"regions":[{"type":"frontView"}]}');
});

test("流式解析兼容数组内容并忽略损坏事件", () => {
  const body = [
    'data: {"choices":[{"delta":{"content":[{"type":"text","text":"服装"}]}}]}',
    "data: not-json",
    'data: {"choices":[{"delta":{"content":"细节"}}]}',
    "data: [DONE]",
  ].join("\n");
  assert.equal(parseOpenAiChatStream(body), "服装细节");
});
