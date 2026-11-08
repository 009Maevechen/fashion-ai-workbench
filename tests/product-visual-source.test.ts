import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ensureFocusedGarmentRegions,
  selectProductVisualSource,
  selectReliableFrontFocus,
} from "../src/lib/ai/product-visual-source";

const visualAnalyzeRoute = readFileSync(new URL("../src/app/api/projects/[id]/visual-analyze/route.ts", import.meta.url), "utf8");
const productAnalyzeRoute = readFileSync(new URL("../src/app/api/projects/[id]/product-analyze/route.ts", import.meta.url), "utf8");
const visualVersion = readFileSync(new URL("../src/lib/product-visual-version.ts", import.meta.url), "utf8");

test("精确识别始终运行语义定位，不再用已确认资料跳过模型", () => {
  assert.match(visualAnalyzeRoute, /const modelDetected = await detectProductVisualRegions/);
  assert.doesNotMatch(visualAnalyzeRoute, /canBuildDetailsFromConfirmedFocus/);
  assert.match(visualVersion, /visual-region-v8-semantic-crop-audit/);
});

test("重新精确识别会替换旧 AI 裁图但保留人工上传与人工框选", () => {
  assert.match(visualAnalyzeRoute, /existingEvidence\.source === "manual" \|\| existingEvidence\.source === "manual_crop"/);
  assert.match(visualAnalyzeRoute, /evidence\?\.source === "ai_crop"/);
  assert.match(visualAnalyzeRoute, /moveFileToTrash/);
});

test("商品属性识别与细节识别统一优先使用已框选的真实服装主体", () => {
  assert.match(productAnalyzeRoute, /selectProductVisualSource\(project\.assets\)/);
  assert.match(productAnalyzeRoute, /selectProductVisualSource\(current\.assets\) !== sourceImage/);
});

test("细节识别优先使用已框选的服装主体图，避免整张商品拼图干扰", () => {
  assert.equal(selectProductVisualSource({
    garmentCropImage: "/api/files/SKU/source/garment-crop.jpg",
    garmentEnhancedImage: "/api/files/SKU/source/product-detail-master.jpg",
    garmentImage: "/api/files/SKU/source/product.jpg",
  }), "/api/files/SKU/source/garment-crop.jpg");
});

test("没有主体裁图时仍按高清图、原图顺序回退", () => {
  assert.equal(selectProductVisualSource({
    garmentEnhancedImage: "/api/files/SKU/source/product-detail-master.jpg",
    garmentImage: "/api/files/SKU/source/product.jpg",
  }), "/api/files/SKU/source/product-detail-master.jpg");
  assert.equal(selectProductVisualSource({
    garmentImage: "/api/files/SKU/source/product.jpg",
  }), "/api/files/SKU/source/product.jpg");
});

test("主体图存在但模型局部全部被拒绝时只补完整正面，不用固定框冒充细节", () => {
  const result = ensureFocusedGarmentRegions({ regions: [], missing: [{
    type: "neckline",
    label: "领口",
    reason: "模型小框实际为人物颈部",
  }] }, true);
  assert.deepEqual(result.regions.map((region) => region.type), ["frontView"]);
  assert.equal(result.regions[0].boundingBox.width, 1);
  assert.match(result.regions[0].reason, /不从固定坐标猜测/);
  assert.equal(result.missing[0]?.type, "neckline");
});

test("模型已有合格细节时只补主体正面且不覆盖模型结果", () => {
  const detected = {
    regions: [{
      type: "fabric" as const,
      label: "蕾丝纹理",
      confidence: 0.94,
      boundingBox: { x: 0.2, y: 0.3, width: 0.4, height: 0.4 },
      needsReview: false,
      reason: "清晰可见",
      usableForGeneration: true,
      visibleEvidence: "蕾丝纹理完整",
      viewDirection: "detail" as const,
      targetCoverage: 0.8,
    }],
    missing: [],
  };
  const result = ensureFocusedGarmentRegions(detected, true);
  assert.deepEqual(result.regions.map((region) => region.type), ["fabric", "frontView"]);
});

test("商品属性不能反向触发固定位置的领口袖口下摆或面料裁图", () => {
  const result = ensureFocusedGarmentRegions({ regions: [], missing: [] }, true);
  assert.deepEqual(result.regions.map((region) => region.type), ["frontView"]);
  assert.equal(result.regions.every((region) => region.needsReview), true);
  assert.equal(result.regions.every((region) => region.visibleEvidence.includes("真实服装主体")), true);
});

test("未经视觉定位时不创建任何语义细节裁图", () => {
  const result = ensureFocusedGarmentRegions({ regions: [], missing: [] }, true);
  const types = result.regions.map((region) => region.type);
  assert.equal(types.includes("print"), false);
  assert.equal(types.includes("sleeve"), false);
  assert.equal(types.includes("neckline"), false);
  assert.equal(types.includes("hem"), false);
  assert.equal(types.includes("fabric"), false);
});

test("无拼接、无包边和无法确认织法不能反向触发车线素材", () => {
  const result = ensureFocusedGarmentRegions({ regions: [], missing: [] }, true);
  assert.equal(result.regions.some((region) => region.type === "stitching"), false);
});

test("拼图中只有完整正面候选可以作为自动主体裁图", () => {
  const completeFront = {
    type: "frontView" as const,
    label: "黑色亮片连衣裙完整正面",
    confidence: 0.94,
    boundingBox: { x: 0.24, y: 0.14, width: 0.43, height: 0.82 },
    needsReview: true,
    reason: "目标商品完整可见",
    usableForGeneration: true,
    visibleEvidence: "黑色亮片裙完整领口、肩部和下摆",
    viewDirection: "front" as const,
    targetCoverage: 0.88,
  };
  const modelInset = {
    ...completeFront,
    type: "detail" as const,
    label: "右侧模特图",
    boundingBox: { x: 0.68, y: 0.3, width: 0.3, height: 0.6 },
  };
  assert.deepEqual(selectReliableFrontFocus({
    regions: [modelInset, completeFront],
    missing: [],
  }), completeFront);
});

test("不完整或低置信度正面候选不能自动裁成服装主体", () => {
  assert.equal(selectReliableFrontFocus({
    regions: [{
      type: "frontView",
      label: "局部服装",
      confidence: 0.76,
      boundingBox: { x: 0.3, y: 0.3, width: 0.2, height: 0.25 },
      needsReview: true,
      reason: "只看见局部",
      usableForGeneration: true,
      visibleEvidence: "下摆缺失",
      viewDirection: "front",
      targetCoverage: 0.45,
    }],
    missing: [],
  }), undefined);
});
