/**
 * 第二阶段：人体骨骼姿势重定向引擎（Retargeting）。
 * 从原模特骨骼提取真实身材比例（肩宽、躯干长、臂长、腿长、髋宽），
 * 从姿势参考图迁移关节方向、相对角度、重心锚点与拍摄构图比例，
 * 避免直接照搬参考模特身材导致拉伸、缩短或关节反折。
 */

import {
  classifyKeypointVisibility,
  summarizePoseCoverage,
  type PoseKeypoint,
  type PosePersonSkeleton,
} from "./pose-skeleton";

export type AnatomicalProportions = {
  torsoLength: number;
  shoulderWidthRatio: number;
  hipWidthRatio: number;
  leftUpperArmRatio: number;
  rightUpperArmRatio: number;
  leftForearmRatio: number;
  rightForearmRatio: number;
  leftThighRatio: number;
  rightThighRatio: number;
  leftShinRatio: number;
  rightShinRatio: number;
  neckToNoseRatio: number;
};

export type RetargetedPoseResult = {
  skeleton: PosePersonSkeleton;
  sourceProportions: AnatomicalProportions;
  referenceTorsoScale: number;
  retargetedJoints: number;
  clampedJoints: string[];
};

const MIN_CONF = 0.25;

function byName(keypoints: PoseKeypoint[]) {
  return new Map(keypoints.map((kp) => [kp.name, kp]));
}

function isUsable(kp: PoseKeypoint | undefined): kp is PoseKeypoint {
  return Boolean(kp && !kp.outOfFrame && kp.confidence >= MIN_CONF);
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function unitVec(from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return { x: 0, y: 1, len: 0 };
  return { x: dx / len, y: dy / len, len };
}

/** 从原模特骨骼提取归一化身体比例（相对躯干长度，防畸形范围钳位） */
export function extractAnatomicalProportions(skeleton: PosePersonSkeleton): AnatomicalProportions {
  const map = byName(skeleton.bodyKeypoints);
  const ls = map.get("left_shoulder");
  const rs = map.get("right_shoulder");
  const lh = map.get("left_hip");
  const rh = map.get("right_hip");
  const nose = map.get("nose");

  const shoulderMid = isUsable(ls) && isUsable(rs) ? { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 } : null;
  const hipMid = isUsable(lh) && isUsable(rh) ? { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 } : null;
  const torsoLength =
    shoulderMid && hipMid ? Math.max(24, dist(shoulderMid, hipMid)) : Math.max(40, skeleton.bbox.height * 0.3);

  const ratio = (aName: string, bName: string, fallback: number, minR: number, maxR: number) => {
    const a = map.get(aName);
    const b = map.get(bName);
    if (!isUsable(a) || !isUsable(b)) return fallback;
    return Number(clamp(dist(a, b) / torsoLength, minR, maxR).toFixed(4));
  };

  const leftUpper = ratio("left_shoulder", "left_elbow", 0.56, 0.32, 0.82);
  const rightUpper = ratio("right_shoulder", "right_elbow", leftUpper, 0.32, 0.82);
  const leftFore = ratio("left_elbow", "left_wrist", 0.48, 0.28, 0.75);
  const rightFore = ratio("right_elbow", "right_wrist", leftFore, 0.28, 0.75);
  const leftThigh = ratio("left_hip", "left_knee", 0.84, 0.52, 1.2);
  const rightThigh = ratio("right_hip", "right_knee", leftThigh, 0.52, 1.2);
  const leftShin = ratio("left_knee", "left_ankle", 0.8, 0.48, 1.15);
  const rightShin = ratio("right_knee", "right_ankle", leftShin, 0.48, 1.15);

  const neckToNoseRatio =
    shoulderMid && isUsable(nose)
      ? Number(clamp(dist(shoulderMid, nose) / torsoLength, 0.2, 0.62).toFixed(4))
      : 0.36;

  return {
    torsoLength: Number(torsoLength.toFixed(2)),
    shoulderWidthRatio: ratio("left_shoulder", "right_shoulder", 0.72, 0.28, 1.15),
    hipWidthRatio: ratio("left_hip", "right_hip", 0.54, 0.22, 0.95),
    leftUpperArmRatio: leftUpper,
    rightUpperArmRatio: rightUpper,
    leftForearmRatio: leftFore,
    rightForearmRatio: rightFore,
    leftThighRatio: leftThigh,
    rightThighRatio: rightThigh,
    leftShinRatio: leftShin,
    rightShinRatio: rightShin,
    neckToNoseRatio,
  };
}

/**
 * 将参考图的动作骨骼重定向到原模特比例：
 * - 锚点与尺度沿用参考图构图（保持画面构图与重心位置）
 * - 每段肢体方向来自参考图，长度按原模特比例与参考透视缩放的平滑融合计算（防止肢体异常拉长/缩短）
 */
export function retargetPoseSkeleton(
  sourceModelSkeleton: PosePersonSkeleton,
  referenceSkeleton: PosePersonSkeleton,
  targetWidth: number,
  targetHeight: number,
): RetargetedPoseResult {
  const proportions = extractAnatomicalProportions(sourceModelSkeleton);
  const refMap = byName(referenceSkeleton.bodyKeypoints);
  const refLs = refMap.get("left_shoulder");
  const refRs = refMap.get("right_shoulder");
  const refLh = refMap.get("left_hip");
  const refRh = refMap.get("right_hip");

  const refShoulderMid = isUsable(refLs) && isUsable(refRs) ? { x: (refLs.x + refRs.x) / 2, y: (refLs.y + refRs.y) / 2 } : null;
  const refHipMid = isUsable(refLh) && isUsable(refRh) ? { x: (refLh.x + refRh.x) / 2, y: (refLh.y + refRh.y) / 2 } : null;
  const refTorso =
    refShoulderMid && refHipMid
      ? Math.max(24, dist(refShoulderMid, refHipMid))
      : Math.max(40, referenceSkeleton.bbox.height * 0.3);

  const positions = new Map<string, { x: number; y: number }>();
  for (const kp of referenceSkeleton.bodyKeypoints) {
    positions.set(kp.name, { x: kp.x, y: kp.y });
  }

  const clampedJoints: string[] = [];
  let retargetedJoints = 0;

  // 在 2D 中，透视缩短（foreshortening）会让朝向镜头的肢体显得较短，因此只限制“不超过原模特最大投影长度”，
  // 同时对未明显透视缩短的肢体向原模特比例平滑收敛，防止拉长或畸形。
  const retargetBone = (parentName: string, childName: string, targetRatio: number) => {
    const refParent = refMap.get(parentName);
    const refChild = refMap.get(childName);
    const newParent = positions.get(parentName);
    if (!isUsable(refParent) || !isUsable(refChild) || !newParent) return;

    const vec = unitVec(refParent, refChild);
    if (vec.len < 2) return;
    const expectedLen = refTorso * targetRatio;
    const minLen = expectedLen * 0.38; // 允许真实透视缩短，但禁止坍缩
    const maxLen = expectedLen * 1.18; // 禁止超出原模特物理长度造成拉长畸形

    let adjustedLen = vec.len * 0.45 + expectedLen * 0.55;
    if (vec.len < expectedLen * 0.72) {
      // 明显透视缩短时保留参考投影，只做下限保护
      adjustedLen = Math.max(minLen, vec.len);
    }
    if (adjustedLen > maxLen) {
      adjustedLen = maxLen;
      clampedJoints.push(childName);
    } else if (adjustedLen < minLen) {
      adjustedLen = minLen;
      clampedJoints.push(childName);
    }
    positions.set(childName, {
      x: newParent.x + vec.x * adjustedLen,
      y: newParent.y + vec.y * adjustedLen,
    });
    retargetedJoints++;
  };

  // 层级前向运动学（FK）：髋部锚点 -> 双腿 -> 足部；肩部 -> 双臂 -> 手部平移
  retargetBone("left_hip", "left_knee", proportions.leftThighRatio);
  retargetBone("right_hip", "right_knee", proportions.rightThighRatio);
  retargetBone("left_knee", "left_ankle", proportions.leftShinRatio);
  retargetBone("right_knee", "right_ankle", proportions.rightShinRatio);

  retargetBone("left_shoulder", "left_elbow", proportions.leftUpperArmRatio);
  retargetBone("right_shoulder", "right_elbow", proportions.rightUpperArmRatio);
  retargetBone("left_elbow", "left_wrist", proportions.leftForearmRatio);
  retargetBone("right_elbow", "right_wrist", proportions.rightForearmRatio);

  // 足部跟随重定向后的脚踝平移，保持脚尖与脚跟的相对几何
  for (const side of ["left", "right"] as const) {
    const refAnkle = refMap.get(`${side}_ankle`);
    const newAnkle = positions.get(`${side}_ankle`);
    if (isUsable(refAnkle) && newAnkle) {
      const dx = newAnkle.x - refAnkle.x;
      const dy = newAnkle.y - refAnkle.y;
      for (const footPart of ["big_toe", "small_toe", "heel"] as const) {
        const name = `${side}_${footPart}`;
        const kp = refMap.get(name);
        if (kp) positions.set(name, { x: kp.x + dx, y: kp.y + dy });
      }
    }
  }

  const rebuildPoint = (kp: PoseKeypoint, pos: { x: number; y: number }): PoseKeypoint => {
    const x = Number(pos.x.toFixed(2));
    const y = Number(pos.y.toFixed(2));
    const vis = classifyKeypointVisibility(x, y, targetWidth, targetHeight, kp.confidence);
    return {
      ...kp,
      x,
      y,
      nx: Number((x / targetWidth).toFixed(5)),
      ny: Number((y / targetHeight).toFixed(5)),
      ...vis,
    };
  };

  const bodyKeypoints = referenceSkeleton.bodyKeypoints.map((kp) =>
    rebuildPoint(kp, positions.get(kp.name) || { x: kp.x, y: kp.y }),
  );

  // 左右手 21 点跟随各自重定向后的手腕平移
  const translateHand = (hand: PoseKeypoint[], side: "left" | "right") => {
    const refWrist = refMap.get(`${side}_wrist`);
    const newWrist = positions.get(`${side}_wrist`);
    if (!isUsable(refWrist) || !newWrist) return hand;
    const dx = newWrist.x - refWrist.x;
    const dy = newWrist.y - refWrist.y;
    return hand.map((kp) => rebuildPoint(kp, { x: kp.x + dx, y: kp.y + dy }));
  };

  const leftHandKeypoints = translateHand(referenceSkeleton.leftHandKeypoints, "left");
  const rightHandKeypoints = translateHand(referenceSkeleton.rightHandKeypoints, "right");

  const skeleton: PosePersonSkeleton = {
    bbox: { ...referenceSkeleton.bbox },
    bodyKeypoints,
    leftHandKeypoints,
    rightHandKeypoints,
    faceVisibleCount: referenceSkeleton.faceVisibleCount,
    coverage: summarizePoseCoverage(bodyKeypoints, leftHandKeypoints, rightHandKeypoints),
  };

  return {
    skeleton,
    sourceProportions: proportions,
    referenceTorsoScale: Number(refTorso.toFixed(2)),
    retargetedJoints,
    clampedJoints,
  };
}
