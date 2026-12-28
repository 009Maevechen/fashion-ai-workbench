import assert from "node:assert/strict";
import test from "node:test";
import {
  acquireProviderSlotWithMetrics,
  resetProviderConcurrencyForTests,
} from "../src/lib/provider-concurrency";
import {
  PoseAnalysisBatchError,
  runPoseAnalysisBatch,
} from "../src/lib/pose-analysis-batch";
import { POSE_ANALYSIS_VERSION } from "../src/lib/pose-analysis-version";
import {
  generationProviderConcurrency,
  providerSafeGenerationMode,
} from "../src/lib/generation-performance";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("provider-concurrency enforces shared account limit across workflow keys", async () => {
  resetProviderConcurrencyForTests();
  let running = 0;
  let peak = 0;

  const task = async (key: string) => {
    const { release } = await acquireProviderSlotWithMetrics(key, 2, {
      accountKey: "account:shared-1",
      accountMax: 2,
    });
    running += 1;
    peak = Math.max(peak, running);
    await delay(25);
    running -= 1;
    release();
  };

  await Promise.all([
    task("shared-1:model-tryon"),
    task("shared-1:model-pose"),
    task("shared-1:model-recolor"),
    task("shared-1:model-recolor-2"),
  ]);

  assert.equal(peak, 2);
});

test("provider-concurrency prioritizes tryon (high) while preventing starvation", async () => {
  resetProviderConcurrencyForTests();
  const order: string[] = [];
  const hold = await acquireProviderSlotWithMetrics("acc:m", 1, {
    accountKey: "account:acc",
    accountMax: 1,
  });

  const enqueue = (label: string, priority: "high" | "normal") =>
    acquireProviderSlotWithMetrics("acc:m", 1, {
      priority,
      accountKey: "account:acc",
      accountMax: 1,
    }).then(async ({ release, waitMs }) => {
      order.push(label);
      assert.ok(waitMs >= 0);
      await delay(5);
      release();
    });

  const pNormal1 = enqueue("normal-1", "normal");
  const pHigh1 = enqueue("tryon-1", "high");
  const pHigh2 = enqueue("tryon-2", "high");
  const pHigh3 = enqueue("tryon-3", "high");
  const pNormal2 = enqueue("normal-2", "normal");

  await delay(10);
  hold.release();
  await Promise.all([pNormal1, pHigh1, pHigh2, pHigh3, pNormal2]);

  // 换装优先获得前 2 个名额，随后防饥饿机制必须放行 normal-1，不能让 normal 一直饿死。
  assert.equal(order[0], "tryon-1");
  assert.equal(order[1], "tryon-2");
  assert.equal(order[2], "normal-1");
});

test("runPoseAnalysisBatch runs with max concurrency 2, dedupes identical images, and stops remaining on error", async () => {
  let running = 0;
  let peak = 0;
  let calls = 0;
  const progressSnapshots: number[] = [];

  const results = await runPoseAnalysisBatch(
    ["/pose/1.jpg", "/pose/1.jpg", "/pose/3.jpg"],
    async (image, index) => {
      calls += 1;
      running += 1;
      peak = Math.max(peak, running);
      await delay(25);
      running -= 1;
      return {
        referenceImage: image,
        garmentSide: index === 2 ? "back" : "front",
        shotType: "全身",
        poseDescription: `pose-${index + 1}`,
        framingDescription: "full",
        compositionDescription: "center",
        instruction: `pose-${index + 1}`,
        analysisVersion: POSE_ANALYSIS_VERSION,
        analyzedAt: new Date().toISOString(),
      };
    },
    {
      model: "qwen3-vl-plus",
      providerId: "prov-1",
      imageHashes: ["hash-a", "hash-a", "hash-c"],
      onProgress: async (list) => {
        progressSnapshots.push(list.length);
      },
    },
  );

  assert.equal(results.length, 3);
  assert.ok(peak <= 2);
  // 两张相同 hash-a 并发合并，只调用 2 次
  assert.equal(calls, 2);
  assert.ok(progressSnapshots.length >= 2);

  // 失败熔断：第 1 张失败后，尚未启动的第 3 张不应被启动
  const startedIndices: number[] = [];
  await assert.rejects(
    () =>
      runPoseAnalysisBatch(
        ["/p/1.jpg", "/p/2.jpg", "/p/3.jpg"],
        async (image, index) => {
          startedIndices.push(index);
          if (index === 0) {
            await delay(5);
            throw new Error("模拟识别失败");
          }
          await delay(30);
          return {
            referenceImage: image,
            garmentSide: "front",
            shotType: "全身",
            poseDescription: "ok",
            framingDescription: "full",
            compositionDescription: "center",
            instruction: "ok",
            analysisVersion: POSE_ANALYSIS_VERSION,
            analyzedAt: new Date().toISOString(),
          };
        },
        {
          model: "qwen3-vl-plus",
          providerId: "prov-1",
          concurrency: 2,
        },
      ),
    (error: unknown) => {
      assert.ok(error instanceof PoseAnalysisBatchError);
      assert.ok(!startedIndices.includes(2));
      return true;
    },
  );
});

test("SYC and FASHN concurrency protections remain intact", () => {
  assert.equal(generationProviderConcurrency("syc-openai-compatible", "fast"), 1);
  assert.equal(generationProviderConcurrency("syc-openai-compatible", "standard"), 1);
  assert.equal(providerSafeGenerationMode("syc-openai-compatible", "quality"), "standard");
  assert.equal(generationProviderConcurrency("fashn", "fast"), 2);
  assert.equal(generationProviderConcurrency("bfl", "standard"), 2);
});
