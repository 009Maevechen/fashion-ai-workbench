import assert from "node:assert/strict";
import test from "node:test";
import {
  COCO_BODY_AND_FOOT_SPECS,
  COCO_LEFT_HAND_SPECS,
  COCO_RIGHT_HAND_SPECS,
  POSE_MAP_FORMAT,
  POSE_SKELETON_DETECTOR_ID,
  POSE_SKELETON_DETECTOR_VERSION,
  POSE_SKELETON_PREPROCESS_VERSION,
  classifyKeypointVisibility,
  summarizePoseCoverage,
  type PoseDetectionRecord,
  type PoseKeypoint,
  type PosePersonSkeleton,
} from "../src/lib/pose-skeleton";
import { analyzePoseGeometry, formatStructuredPoseConstraints } from "../src/lib/pose-geometry-analysis";
import { extractAnatomicalProportions, retargetPoseSkeleton } from "../src/lib/pose-retargeting";
import { verifyPoseSkeletonMatch } from "../src/lib/pose-skeleton-verification";

function makeRecord(
  coords: Record<string, [number, number, number?]>,
  options: { width?: number; height?: number; faceVisibleCount?: number } = {},
): PoseDetectionRecord {
  const width = options.width ?? 1000;
  const height = options.height ?? 1500;
  const bodyKeypoints: PoseKeypoint[] = COCO_BODY_AND_FOOT_SPECS.map((spec) => {
    const entry = coords[spec.name];
    const x = entry ? entry[0] : 0;
    const y = entry ? entry[1] : 0;
    const confidence = entry ? (entry[2] ?? 0.9) : 0.02;
    const vis = classifyKeypointVisibility(x, y, width, height, confidence);
    return {
      ...spec,
      x,
      y,
      nx: Number((x / width).toFixed(5)),
      ny: Number((y / height).toFixed(5)),
      confidence,
      ...vis,
      depth: "unknown",
    };
  });
  const emptyHand = (specs: typeof COCO_LEFT_HAND_SPECS): PoseKeypoint[] =>
    specs.map((spec) => ({
      ...spec,
      x: 0,
      y: 0,
      nx: 0,
      ny: 0,
      confidence: 0.02,
      visibility: "unknown",
      occluded: "unknown",
      outOfFrame: false,
      depth: "unknown",
    }));
  const leftHandKeypoints = emptyHand(COCO_LEFT_HAND_SPECS);
  const rightHandKeypoints = emptyHand(COCO_RIGHT_HAND_SPECS);
  const visible = bodyKeypoints.filter((kp) => kp.visibility === "visible");
  const minX = visible.length ? Math.min(...visible.map((k) => k.x)) : 200;
  const maxX = visible.length ? Math.max(...visible.map((k) => k.x)) : 800;
  const minY = visible.length ? Math.min(...visible.map((k) => k.y)) : 120;
  const maxY = visible.length ? Math.max(...visible.map((k) => k.y)) : 1380;

  const primaryPerson: PosePersonSkeleton = {
    bbox: {
      x: minX,
      y: minY,
      width: Math.max(10, maxX - minX),
      height: Math.max(10, maxY - minY),
      nx: minX / width,
      ny: minY / height,
      nw: Math.max(10, maxX - minX) / width,
      nh: Math.max(10, maxY - minY) / height,
      confidence: 0.95,
      source: "yolox",
    },
    bodyKeypoints,
    leftHandKeypoints,
    rightHandKeypoints,
    faceVisibleCount: options.faceVisibleCount ?? 40,
    coverage: summarizePoseCoverage(bodyKeypoints, leftHandKeypoints, rightHandKeypoints),
  };

  return {
    cacheKey: "test-cache",
    imageHash: "test-hash",
    sourceImage: "/api/files/test.jpg",
    detector: POSE_SKELETON_DETECTOR_ID,
    detectorVersion: POSE_SKELETON_DETECTOR_VERSION,
    preprocessVersion: POSE_SKELETON_PREPROCESS_VERSION,
    width,
    height,
    detectedAt: new Date().toISOString(),
    inferenceMs: 10,
    personCount: 1,
    primaryPerson,
    poseMapFormat: POSE_MAP_FORMAT,
    warnings: [],
  };
}

const FRONT_CROSSED_COORDS: Record<string, [number, number]> = {
  nose: [500, 180],
  left_eye: [525, 165],
  right_eye: [475, 165],
  left_ear: [550, 180],
  right_ear: [450, 180],
  left_shoulder: [610, 340],
  right_shoulder: [390, 355],
  left_elbow: [670, 520],
  right_elbow: [330, 520],
  left_wrist: [610, 660],
  right_wrist: [390, 670],
  left_hip: [570, 700],
  right_hip: [430, 700],
  // 解剖学右腿跨向画面右侧、解剖学左腿跨向画面左侧 -> 明显交叉
  left_knee: [470, 1020],
  right_knee: [540, 1010],
  left_ankle: [420, 1340],
  right_ankle: [590, 1330],
  left_heel: [410, 1370],
  left_big_toe: [450, 1380],
  right_heel: [580, 1365],
  right_big_toe: [625, 1375],
};

const FRONT_PARALLEL_COORDS: Record<string, [number, number]> = {
  ...FRONT_CROSSED_COORDS,
  left_knee: [565, 1020],
  right_knee: [435, 1020],
  left_ankle: [560, 1340],
  right_ankle: [440, 1340],
  left_heel: [555, 1370],
  left_big_toe: [585, 1380],
  right_heel: [435, 1370],
  right_big_toe: [465, 1380],
};

const BACK_PARALLEL_COORDS: Record<string, [number, number]> = {
  ...FRONT_PARALLEL_COORDS,
  // 背面：解剖学左肩在画面左侧，右肩在画面右侧；无面部可见点
  nose: [500, 180],
  left_shoulder: [390, 345],
  right_shoulder: [610, 345],
  left_hip: [430, 700],
  right_hip: [570, 700],
  left_knee: [440, 1020],
  right_knee: [560, 1020],
  left_ankle: [440, 1340],
  right_ankle: [560, 1340],
};

test("结构化姿势分析准确识别正面/背面、双腿交叉与 2D 未知深度限制", () => {
  const crossed = analyzePoseGeometry(makeRecord(FRONT_CROSSED_COORDS))!;
  assert.equal(crossed.facingDirection, "front");
  assert.equal(crossed.legCrossing, "crossed");
  assert.equal(crossed.legOcclusion, "unknown_in_2d");
  assert.equal(crossed.framingCrop, "full_body");
  assert.match(formatStructuredPoseConstraints(crossed), /双腿交叉/);

  const parallel = analyzePoseGeometry(makeRecord(FRONT_PARALLEL_COORDS))!;
  assert.equal(parallel.legCrossing, "parallel");

  const back = analyzePoseGeometry(makeRecord(BACK_PARALLEL_COORDS, { faceVisibleCount: 0 }))!;
  assert.equal(back.facingDirection, "back");
});

test("骨骼重定向保留原模特肢体比例并迁移参考图关节方向", () => {
  const sourceModel = makeRecord({
    ...FRONT_PARALLEL_COORDS,
    // 原模特腿部相对更长
    left_knee: [565, 1060],
    right_knee: [435, 1060],
    left_ankle: [560, 1410],
    right_ankle: [440, 1410],
  });
  const reference = makeRecord(FRONT_CROSSED_COORDS);
  const srcProps = extractAnatomicalProportions(sourceModel.primaryPerson!);
  const retargeted = retargetPoseSkeleton(sourceModel.primaryPerson!, reference.primaryPerson!, 1000, 1500);

  assert.equal(retargeted.retargetedJoints, 8);
  assert.equal(srcProps.leftThighRatio > 0.9, true);
  // 重定向后仍保持交叉腿几何
  const retargetedAnalysis = analyzePoseGeometry({ ...reference, primaryPerson: retargeted.skeleton })!;
  assert.equal(retargetedAnalysis.legCrossing, "crossed");
});

test("生成后骨骼验收：正背面错误与交叉腿变并排触发关键否决，且不可见区域不打假分", () => {
  const refCrossed = makeRecord(FRONT_CROSSED_COORDS);
  const outSame = makeRecord(FRONT_CROSSED_COORDS);
  const passCheck = verifyPoseSkeletonMatch({ targetRecord: refCrossed, outputRecord: outSame });
  assert.equal(passCheck.status, "passed");
  assert.ok((passCheck.actionScore ?? 0) >= 95);
  assert.ok((passCheck.compositionScore ?? 0) >= 95);
  assert.equal(passCheck.vetoReasons.length, 0);

  // 交叉腿被生成成并排腿 -> 必须否决并给出修正建议
  const outParallel = makeRecord(FRONT_PARALLEL_COORDS);
  const crossFail = verifyPoseSkeletonMatch({ targetRecord: refCrossed, outputRecord: outParallel });
  assert.equal(crossFail.status, "failed");
  assert.equal(crossFail.vetoReasons.some((r) => r.includes("双腿交叉")), true);
  assert.ok(crossFail.suggestedCorrectionInstruction?.includes("交叉"));

  // 正面参考被生成成背面 -> 必须否决
  const outBack = makeRecord(BACK_PARALLEL_COORDS, { faceVisibleCount: 0 });
  const backFail = verifyPoseSkeletonMatch({ targetRecord: makeRecord(FRONT_PARALLEL_COORDS), outputRecord: outBack });
  assert.equal(backFail.status, "failed");
  assert.equal(backFail.vetoReasons.some((r) => r.includes("正背面")), true);

  // 上半身裁切（腿脚不可见）-> 腿脚区域必须标记 comparable: false, score: null，有效权重重新归一化
  const upperCoords: Record<string, [number, number]> = {
    nose: [500, 220],
    left_eye: [525, 200],
    right_eye: [475, 200],
    left_shoulder: [610, 420],
    right_shoulder: [390, 420],
    left_elbow: [660, 680],
    right_elbow: [340, 680],
    left_wrist: [610, 920],
    right_wrist: [390, 920],
    left_hip: [570, 960],
    right_hip: [430, 960],
  };
  const upperCheck = verifyPoseSkeletonMatch({
    targetRecord: makeRecord(upperCoords),
    outputRecord: makeRecord(upperCoords),
  });
  const legsRegion = upperCheck.regionScores.find((r) => r.region === "legs");
  const feetRegion = upperCheck.regionScores.find((r) => r.region === "feet");
  assert.equal(legsRegion?.comparable, false);
  assert.equal(legsRegion?.score, null);
  assert.equal(feetRegion?.comparable, false);
  assert.equal(feetRegion?.score, null);
  const effectiveWeightSum = upperCheck.regionScores.reduce((sum, r) => sum + r.effectiveWeight, 0);
  assert.ok(Math.abs(effectiveWeightSum - 1) < 0.01, `有效权重和应接近 1，实际 ${effectiveWeightSum}`);
  assert.ok(upperCheck.detectionCoverage < 0.8);
});
