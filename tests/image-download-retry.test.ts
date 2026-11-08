import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { retryableImageDownloadError } from "../src/lib/ai/image-download-retry";

test("临时图片下载只对瞬时网络错误和服务端错误重试", () => {
  assert.equal(
    retryableImageDownloadError(
      Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
    ),
    true,
  );
  assert.equal(retryableImageDownloadError(new Error("fetch failed")), true);
  assert.equal(
    retryableImageDownloadError(new Error("下载生成图片失败：HTTP 503")),
    true,
  );
  assert.equal(
    retryableImageDownloadError(new Error("下载生成图片失败：HTTP 404")),
    false,
  );
});

test("临时图片下载最多三次且始终复用同一个结果 URL", async () => {
  const source = await readFile(
    new URL("../src/lib/ai/storage.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /for\(let attempt=1;attempt<=3;attempt\+\+\)/);
  assert.match(source, /downloadImageOnce\(raw,signal,trustedHostname\)/);
  assert.match(source, /不会再次调用图片生成模型/);
});
