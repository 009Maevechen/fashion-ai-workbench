/**
 * 第二阶段：基于真实人体骨骼关键点的结构化姿势分析系统（18 项指标）。
 * 严格区分：
 * - 人体自身左右（anatomical left/right）
 * - 画面左右（screen left/right，按 x 坐标）
 * - 空间前后（2D 关键点无法直接确认的深度/前后遮挡保留 unknown，绝不仅凭脚部纵向高度臆断前后）
 */

import type { PoseDetectionRecord, PoseKeypoint, PosePersonSkeleton } from "./pose-skeleton";

export type FacingDirection = "front" | "back" | "side_left" | "side_right" | "unknown";
export type LegCrossingState = "crossed" | "parallel" | "staggered" | "raised" | "unknown";
export type HandContactHint =
  | "near_head_hair"
  | "near_shoulder_neck"
  | "near_hip_waist"
  | "near_thigh_pocket"
  | "near_torso"
  | "free_space"
  | "unknown";

export type ArmGeometry = {
  elbowFlexionDeg: number | "unknown";
  upperArmAngleDeg: number | "unknown";
  forearmAngleDeg: number | "unknown";
  wristHeightZone: "above_head" | "head_to_shoulder" | "shoulder_to_hip" | "below_hip" | "unknown";
  wristScreenSide: "screen_left" | "screen_right" | "center" | "unknown";
  wristRelTorsoCenterX: number | "unknown";
  wristRelTorsoCenterY: number | "unknown";
};

export type HandGeometry = {
  visibleKeypoints: number;
  palmDirection: "up" | "down" | "screen_left" | "screen_right" | "unknown";
  contactHint: HandContactHint;
};

export type FootGeometry = {
  toeDirection: "screen_left" | "screen_right" | "forward_or_down" | "unknown";
  toeAngleDeg: number | "unknown";
  groundingState: "likely_grounded" | "likely_lifted" | "unknown";
  ankleNy: number | "unknown";
};

export type StructuredPoseAnalysis = {
  /** 1. 头部 Yaw / Pitch / Roll 估算（基于 2D 关键点几何，标注为估算值） */
  head: {
    yawDeg: number | "unknown";
    pitchDeg: number | "unknown";
    rollDeg: number | "unknown";
    estimatedFrom2D: true;
  };
  /** 2. 左右肩膀高度差及肩线角度 */
  shoulders: {
    slopeDeg: number | "unknown";
    heightDiffNorm: number | "unknown";
    higherAnatomicalShoulder: "left" | "right" | "level" | "unknown";
  };
  /** 3. 躯干前倾、侧倾及旋转方向 */
  torso: {
    sideTiltDeg: number | "unknown";
    forwardLeanDeg: number | "unknown";
    rotation: "front" | "back" | "three_quarter_left" | "three_quarter_right" | "profile_left" | "profile_right" | "unknown";
  };
  /** 4. 肩线与髋线的相对角度 */
  shoulderHipRelativeAngleDeg: number | "unknown";
  /** 5-6. 左右手臂独立关节角度与手腕相对位置 */
  leftArm: ArmGeometry;
  rightArm: ArmGeometry;
  /** 7. 手掌方向及手部接触位置 */
  leftHand: HandGeometry;
  rightHand: HandGeometry;
  /** 8. 骨盆倾斜及偏移方向 */
  pelvis: {
    slopeDeg: number | "unknown";
    shiftFromAnklesNorm: number | "unknown";
    shiftScreenDirection: "screen_left" | "screen_right" | "center" | "unknown";
  };
  /** 9. 左右膝盖弯曲角度（180°=伸直，越小弯曲越深） */
  knees: {
    leftFlexionDeg: number | "unknown";
    rightFlexionDeg: number | "unknown";
  };
  /** 10. 双腿交叉状态 */
  legCrossing: LegCrossingState;
  /** 11. 双腿前后遮挡关系（纯 2D 无法单凭纵坐标判定，需结合视觉/深度，保留不确定状态） */
  legOcclusion: "unknown_in_2d";
  /** 12. 支撑腿与放松腿估算 */
  supportLeg: {
    leg: "left" | "right" | "balanced" | "unknown";
    uncertain: boolean;
    reason: string;
  };
  /** 13. 脚尖方向与脚掌接地状态 */
  leftFoot: FootGeometry;
  rightFoot: FootGeometry;
  /** 14. 人体中心与重心投影估算 */
  centerOfMass: {
    bodyCenterNx: number | "unknown";
    bodyCenterNy: number | "unknown";
    projectionOffsetInStance: number | "unknown";
  };
  /** 15. 人物在画面中的位置和占比 */
  subjectFraming: {
    centerNx: number;
    centerNy: number;
    widthRatio: number;
    heightRatio: number;
    areaRatio: number;
  };
  /** 16. 头顶留白及脚底留白 */
  margins: {
    headroomRatio: number | "out_of_frame";
    footroomRatio: number | "out_of_frame";
  };
  /** 17. 参考图实际裁切范围 */
  framingCrop: "full_body" | "three_quarter" | "half_body" | "upper_body" | "lower_body" | "unknown";
  /** 18. 人物正面、侧面、背面方向 */
  facingDirection: FacingDirection;
  /** 2D 几何无法确认的提示列表 */
  uncertainties: string[];
};

const VISIBLE_MIN = 0.3;

function kpMap(skeleton: PosePersonSkeleton) {
  return new Map(skeleton.bodyKeypoints.map((kp) => [kp.name, kp]));
}

function usable(kp: PoseKeypoint | undefined): kp is PoseKeypoint {
  return Boolean(kp && !kp.outOfFrame && kp.confidence >= VISIBLE_MIN);
}

function round1(value: number) {
  return Number(value.toFixed(1));
}

function round3(value: number) {
  return Number(value.toFixed(3));
}

function angleBetween(a: PoseKeypoint, b: PoseKeypoint, c: PoseKeypoint): number {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < 1e-4 || m2 < 1e-4) return 180;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return round1((Math.acos(cos) * 180) / Math.PI);
}

function lineAngleDeg(a: PoseKeypoint, b: PoseKeypoint): number {
  return round1((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI);
}

function segmentsIntersect(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  p4: { x: number; y: number },
): boolean {
  const ccw = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) =>
    (c.y - a.y) * (b.x - a.x) > (b.y - a.y) * (c.x - a.x);
  return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4);
}

function detectFacingDirection(
  map: Map<string, PoseKeypoint>,
  faceVisibleCount: number,
  torsoHeight: number,
): { facing: FacingDirection; rotation: StructuredPoseAnalysis["torso"]["rotation"] } {
  const ls = map.get("left_shoulder");
  const rs = map.get("right_shoulder");
  const lh = map.get("left_hip");
  const rh = map.get("right_hip");
  const nose = map.get("nose");
  const le = map.get("left_eye");
  const re = map.get("right_eye");

  const hasShoulders = usable(ls) && usable(rs);
  const hasHips = usable(lh) && usable(rh);
  if (!hasShoulders && !hasHips) return { facing: "unknown", rotation: "unknown" };

  const shoulderDx = hasShoulders ? ls.x - rs.x : 0;
  const hipDx = hasHips ? lh.x - rh.x : 0;
  const refSpan = Math.max(torsoHeight * 0.22, 18);
  const absShoulderDx = Math.abs(shoulderDx);
  const faceVisible = faceVisibleCount >= 18 || (usable(nose) && (usable(le) || usable(re)));

  // 当人体面向镜头时，解剖学左肩在画面右侧（ls.x > rs.x），背面时解剖学左肩在画面左侧（ls.x < rs.x）
  if (hasShoulders && absShoulderDx < refSpan * 0.48) {
    // 侧面：看鼻子相对双肩中点在画面左还是右
    const shoulderMidX = (ls.x + rs.x) / 2;
    if (usable(nose)) {
      const side = nose.x >= shoulderMidX ? "side_right" : "side_left";
      return { facing: side, rotation: side === "side_right" ? "profile_right" : "profile_left" };
    }
    return { facing: shoulderDx >= 0 ? "side_right" : "side_left", rotation: shoulderDx >= 0 ? "profile_right" : "profile_left" };
  }

  const dominantDx = hasShoulders ? shoulderDx : hipDx;
  if (dominantDx > 0) {
    if (absShoulderDx < refSpan * 0.85 && usable(nose)) {
      const shoulderMidX = hasShoulders ? (ls.x + rs.x) / 2 : (lh!.x + rh!.x) / 2;
      return {
        facing: "front",
        rotation: nose.x >= shoulderMidX ? "three_quarter_right" : "three_quarter_left",
      };
    }
    return { facing: "front", rotation: "front" };
  }
  if (dominantDx < 0) {
    // 若肩宽明显反向且脸部不可见，则为背面
    if (!faceVisible || (hasHips && hipDx < 0)) {
      return { facing: "back", rotation: "back" };
    }
    return { facing: "unknown", rotation: "unknown" };
  }
  return { facing: "unknown", rotation: "unknown" };
}

function analyzeArm(
  side: "left" | "right",
  map: Map<string, PoseKeypoint>,
  torsoCenterX: number | null,
  torsoCenterY: number | null,
  torsoHeight: number,
): ArmGeometry {
  const shoulder = map.get(`${side}_shoulder`);
  const elbow = map.get(`${side}_elbow`);
  const wrist = map.get(`${side}_wrist`);
  const nose = map.get("nose");
  const hip = map.get(`${side}_hip`);

  const elbowFlexionDeg = usable(shoulder) && usable(elbow) && usable(wrist) ? angleBetween(shoulder, elbow, wrist) : "unknown";
  const upperArmAngleDeg = usable(shoulder) && usable(elbow) ? lineAngleDeg(shoulder, elbow) : "unknown";
  const forearmAngleDeg = usable(elbow) && usable(wrist) ? lineAngleDeg(elbow, wrist) : "unknown";

  let wristHeightZone: ArmGeometry["wristHeightZone"] = "unknown";
  if (usable(wrist) && usable(shoulder)) {
    if (usable(nose) && wrist.y < nose.y) wristHeightZone = "above_head";
    else if (wrist.y < shoulder.y) wristHeightZone = "head_to_shoulder";
    else if (usable(hip) && wrist.y <= hip.y + torsoHeight * 0.12) wristHeightZone = "shoulder_to_hip";
    else wristHeightZone = "below_hip";
  }

  let wristScreenSide: ArmGeometry["wristScreenSide"] = "unknown";
  let wristRelTorsoCenterX: number | "unknown" = "unknown";
  let wristRelTorsoCenterY: number | "unknown" = "unknown";
  if (usable(wrist) && torsoCenterX !== null && torsoCenterY !== null && torsoHeight > 1) {
    const relX = (wrist.x - torsoCenterX) / torsoHeight;
    const relY = (wrist.y - torsoCenterY) / torsoHeight;
    wristRelTorsoCenterX = round3(relX);
    wristRelTorsoCenterY = round3(relY);
    wristScreenSide = relX < -0.08 ? "screen_left" : relX > 0.08 ? "screen_right" : "center";
  }

  return {
    elbowFlexionDeg,
    upperArmAngleDeg,
    forearmAngleDeg,
    wristHeightZone,
    wristScreenSide,
    wristRelTorsoCenterX,
    wristRelTorsoCenterY,
  };
}

function analyzeHand(
  handKeypoints: PoseKeypoint[],
  wrist: PoseKeypoint | undefined,
  map: Map<string, PoseKeypoint>,
  torsoHeight: number,
): HandGeometry {
  const visible = handKeypoints.filter((kp) => kp.visibility === "visible");
  const handWrist = handKeypoints[0];
  const middleMcp = handKeypoints[9];
  let palmDirection: HandGeometry["palmDirection"] = "unknown";
  if (usable(handWrist) && usable(middleMcp)) {
    const dx = middleMcp.x - handWrist.x;
    const dy = middleMcp.y - handWrist.y;
    if (Math.hypot(dx, dy) > 4) {
      if (Math.abs(dy) >= Math.abs(dx)) {
        palmDirection = dy < 0 ? "up" : "down";
      } else {
        palmDirection = dx < 0 ? "screen_left" : "screen_right";
      }
    }
  }

  const anchor = usable(handWrist) ? handWrist : usable(wrist) ? wrist : null;
  let contactHint: HandContactHint = "unknown";
  if (anchor && torsoHeight > 1) {
    const dist = (target: PoseKeypoint | undefined) =>
      usable(target) ? Math.hypot(anchor.x - target.x, anchor.y - target.y) / torsoHeight : Infinity;
    const headDist = Math.min(dist(map.get("nose")), dist(map.get("left_ear")), dist(map.get("right_ear")));
    const shoulderDist = Math.min(dist(map.get("left_shoulder")), dist(map.get("right_shoulder")));
    const hipDist = Math.min(dist(map.get("left_hip")), dist(map.get("right_hip")));
    const lh = map.get("left_hip");
    const rh = map.get("right_hip");
    const lk = map.get("left_knee");
    const rk = map.get("right_knee");
    const thighMid = (h: PoseKeypoint | undefined, k: PoseKeypoint | undefined) =>
      usable(h) && usable(k) ? { x: (h.x + k.x) / 2, y: (h.y + k.y) / 2 } : null;
    const thighDists = [thighMid(lh, lk), thighMid(rh, rk)]
      .filter((pt): pt is { x: number; y: number } => Boolean(pt))
      .map((pt) => Math.hypot(anchor.x - pt.x, anchor.y - pt.y) / torsoHeight);
    const minThighDist = thighDists.length ? Math.min(...thighDists) : Infinity;

    if (headDist < 0.34) contactHint = "near_head_hair";
    else if (hipDist < 0.32) contactHint = "near_hip_waist";
    else if (minThighDist < 0.34) contactHint = "near_thigh_pocket";
    else if (shoulderDist < 0.3) contactHint = "near_shoulder_neck";
    else if (usable(lh) && usable(rh) && anchor.x >= Math.min(lh.x, rh.x) - torsoHeight * 0.1 && anchor.x <= Math.max(lh.x, rh.x) + torsoHeight * 0.1) {
      contactHint = "near_torso";
    } else {
      contactHint = "free_space";
    }
  }

  return {
    visibleKeypoints: visible.length,
    palmDirection,
    contactHint,
  };
}

function analyzeFoot(side: "left" | "right", map: Map<string, PoseKeypoint>, torsoHeight: number): FootGeometry {
  const ankle = map.get(`${side}_ankle`);
  const heel = map.get(`${side}_heel`);
  const bigToe = map.get(`${side}_big_toe`);

  if (!usable(ankle)) {
    return { toeDirection: "unknown", toeAngleDeg: "unknown", groundingState: "unknown", ankleNy: "unknown" };
  }

  let toeDirection: FootGeometry["toeDirection"] = "unknown";
  let toeAngleDeg: number | "unknown" = "unknown";
  if (usable(heel) && usable(bigToe)) {
    const dx = bigToe.x - heel.x;
    const dy = bigToe.y - heel.y;
    const span = Math.hypot(dx, dy);
    toeAngleDeg = lineAngleDeg(heel, bigToe);
    if (span < Math.max(8, torsoHeight * 0.08)) {
      toeDirection = "forward_or_down";
    } else if (Math.abs(dx) > Math.abs(dy) * 0.8) {
      toeDirection = dx < 0 ? "screen_left" : "screen_right";
    } else {
      toeDirection = "forward_or_down";
    }
  }

  return {
    toeDirection,
    toeAngleDeg,
    groundingState: "unknown",
    ankleNy: round3(ankle.ny),
  };
}

export function analyzePoseGeometry(record: PoseDetectionRecord): StructuredPoseAnalysis | null {
  const person = record.primaryPerson;
  if (!person) return null;
  const map = kpMap(person);
  const uncertainties: string[] = [
    "2D 骨骼检测不包含真实三维深度，双腿前后遮挡与脚掌接地状态需结合视觉验收共同确认",
  ];

  const ls = map.get("left_shoulder");
  const rs = map.get("right_shoulder");
  const lh = map.get("left_hip");
  const rh = map.get("right_hip");
  const lk = map.get("left_knee");
  const rk = map.get("right_knee");
  const la = map.get("left_ankle");
  const ra = map.get("right_ankle");
  const nose = map.get("nose");
  const le = map.get("left_eye");
  const re = map.get("right_eye");
  const lear = map.get("left_ear");
  const rear = map.get("right_ear");

  const shoulderMid = usable(ls) && usable(rs) ? { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 } : null;
  const hipMid = usable(lh) && usable(rh) ? { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 } : null;
  const torsoHeight =
    shoulderMid && hipMid
      ? Math.max(20, Math.hypot(hipMid.x - shoulderMid.x, hipMid.y - shoulderMid.y))
      : Math.max(40, person.bbox.height * 0.3);
  const torsoCenterX = shoulderMid && hipMid ? (shoulderMid.x + hipMid.x) / 2 : shoulderMid?.x ?? hipMid?.x ?? null;
  const torsoCenterY = shoulderMid && hipMid ? (shoulderMid.y + hipMid.y) / 2 : shoulderMid?.y ?? hipMid?.y ?? null;

  // 1. 头部 Yaw / Pitch / Roll 估算
  let headYaw: number | "unknown" = "unknown";
  let headPitch: number | "unknown" = "unknown";
  let headRoll: number | "unknown" = "unknown";
  if (usable(le) && usable(re)) {
    headRoll = round1((Math.atan2(le.y - re.y, le.x - re.x) * 180) / Math.PI);
    const eyeMidX = (le.x + re.x) / 2;
    const eyeMidY = (le.y + re.y) / 2;
    const eyeSpan = Math.max(6, Math.hypot(le.x - re.x, le.y - re.y));
    if (usable(nose)) {
      headYaw = round1(Math.max(-75, Math.min(75, ((nose.x - eyeMidX) / eyeSpan) * 55)));
      headPitch = round1(Math.max(-45, Math.min(45, ((nose.y - eyeMidY) / eyeSpan - 0.55) * 45)));
    }
  } else if (usable(lear) && usable(rear) && usable(nose)) {
    const earSpan = Math.max(8, Math.hypot(lear.x - rear.x, lear.y - rear.y));
    const earMidX = (lear.x + rear.x) / 2;
    headYaw = round1(Math.max(-85, Math.min(85, ((nose.x - earMidX) / earSpan) * 70)));
  }

  // 2. 肩膀高度差与肩线角度
  let shoulderSlopeDeg: number | "unknown" = "unknown";
  let shoulderHeightDiffNorm: number | "unknown" = "unknown";
  let higherAnatomicalShoulder: StructuredPoseAnalysis["shoulders"]["higherAnatomicalShoulder"] = "unknown";
  if (usable(ls) && usable(rs)) {
    const leftScreen = ls.x <= rs.x ? ls : rs;
    const rightScreen = ls.x <= rs.x ? rs : ls;
    shoulderSlopeDeg = lineAngleDeg(leftScreen, rightScreen);
    const diff = (rs.y - ls.y) / torsoHeight; // >0 表示解剖学左肩更高（y 更小）
    shoulderHeightDiffNorm = round3(diff);
    higherAnatomicalShoulder = Math.abs(diff) < 0.04 ? "level" : diff > 0 ? "left" : "right";
  }

  // 3. 躯干侧倾与朝向
  const { facing: facingDirection, rotation: torsoRotation } = detectFacingDirection(
    map,
    person.faceVisibleCount,
    torsoHeight,
  );
  let torsoSideTiltDeg: number | "unknown" = "unknown";
  if (shoulderMid && hipMid) {
    // 相对垂直向上的侧倾角（向右倾为正，向左倾为负）
    torsoSideTiltDeg = round1((Math.atan2(shoulderMid.x - hipMid.x, hipMid.y - shoulderMid.y) * 180) / Math.PI);
  }

  // 4. 骨盆倾角与肩髋相对角
  let hipSlopeDeg: number | "unknown" = "unknown";
  if (usable(lh) && usable(rh)) {
    const leftScreen = lh.x <= rh.x ? lh : rh;
    const rightScreen = lh.x <= rh.x ? rh : lh;
    hipSlopeDeg = lineAngleDeg(leftScreen, rightScreen);
  }
  const shoulderHipRelativeAngleDeg =
    typeof shoulderSlopeDeg === "number" && typeof hipSlopeDeg === "number"
      ? round1(shoulderSlopeDeg - hipSlopeDeg)
      : "unknown";

  // 5-7. 双臂与双手
  const leftArm = analyzeArm("left", map, torsoCenterX, torsoCenterY, torsoHeight);
  const rightArm = analyzeArm("right", map, torsoCenterX, torsoCenterY, torsoHeight);
  const leftHand = analyzeHand(person.leftHandKeypoints, map.get("left_wrist"), map, torsoHeight);
  const rightHand = analyzeHand(person.rightHandKeypoints, map.get("right_wrist"), map, torsoHeight);

  // 8. 骨盆偏移
  let pelvisShiftFromAnklesNorm: number | "unknown" = "unknown";
  let pelvisShiftScreenDirection: StructuredPoseAnalysis["pelvis"]["shiftScreenDirection"] = "unknown";
  if (hipMid && usable(la) && usable(ra)) {
    const ankleMidX = (la.x + ra.x) / 2;
    const shift = (hipMid.x - ankleMidX) / torsoHeight;
    pelvisShiftFromAnklesNorm = round3(shift);
    pelvisShiftScreenDirection = Math.abs(shift) < 0.06 ? "center" : shift < 0 ? "screen_left" : "screen_right";
  }

  // 9. 左右膝弯曲角
  const leftKneeFlexionDeg = usable(lh) && usable(lk) && usable(la) ? angleBetween(lh, lk, la) : "unknown";
  const rightKneeFlexionDeg = usable(rh) && usable(rk) && usable(ra) ? angleBetween(rh, rk, ra) : "unknown";

  // 10. 双腿交叉状态（几何相交或髋-踝画面 X 顺序交换）
  let legCrossing: LegCrossingState = "unknown";
  if (usable(lh) && usable(rh) && usable(la) && usable(ra)) {
    const hipOrder = lh.x - rh.x;
    const ankleOrder = la.x - ra.x;
    const orderSwapped = Math.abs(hipOrder) > 8 && Math.abs(ankleOrder) > 6 && hipOrder * ankleOrder < 0;
    const directIntersect = segmentsIntersect(lh, la, rh, ra);
    const shinIntersect = usable(lk) && usable(rk) && segmentsIntersect(lk, la, rk, ra);
    const ankleVerticalGap = Math.abs(la.y - ra.y) / torsoHeight;
    const ankleHorizontalGap = Math.abs(la.x - ra.x) / torsoHeight;
    const kneeFlexMin = Math.min(
      typeof leftKneeFlexionDeg === "number" ? leftKneeFlexionDeg : 180,
      typeof rightKneeFlexionDeg === "number" ? rightKneeFlexionDeg : 180,
    );

    if (orderSwapped || directIntersect || shinIntersect) {
      legCrossing = "crossed";
    } else if (ankleVerticalGap > 0.35 && kneeFlexMin < 130) {
      legCrossing = "raised";
    } else if (ankleHorizontalGap > 0.38 || ankleVerticalGap > 0.14) {
      legCrossing = "staggered";
    } else {
      legCrossing = "parallel";
    }
  } else if (usable(lh) && usable(rh) && usable(lk) && usable(rk)) {
    const hipOrder = lh.x - rh.x;
    const kneeOrder = lk.x - rk.x;
    if (Math.abs(hipOrder) > 8 && Math.abs(kneeOrder) > 6 && hipOrder * kneeOrder < 0) {
      legCrossing = "crossed";
    }
  }

  // 12. 支撑腿估算（结合骨盆重心投影与膝盖伸直度，不单凭脚部 y 高度）
  let supportLeg: StructuredPoseAnalysis["supportLeg"] = {
    leg: "unknown",
    uncertain: true,
    reason: "下肢关键点不足，无法判断支撑腿",
  };
  if (hipMid && usable(la) && usable(ra)) {
    const distToLeftAnkle = Math.abs(hipMid.x - la.x);
    const distToRightAnkle = Math.abs(hipMid.x - ra.x);
    const lStraight = typeof leftKneeFlexionDeg === "number" ? leftKneeFlexionDeg : 170;
    const rStraight = typeof rightKneeFlexionDeg === "number" ? rightKneeFlexionDeg : 170;
    const leftScore = (distToRightAnkle - distToLeftAnkle) / torsoHeight + (lStraight - rStraight) / 180;
    if (Math.abs(leftScore) < 0.12) {
      supportLeg = { leg: "balanced", uncertain: true, reason: "骨盆重心接近双踝中点，双腿近似均衡承重" };
    } else if (leftScore > 0) {
      supportLeg = { leg: "left", uncertain: Math.abs(leftScore) < 0.28, reason: "骨盆重心更靠近解剖学左踝且左膝相对更直" };
    } else {
      supportLeg = { leg: "right", uncertain: Math.abs(leftScore) < 0.28, reason: "骨盆重心更靠近解剖学右踝且右膝相对更直" };
    }
  }

  // 13. 脚部方向
  const leftFoot = analyzeFoot("left", map, torsoHeight);
  const rightFoot = analyzeFoot("right", map, torsoHeight);

  // 14. 人体中心与重心投影
  const visibleBody = person.bodyKeypoints.filter((kp) => kp.visibility === "visible");
  const bodyCenterNx = visibleBody.length
    ? round3(visibleBody.reduce((acc, kp) => acc + kp.nx, 0) / visibleBody.length)
    : "unknown";
  const bodyCenterNy = visibleBody.length
    ? round3(visibleBody.reduce((acc, kp) => acc + kp.ny, 0) / visibleBody.length)
    : "unknown";
  let projectionOffsetInStance: number | "unknown" = "unknown";
  if (typeof bodyCenterNx === "number" && usable(la) && usable(ra)) {
    const minX = Math.min(la.nx, ra.nx);
    const maxX = Math.max(la.nx, ra.nx);
    const span = maxX - minX;
    projectionOffsetInStance = span > 0.02 ? round3((bodyCenterNx - minX) / span) : 0.5;
  }

  // 15-17. 画面位置、留白与实际裁切范围
  const headroomRatio =
    usable(nose) || usable(le) || usable(re)
      ? round3(Math.max(0, person.bbox.ny))
      : "out_of_frame";
  const hasFeetInFrame = usable(la) || usable(ra) || usable(map.get("left_heel")) || usable(map.get("right_heel"));
  const footroomRatio = hasFeetInFrame
    ? round3(Math.max(0, 1 - (person.bbox.ny + person.bbox.nh)))
    : "out_of_frame";

  const hasHead = usable(nose) || usable(le) || usable(re) || usable(lear) || usable(rear);
  const hasKnees = usable(lk) || usable(rk);
  const hasHips = usable(lh) || usable(rh);
  let framingCrop: StructuredPoseAnalysis["framingCrop"] = "unknown";
  if (hasHead && hasFeetInFrame) framingCrop = "full_body";
  else if (hasHead && hasKnees) framingCrop = "three_quarter";
  else if (hasHead && hasHips) framingCrop = "half_body";
  else if (hasHead) framingCrop = "upper_body";
  else if (hasHips && (hasKnees || hasFeetInFrame)) framingCrop = "lower_body";

  return {
    head: { yawDeg: headYaw, pitchDeg: headPitch, rollDeg: headRoll, estimatedFrom2D: true },
    shoulders: { slopeDeg: shoulderSlopeDeg, heightDiffNorm: shoulderHeightDiffNorm, higherAnatomicalShoulder },
    torso: { sideTiltDeg: torsoSideTiltDeg, forwardLeanDeg: "unknown", rotation: torsoRotation },
    shoulderHipRelativeAngleDeg,
    leftArm,
    rightArm,
    leftHand,
    rightHand,
    pelvis: {
      slopeDeg: hipSlopeDeg,
      shiftFromAnklesNorm: pelvisShiftFromAnklesNorm,
      shiftScreenDirection: pelvisShiftScreenDirection,
    },
    knees: { leftFlexionDeg: leftKneeFlexionDeg, rightFlexionDeg: rightKneeFlexionDeg },
    legCrossing,
    legOcclusion: "unknown_in_2d",
    supportLeg,
    leftFoot,
    rightFoot,
    centerOfMass: { bodyCenterNx, bodyCenterNy, projectionOffsetInStance },
    subjectFraming: {
      centerNx: round3(person.bbox.nx + person.bbox.nw / 2),
      centerNy: round3(person.bbox.ny + person.bbox.nh / 2),
      widthRatio: round3(person.bbox.nw),
      heightRatio: round3(person.bbox.nh),
      areaRatio: round3(person.bbox.nw * person.bbox.nh),
    },
    margins: { headroomRatio, footroomRatio },
    framingCrop,
    facingDirection,
    uncertainties,
  };
}

const FACING_CN: Record<FacingDirection, string> = {
  front: "正面朝向镜头",
  back: "背面朝向镜头",
  side_left: "朝画面左侧侧身",
  side_right: "朝画面右侧侧身",
  unknown: "朝向不确定（以参考图为准）",
};

const CROSSING_CN: Record<LegCrossingState, string> = {
  crossed: "双腿交叉（禁止拉直成并排站立）",
  staggered: "双脚前后或左右错开迈步",
  parallel: "双腿自然并排站立",
  raised: "单腿屈膝抬起",
  unknown: "下肢状态以参考图为准",
};

const CONTACT_CN: Record<HandContactHint, string> = {
  near_head_hair: "手部靠近头部/头发",
  near_shoulder_neck: "手部靠近肩颈",
  near_hip_waist: "手部靠近叉腰/骨盆侧",
  near_thigh_pocket: "手部靠近大腿/口袋区",
  near_torso: "手部靠近躯干前侧",
  free_space: "手部自然垂放或悬空",
  unknown: "手部接触位置未知",
};

/** 生成可直接注入生图提示词的简明结构化骨骼约束文本（只描述真实检出的几何数据） */
export function formatStructuredPoseConstraints(analysis: StructuredPoseAnalysis): string {
  const parts: string[] = [];
  parts.push(`朝向=${FACING_CN[analysis.facingDirection]}`);
  if (analysis.legCrossing !== "unknown") {
    parts.push(`双腿=${CROSSING_CN[analysis.legCrossing]}`);
  }
  if (typeof analysis.shoulders.slopeDeg === "number") {
    const higher =
      analysis.shoulders.higherAnatomicalShoulder === "left"
        ? "左肩略高"
        : analysis.shoulders.higherAnatomicalShoulder === "right"
          ? "右肩略高"
          : "双肩基本平齐";
    parts.push(`肩线倾角${analysis.shoulders.slopeDeg}°(${higher})`);
  }
  if (typeof analysis.torso.sideTiltDeg === "number" && Math.abs(analysis.torso.sideTiltDeg) >= 4) {
    parts.push(`躯干侧倾${analysis.torso.sideTiltDeg}°`);
  }
  if (typeof analysis.leftArm.elbowFlexionDeg === "number") {
    parts.push(`左肘屈角${analysis.leftArm.elbowFlexionDeg}°(${CONTACT_CN[analysis.leftHand.contactHint]})`);
  }
  if (typeof analysis.rightArm.elbowFlexionDeg === "number") {
    parts.push(`右肘屈角${analysis.rightArm.elbowFlexionDeg}°(${CONTACT_CN[analysis.rightHand.contactHint]})`);
  }
  if (typeof analysis.knees.leftFlexionDeg === "number" || typeof analysis.knees.rightFlexionDeg === "number") {
    parts.push(
      `膝盖角度(左${analysis.knees.leftFlexionDeg === "unknown" ? "未知" : `${analysis.knees.leftFlexionDeg}°`}/右${analysis.knees.rightFlexionDeg === "unknown" ? "未知" : `${analysis.knees.rightFlexionDeg}°`})`,
    );
  }
  if (analysis.supportLeg.leg !== "unknown") {
    const legCn = analysis.supportLeg.leg === "left" ? "左腿主承重" : analysis.supportLeg.leg === "right" ? "右腿主承重" : "双腿均衡承重";
    parts.push(`重心=${legCn}`);
  }
  parts.push(
    `构图占比=${Math.round(analysis.subjectFraming.heightRatio * 100)}%画高(头顶留白${
      analysis.margins.headroomRatio === "out_of_frame" ? "画外" : `${Math.round(analysis.margins.headroomRatio * 100)}%`
    }，脚底留白${
      analysis.margins.footroomRatio === "out_of_frame" ? "画外" : `${Math.round(analysis.margins.footroomRatio * 100)}%`
    })`,
  );
  return `【实测骨骼几何约束】${parts.join("；")}。`;
}
