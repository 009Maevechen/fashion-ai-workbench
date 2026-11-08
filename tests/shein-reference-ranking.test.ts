import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { buildSheinReferenceSearch } from "../src/lib/shein-reference-query";

const require = createRequire(import.meta.url);
const {
  categoryCompatible,
  exactTypeMatch,
  prioritizeCandidates,
  relaxedSearchQuery,
  similarTypeMatch,
  subcategoryMatch,
} = require("../electron/shein-references.cjs") as {
  categoryCompatible: (title: string, category: string) => boolean;
  exactTypeMatch: (title: string, input: { category: string; subcategory?: string; garmentType?: string; length?: string; silhouette?: string; material?: string; fit?: string }) => { known: boolean; specific: boolean; matched: boolean; label: string };
  similarTypeMatch: (title: string, input: { category: string; subcategory?: string; garmentType?: string; length?: string; silhouette?: string; material?: string; fit?: string }) => { known: boolean; matched: boolean; exact: boolean; tier: string; label: string };
  relaxedSearchQuery: (query: string) => string;
  subcategoryMatch: (title: string, subcategory: string) => { known: boolean; matched: boolean };
  prioritizeCandidates: <T extends { title: string; salesText: string }>(items: T[], query: string, category: string, subcategory?: string, garmentType?: string, length?: string, silhouette?: string, material?: string, fit?: string) => Array<T & { subcategoryMatched: boolean; exactTypeMatched: boolean; salesCount: number }>;
};

test("SHEIN 搜索词使用视觉识别的细分类", () => {
  const result = buildSheinReferenceSearch({
    productType: "上衣",
    garmentProfile: {
      primaryCategory: "上衣",
      secondaryCategory: "开衫",
      garmentType: "长袖针织开衫",
      protectedDetails: [], forbiddenChanges: [], riskWarnings: [],
      confidence: 0.95, source: "ai",
    },
  });
  assert.equal(result.subcategory, "开衫");
  assert.match(result.query, /cardigan/);
});

test("SHEIN 候选硬性排除不同服装大类", () => {
  assert.equal(categoryCompatible("Women's Floral Maxi Dress", "上衣"), false);
  assert.equal(categoryCompatible("Women's Pleated Skirt", "裤子"), false);
  assert.equal(categoryCompatible("Women's Wide Leg Pants", "裤子"), true);
  assert.equal(categoryCompatible("Women's Knit Cardigan", "外套"), true);
});

test("SHEIN 细分类匹配后在同层候选中按真实销量优先", () => {
  assert.equal(subcategoryMatch("Women's Basic T-Shirt", "衬衫").matched, false);
  const ranked = prioritizeCandidates([
    { title: "Women's Knit Sweater Pullover", salesText: "10k+ sold" },
    { title: "Women's Button Up Blouse", salesText: "900k+ sold" },
    { title: "Women's Casual Maxi Dress", salesText: "1m+ sold" },
    { title: "Women's Solid Sweater", salesText: "500k+ sold" },
  ], "women knit sweater", "上衣", "毛衣");

  assert.deepEqual(ranked.map(item => item.title), [
    "Women's Solid Sweater",
    "Women's Knit Sweater Pullover",
  ]);
  assert.deepEqual(ranked.map(item => item.salesCount), [500_000, 10_000]);
});

test("SHEIN 高腰牛仔短裙只接受原图同类型，拒绝格纹百褶裙和不同长度", () => {
  const target = {
    category: "裙子",
    subcategory: "半身裙",
    garmentType: "高腰牛仔短裙",
    length: "短款",
    silhouette: "包臀",
    material: "牛仔布",
    fit: "修身",
  };
  const matching = exactTypeMatch("Women's High Waisted Bodycon Blue Denim Mini Skirt", target);
  assert.equal(matching.known, true);
  assert.equal(matching.specific, true);
  assert.equal(matching.matched, true);
  assert.match(matching.label, /牛仔半身裙/);
  assert.equal(exactTypeMatch("Women's Blue Plaid Pleated Mini Skirt", target).matched, false);
  assert.equal(exactTypeMatch("Women's High Waisted Bodycon Denim Maxi Skirt", target).matched, false);

  const ranked = prioritizeCandidates([
    { title: "Women's Blue Plaid Pleated Mini Skirt", salesText: "10k+ sold" },
    { title: "Women's High Waisted Bodycon Blue Denim Mini Skirt", salesText: "1k+ sold" },
    { title: "Women's High Waisted Bodycon Denim Maxi Skirt", salesText: "20k+ sold" },
  ], "blue denim high waist bodycon mini denim skirt women skirt", target.category, target.subcategory, target.garmentType, target.length, target.silhouette, target.material, target.fit);
  assert.deepEqual(ranked.map(item => item.title), [
    "Women's High Waisted Bodycon Blue Denim Mini Skirt",
  ]);
});

test("严格候选不足时接受同核心类型相似款，但拒绝不同材质裙型和明确冲突长度", () => {
  const target = {
    category: "裙子",
    subcategory: "半身裙",
    garmentType: "高腰牛仔短裙",
    length: "短款",
    silhouette: "包臀",
    material: "牛仔布",
    fit: "修身",
  };
  const similar = similarTypeMatch("Women's Raw Hem Blue Denim Mini Skirt", target);
  assert.equal(similar.matched, true);
  assert.equal(similar.exact, false);
  assert.equal(similar.tier, "similar_type");
  assert.equal(similarTypeMatch("Women's Plaid Pleated Mini Skirt", target).matched, false);
  assert.equal(similarTypeMatch("Women's Denim Pleated Mini Skirt", target).matched, false);
  assert.equal(similarTypeMatch("Women's Bodycon Denim Maxi Skirt", target).matched, false);

  const ranked = prioritizeCandidates([
    { title: "Women's Raw Hem Blue Denim Mini Skirt", salesText: "20 sold" },
    { title: "Women's High Waisted Bodycon Blue Denim Mini Skirt", salesText: "5 sold" },
  ], "blue denim high waist bodycon mini denim skirt women skirt", target.category, target.subcategory, target.garmentType, target.length, target.silhouette, target.material, target.fit);
  assert.deepEqual(ranked.map(item => item.title), [
    "Women's High Waisted Bodycon Blue Denim Mini Skirt",
    "Women's Raw Hem Blue Denim Mini Skirt",
  ]);
  assert.equal(relaxedSearchQuery("blue denim high waist bodycon mini denim skirt women skirt"), "blue denim skirt women");
});

test("复合连衣裙类型优先于吊带、衬衫和针织上衣规则", () => {
  assert.equal(
    exactTypeMatch("Women's Cami Slip Mini Dress", { category: "连衣裙", garmentType: "吊带裙", length: "短款" }).matched,
    true,
  );
  assert.equal(
    exactTypeMatch("Women's Strappy Camisole Top", { category: "连衣裙", garmentType: "吊带裙", length: "短款" }).matched,
    false,
  );
  assert.equal(
    exactTypeMatch("Women's Shirt Dress", { category: "连衣裙", garmentType: "衬衫裙" }).matched,
    true,
  );
});

test("CH00605 搜索词保留原图识别出的牛仔短款包臀高腰类型", () => {
  const result = buildSheinReferenceSearch({
    productType: "半身裙",
    garmentProfile: {
      primaryCategory: "裙子",
      secondaryCategory: "半身裙",
      garmentType: "高腰牛仔短裙",
      silhouette: "包臀",
      length: "短款",
      fit: "修身",
      material: "牛仔布",
      protectedDetails: [], forbiddenChanges: [], riskWarnings: [],
      confidence: 0.95, source: "ai",
    },
    attributes: { mainColor: "浅蓝色", garmentLength: "短款", fit: "修身", fabric: "牛仔布" },
  });
  assert.match(result.query, /blue/);
  assert.match(result.query, /denim/);
  assert.match(result.query, /high waist/);
  assert.match(result.query, /bodycon/);
  assert.match(result.query, /mini/);
});
