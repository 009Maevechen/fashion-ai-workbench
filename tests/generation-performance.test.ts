import test from "node:test";
import assert from "node:assert/strict";
import { generationProviderConcurrency, providerSafeGenerationMode } from "../src/lib/generation-performance";
import { readFileSync } from "node:fs";

const jobRunner = readFileSync(
  new URL("../src/lib/job-runner.ts", import.meta.url),
  "utf8",
);
const recolorPanel = readFileSync(
  new URL("../src/components/workbench/RecolorPanel.tsx", import.meta.url),
  "utf8",
);
const recolorRoute = readFileSync(
  new URL("../src/app/api/recolor/route.ts", import.meta.url),
  "utf8",
);

test("SYC 中转站保持单并发，避免 499 和账号池拥塞", () => {
  assert.equal(generationProviderConcurrency("syc-openai-compatible", "fast"), 1);
  assert.equal(generationProviderConcurrency("syc-openai-compatible", "quality"), 1);
});

test("SYC 精细档按标准档提交，避开 CDN 75 秒超时；其他服务商保持原档位", () => {
  assert.equal(providerSafeGenerationMode("syc-openai-compatible", "quality"), "standard");
  assert.equal(providerSafeGenerationMode("syc-openai-compatible", "standard"), "standard");
  assert.equal(providerSafeGenerationMode("syc-openai-compatible", "fast"), "fast");
  assert.equal(providerSafeGenerationMode("volcengine", "quality"), "quality");
  assert.equal(providerSafeGenerationMode("openai-compatible", "quality"), "quality");
});

test("档位降级在算尺寸和写调用记录之前完成，局部重绘和咒语修改都经过这里", () => {
  const workflow = readFileSync(new URL("../src/lib/workflow.ts", import.meta.url), "utf8");
  const capAt = workflow.indexOf("args.mode = providerSafeGenerationMode(choice.type, args.mode)");
  assert.ok(capAt > 0);
  assert.ok(capAt < workflow.indexOf("resolveSizeTier(args.mode)"));
  assert.ok(capAt < workflow.indexOf("generationMode: args.mode"));
});

test("直连服务的三姿势和复色可以受控并行", () => {
  assert.equal(generationProviderConcurrency("openai-compatible", "fast"), 3);
  assert.equal(generationProviderConcurrency("openai-compatible", "standard"), 2);
  assert.equal(generationProviderConcurrency("volcengine", "quality"), 2);
  assert.equal(generationProviderConcurrency("fashn", "fast"), 2);
});

test("不同复色姿势不会被误判成同一重复任务且允许两组复色并行", () => {
  assert.match(jobRunner, /:slot-\$\{String\(payload\.slot\|\|"batch"\)\}/);
  assert.match(jobRunner, /MAX_CONCURRENT_RECOLOR_OPERATIONS=2/);
});

test("复色在写入生成状态和进入队列前检查模型可用性", () => {
  assert.match(recolorPanel, /assertRecolorModelReady\(modelPreference\);[\s\S]*const generationStartedAt/);
  assert.match(recolorRoute, /await resolveWorkflowModel\([\s\S]*"recolor"/);
});

test("后台操作结束后会对账项目生成状态", () => {
  assert.match(jobRunner, /finally \{[\s\S]*await reconcileGeneratingProjects\(\)/);
});
