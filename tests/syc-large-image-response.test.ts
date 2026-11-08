import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseSycImageResponse } from "../src/lib/ai/providers/syc/response-parser";

const base64 = (megabytes: number) => crypto.randomBytes(Math.round(megabytes * 1024 * 1024 * 0.75)).toString("base64");

test("几十 MB 的 b64_json 图片也能解析（以前超过约 8MB 会 Maximum call stack size exceeded）", () => {
  for (const megabytes of [1, 8, 16, 32]) {
    const encoded = base64(megabytes);
    const result = parseSycImageResponse({ data: [{ b64_json: encoded }] });
    assert.equal(result.imageBase64, encoded, `${megabytes}MB`);
    assert.equal(result.mimeType, "image/png");
  }
});

test("大体积 data URL 同样可以解析，并保留正确的图片类型", () => {
  const encoded = base64(16);
  const result = parseSycImageResponse({ data: [{ url: `data:image/jpeg;base64,${encoded}` }] });
  assert.equal(result.imageBase64, encoded);
  assert.equal(result.mimeType, "image/jpeg");
});

test("带换行的 Base64 会去掉空白；混入非 Base64 字符的文本不会被当成图片", () => {
  const encoded = base64(0.2);
  const wrapped = encoded.replace(/(.{76})/g, "$1\n");
  assert.equal(parseSycImageResponse({ data: [{ b64_json: wrapped }] }).imageBase64, encoded);
  assert.throws(() => parseSycImageResponse({ data: [{ b64_json: `${encoded.slice(0, 200)}!!不是图片!!${encoded.slice(200)}` }] }), /没有可读取的真实图片|无效/);
  assert.throws(() => parseSycImageResponse({ data: [{ b64_json: "短文本" }] }), /没有可读取的真实图片/);
});

test("图片链接仍按链接处理", () => {
  const result = parseSycImageResponse({ data: [{ url: "https://example.com/a.png" }] });
  assert.equal(result.temporaryImageUrl, "https://example.com/a.png");
  assert.equal(result.imageBase64, undefined);
});
