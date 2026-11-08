import assert from "node:assert/strict";
import test from "node:test";
import { filterModelReferenceCandidates } from "../src/lib/shein-model-reference-validation";

function candidate(name: string, imageCount: number) {
  return {
    name,
    gallery: Array.from({ length: imageCount }, (_, index) => ({
      view: index + 1,
      original: `https://img.ltwebstatic.com/${name}-${index + 1}.jpg`,
      fallback: `https://img.ltwebstatic.com/${name}-${index + 1}.webp`,
      alt: `${name} - View ${index + 1}`,
    })),
  };
}

test("候选四图预筛只保留至少四张模特图的商品", () => {
  const candidates = [candidate("A", 6), candidate("B", 5), candidate("C", 5)];
  const result = filterModelReferenceCandidates(candidates, {
    groups: [
      { candidate: 1, indices: [5, 2, 4, 1] },
      { candidate: 2, indices: [1, 3, 5] },
      { candidate: 3, indices: [] },
    ],
  }, 4);

  assert.deepEqual(result.map(item => item.name), ["A"]);
  assert.deepEqual(result[0].gallery.map(image => image.view), [5, 2, 4, 1]);
});

test("候选预筛忽略重复、越界和不存在的候选编号", () => {
  const candidates = [candidate("A", 5), candidate("B", 5)];
  const result = filterModelReferenceCandidates(candidates, {
    groups: [
      { candidate: 1, indices: [1, 1, 2, 99, 3, 4] },
      { candidate: 3, indices: [1, 2, 3, 4] },
    ],
  }, 4);

  assert.deepEqual(result.map(item => item.name), ["A"]);
  assert.deepEqual(result[0].gallery.map(image => image.view), [1, 2, 3, 4]);
});

test("旧三图模式仍按三张模特图门槛筛选", () => {
  const candidates = [candidate("A", 4)];
  const result = filterModelReferenceCandidates(candidates, {
    groups: [{ candidate: 1, indices: [2, 3, 4] }],
  }, 3);
  assert.deepEqual(result[0].gallery.map(image => image.view), [2, 3, 4]);
});
