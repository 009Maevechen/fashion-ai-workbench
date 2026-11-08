import test from "node:test";
import assert from "node:assert/strict";
import { runPoseAnalysisBatch, PoseAnalysisBatchError } from "../src/lib/pose-analysis-batch";
import { POSE_ANALYSIS_VERSION } from "../src/lib/pose-analysis-version";
import type { PoseReferenceAnalysis } from "../src/lib/db";
import { readFileSync } from "node:fs";

const images = ["first", "second", "third"];
const options = { model: "vision", providerId: "syc" };
function result(image: string): PoseReferenceAnalysis {
  return { referenceImage: image, shotType: "上半身", poseDescription: "自然站立",
    framingDescription: "上边缘在肩部，下边缘在腰部", compositionDescription: "居中",
    instruction: "自然站立", analysisVersion: POSE_ANALYSIS_VERSION };
}

test("第一张识别失败，第二第三张绝不提交也不自动重试", async () => {
  const calls: string[] = [];
  await assert.rejects(runPoseAnalysisBatch(images, async (image) => {
    calls.push(image); throw new Error("HTTP 499");
  }, options), /第 1 张；已完成 0\/3 张，后续图片未提交.*HTTP 499/);
  assert.deepEqual(calls, ["first"]);
});

test("逐张持久化，第二张失败后保留第一张；手动重试从第二张继续", async () => {
  let checkpoint: PoseReferenceAnalysis[] = [];
  const calls: string[] = [];
  try {
    await runPoseAnalysisBatch(images, async (image) => {
      calls.push(image);
      if (image === "second") throw new Error("HTTP 499");
      return result(image);
    }, { ...options, onProgress: async (items) => { checkpoint = items; } });
    assert.fail("must stop");
  } catch (error) {
    assert.ok(error instanceof PoseAnalysisBatchError);
    assert.deepEqual(error.analyses, checkpoint);
  }
  assert.deepEqual(calls, ["first", "second"]);
  calls.length = 0;
  const completed = await runPoseAnalysisBatch(images, async (image) => {
    calls.push(image); return result(image);
  }, { ...options, previous: checkpoint });
  assert.deepEqual(calls, ["second", "third"]);
  assert.equal(completed.length, 3);
});

test("上一张保存完成后才提交下一张，不启动并发请求", async () => {
  const events: string[] = [];
  await runPoseAnalysisBatch(images, async (image) => {
    events.push(`send:${image}`); return result(image);
  }, { ...options, onProgress: async (items) => {
    await new Promise((resolve) => setTimeout(resolve, 5)); events.push(`save:${items.length}`);
  } });
  assert.deepEqual(events, ["send:first", "save:1", "send:second", "save:2", "send:third", "save:3"]);
});

test("参考图、模型、提供商或规则版本改变后不复用旧识别结果", async () => {
  for (const changed of [
    { recognitionModel: "old-model" }, { recognitionProviderId: "old-provider" },
    { analysisVersion: "old-version" }, { referenceImage: "old-image" },
  ]) {
    const calls: string[] = [];
    await runPoseAnalysisBatch(images, async (image) => {
      calls.push(image); return result(image);
    }, { ...options, previous: [{ ...result("first"), recognitionModel: options.model,
      recognitionProviderId: options.providerId, ...changed }] });
    assert.deepEqual(calls, images);
  }
});

test("检查点保存失败后也不继续提交下一张", async () => {
  const calls: string[] = [];
  await assert.rejects(runPoseAnalysisBatch(images, async (image) => {
    calls.push(image); return result(image);
  }, { ...options, onProgress: async () => { throw new Error("磁盘写入失败"); } }), /磁盘写入失败/);
  assert.deepEqual(calls, ["first"]);
});

test("服务端保存部分结果，客户端在报错前接收成功部分", () => {
  const route = readFileSync(new URL("../src/app/api/projects/[id]/pose-analyze/route.ts", import.meta.url), "utf8");
  assert.match(route, /updateProjectWith/);
  assert.match(route, /onProgress/);
  assert.match(route, /analyses: error.analyses/);
  const panel = readFileSync(new URL("../src/components/workbench/PosePanel.tsx", import.meta.url), "utf8");
  const start = panel.indexOf("async function analyzeReferences()");
  const stop = panel.indexOf("async function clearAllAssets()", start);
  const handler = panel.slice(start, stop);
  assert.ok(handler.indexOf("setReferenceAnalyses(data.analyses)") < handler.indexOf("throw new Error(data.error"));
});
