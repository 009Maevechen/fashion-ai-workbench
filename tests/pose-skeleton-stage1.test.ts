import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import sharp from "sharp";
import {
  COCO_BODY_AND_FOOT_SPECS,
  COCO_LEFT_HAND_SPECS,
  COCO_RIGHT_HAND_SPECS,
  classifyKeypointVisibility,
  providerPoseControlCapabilities,
  summarizePoseCoverage,
  type PoseKeypoint,
} from "../src/lib/pose-skeleton";

const require = createRequire(import.meta.url);

test("骨骼关键点规范覆盖 23 个身体足部点与双手各 21 点，明确区分人体左右", () => {
  assert.equal(COCO_BODY_AND_FOOT_SPECS.length, 23);
  assert.equal(COCO_LEFT_HAND_SPECS.length, 21);
  assert.equal(COCO_RIGHT_HAND_SPECS.length, 21);

  const names = new Set(COCO_BODY_AND_FOOT_SPECS.map((item) => item.name));
  for (const required of [
    "nose", "left_eye", "right_eye", "left_ear", "right_ear",
    "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
    "left_wrist", "right_wrist", "left_hip", "right_hip",
    "left_knee", "right_knee", "left_ankle", "right_ankle",
    "left_heel", "right_heel", "left_big_toe", "right_big_toe",
  ]) {
    assert.equal(names.has(required), true, `缺少关键点 ${required}`);
  }
});

test("可见性分类严格区分画外、可见、遮挡和未知，不编造深度", () => {
  assert.deepEqual(classifyKeypointVisibility(200, 300, 1000, 1500, 0.85), {
    visibility: "visible",
    occluded: false,
    outOfFrame: false,
  });
  assert.deepEqual(classifyKeypointVisibility(200, 300, 1000, 1500, 0.22), {
    visibility: "occluded",
    occluded: true,
    outOfFrame: false,
  });
  assert.deepEqual(classifyKeypointVisibility(200, 1600, 1000, 1500, 0.6), {
    visibility: "out_of_frame",
    occluded: "unknown",
    outOfFrame: true,
  });
  assert.deepEqual(classifyKeypointVisibility(200, 300, 1000, 1500, 0.05), {
    visibility: "unknown",
    occluded: "unknown",
    outOfFrame: false,
  });
});

test("生图服务商能力矩阵诚实声明，不将普通多图参考伪装为 ControlNet", () => {
  for (const type of ["syc-openai-compatible", "volcengine", "openai-compatible", "flux", "custom", "fashn", "bfl"]) {
    const cap = providerPoseControlCapabilities(type);
    assert.equal(cap.controlNetPose, false);
    assert.equal(cap.dedicatedPoseControl, false);
    assert.equal(cap.depthControl, false);
    assert.equal(cap.poseStrengthControl, false);
  }
  assert.equal(providerPoseControlCapabilities("volcengine").multiImageReference, true);
  assert.equal(providerPoseControlCapabilities("fashn").multiImageReference, false);
  assert.equal(providerPoseControlCapabilities("bfl").singleImageReference, false);
});

test("真实 DWPose ONNX 推理在真实服装人像上检出躯干与双手 21 点", async (t) => {
  const modelDir = path.join(os.homedir(), "Library", "Application Support", "跨境视觉服务系统", "data", "models", "dwpose");
  const sampleImage = "/Users/maeve/Documents/生图工作台/outputs/JL34285/pose/JL34285_original_pose01.jpg";
  if (!fs.existsSync(path.join(modelDir, "dw-ll_ucoco_384.onnx")) || !fs.existsSync(sampleImage)) {
    t.skip("本地 ONNX 权重或真实样例图片不存在，跳过本机实图推理测试");
    return;
  }

  const { runInference } = require("../scripts/dwpose-worker.cjs") as {
    runInference: (input: { imageBuffer: Buffer; modelDir: string }) => Promise<{
      width: number;
      height: number;
      inferenceMs: number;
      personCount: number;
      box: { x: number; y: number; width: number; height: number; confidence: number } | null;
      keypoints: Array<{ x: number; y: number; score: number }>;
    }>;
  };
  const buffer = fs.readFileSync(sampleImage);
  const result = await runInference({ imageBuffer: buffer, modelDir });

  assert.equal(result.personCount >= 1, true);
  assert.ok(result.box && result.box.confidence > 0.7);
  assert.equal(result.keypoints.length, 133);

  const bodyKeypoints: PoseKeypoint[] = COCO_BODY_AND_FOOT_SPECS.map((spec) => {
    const kp = result.keypoints[spec.index];
    const vis = classifyKeypointVisibility(kp.x, kp.y, result.width, result.height, kp.score);
    return {
      ...spec,
      x: kp.x,
      y: kp.y,
      nx: kp.x / result.width,
      ny: kp.y / result.height,
      confidence: kp.score,
      ...vis,
      depth: "unknown",
    };
  });
  const leftHand: PoseKeypoint[] = COCO_LEFT_HAND_SPECS.map((spec) => {
    const kp = result.keypoints[spec.index];
    const vis = classifyKeypointVisibility(kp.x, kp.y, result.width, result.height, kp.score);
    return { ...spec, x: kp.x, y: kp.y, nx: kp.x / result.width, ny: kp.y / result.height, confidence: kp.score, ...vis, depth: "unknown" };
  });
  const rightHand: PoseKeypoint[] = COCO_RIGHT_HAND_SPECS.map((spec) => {
    const kp = result.keypoints[spec.index];
    const vis = classifyKeypointVisibility(kp.x, kp.y, result.width, result.height, kp.score);
    return { ...spec, x: kp.x, y: kp.y, nx: kp.x / result.width, ny: kp.y / result.height, confidence: kp.score, ...vis, depth: "unknown" };
  });

  const coverage = summarizePoseCoverage(bodyKeypoints, leftHand, rightHand);
  assert.equal(coverage.visibleBody >= 12, true, `期望可见身体关键点 >= 12，实际 ${coverage.visibleBody}`);
  assert.equal(coverage.leftHandVisible >= 10, true, `期望左手可见关键点 >= 10，实际 ${coverage.leftHandVisible}`);
  assert.equal(coverage.rightHandVisible >= 10, true, `期望右手可见关键点 >= 10，实际 ${coverage.rightHandVisible}`);

  const meta = await sharp(buffer).rotate().metadata();
  assert.equal(result.width, meta.width);
  assert.equal(result.height, meta.height);
});
