import assert from "node:assert/strict";
import test from "node:test";
import { resolveGenerationQualityBaseline } from "../src/lib/generation-quality-baseline";

test("普通生成始终以本次正式源图验收，不继承历史任务基线", async () => {
  let checked = false;
  const result = await resolveGenerationQualityBaseline({
    sourceImage: "/api/files/SKU/pose/current.jpg",
    requestedBaseline: "/api/files/SKU/source/deleted.jpg",
    inheritedBaseline: "/api/files/SKU/source/older.jpg",
    correction: false,
    exists: async () => {
      checked = true;
      return false;
    },
  });

  assert.deepEqual(result, {
    url: "/api/files/SKU/pose/current.jpg",
    usedFallback: false,
  });
  assert.equal(checked, false);
});

test("连续修改的历史画质基线不存在时在提交前回退到当前源图", async () => {
  const result = await resolveGenerationQualityBaseline({
    sourceImage: "/api/files/SKU/recolor/current.jpg",
    inheritedBaseline: "/api/files/SKU/source/deleted.jpg",
    correction: true,
    exists: async () => false,
  });

  assert.deepEqual(result, {
    url: "/api/files/SKU/recolor/current.jpg",
    usedFallback: true,
  });
});

test("连续修改仍保留真实存在的最早画质基线", async () => {
  const result = await resolveGenerationQualityBaseline({
    sourceImage: "/api/files/SKU/recolor/current.jpg",
    inheritedBaseline: "/api/files/SKU/tryon/original.jpg",
    correction: true,
    exists: async (url) => url.endsWith("/original.jpg"),
  });

  assert.deepEqual(result, {
    url: "/api/files/SKU/tryon/original.jpg",
    usedFallback: false,
  });
});
