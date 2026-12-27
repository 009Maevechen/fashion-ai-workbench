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
  applyManualSkeletonEdits,
  classifyKeypointVisibility,
  restoreOriginalSkeleton,
  summarizePoseCoverage,
  type PoseDetectionRecord,
  type PoseKeypoint,
} from "../src/lib/pose-skeleton";

function fixtureRecord(): PoseDetectionRecord {
  const width = 1000;
  const height = 1500;
  const body: PoseKeypoint[] = COCO_BODY_AND_FOOT_SPECS.map((spec) => {
    const x = spec.name === "right_wrist" ? 380 : 500;
    const y = spec.name === "right_wrist" ? 700 : 500;
    const vis = classifyKeypointVisibility(x, y, width, height, 0.9);
    return {
      ...spec,
      x,
      y,
      nx: x / width,
      ny: y / height,
      confidence: 0.9,
      ...vis,
      depth: "unknown",
    };
  });
  const makeHand = (specs: typeof COCO_LEFT_HAND_SPECS, baseX: number, baseY: number): PoseKeypoint[] =>
    specs.map((spec, idx) => ({
      ...spec,
      x: baseX + idx,
      y: baseY + idx,
      nx: (baseX + idx) / width,
      ny: (baseY + idx) / height,
      confidence: 0.85,
      visibility: "visible",
      occluded: false,
      outOfFrame: false,
      depth: "unknown",
    }));

  const leftHand = makeHand(COCO_LEFT_HAND_SPECS, 500, 500);
  const rightHand = makeHand(COCO_RIGHT_HAND_SPECS, 380, 700);
  return {
    cacheKey: "stage4-test",
    imageHash: "stage4-hash",
    sourceImage: "/api/files/stage4.jpg",
    detector: POSE_SKELETON_DETECTOR_ID,
    detectorVersion: POSE_SKELETON_DETECTOR_VERSION,
    preprocessVersion: POSE_SKELETON_PREPROCESS_VERSION,
    width,
    height,
    detectedAt: new Date().toISOString(),
    inferenceMs: 12,
    personCount: 1,
    primaryPerson: {
      bbox: { x: 200, y: 100, width: 600, height: 1300, nx: 0.2, ny: 0.067, nw: 0.6, nh: 0.867, confidence: 0.96, source: "yolox" },
      bodyKeypoints: body,
      leftHandKeypoints: leftHand,
      rightHandKeypoints: rightHand,
      faceVisibleCount: 40,
      coverage: summarizePoseCoverage(body, leftHand, rightHand),
    },
    poseMapFormat: POSE_MAP_FORMAT,
    warnings: [],
  };
}

test("手动拖动骨骼关键点同步平移手部、保留原始快照并支持一键恢复初始骨骼", () => {
  const initial = fixtureRecord();
  const edited = applyManualSkeletonEdits(initial, [{ name: "right_wrist", x: 420, y: 550 }]);

  assert.equal(edited.manuallyAdjusted, true);
  assert.ok(edited.originalBodyKeypoints);

  const editedWrist = edited.primaryPerson!.bodyKeypoints.find((kp) => kp.name === "right_wrist")!;
  assert.equal(editedWrist.x, 420);
  assert.equal(editedWrist.y, 550);

  // 右手 21 点应随手腕同步平移 (+40, -150)
  assert.equal(edited.primaryPerson!.rightHandKeypoints[0].x, 420);
  assert.equal(edited.primaryPerson!.rightHandKeypoints[0].y, 550);

  // 恢复初始骨骼
  const restored = restoreOriginalSkeleton(edited);
  assert.equal(restored.manuallyAdjusted, false);
  assert.equal(restored.originalBodyKeypoints, undefined);
  const restoredWrist = restored.primaryPerson!.bodyKeypoints.find((kp) => kp.name === "right_wrist")!;
  assert.equal(restoredWrist.x, 380);
  assert.equal(restoredWrist.y, 700);
});
