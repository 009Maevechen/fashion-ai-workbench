/**
 * 第二阶段：生成后真实骨骼精准验收与偏差修正建议（第八、九节）。
 * - 动作匹配与画面构图匹配独立计算，不通过过度对齐抹平朝向、左右翻转或构图偏差。
 * - 不可见或置信度不足的区域不打假分，按可比较区域重新归一化有效权重，并如实汇报检测覆盖率。
 * - 具备关键错误否决机制（正背面错误、左右颠倒、双腿交叉错误、关键手部错误、异常裁切、缺失肢体）。
 */

import { analyzePoseGeometry } from "./pose-geometry-analysis";
import type { PoseDetectionRecord, PoseKeypoint, PosePersonSkeleton } from "./pose-skeleton";

export type PoseRegionKey =
  | "head"
  | "shoulders"
  | "torso"
  | "arms"
  | "hands"
  | "pelvis"
  | "legs"
  | "feet"
  | "spatial"
  | "framing";

export const POSE_REGION_WEIGHTS: Readonly<Record<PoseRegionKey, number>> = {
  head: 0.08,
  shoulders: 0.08,
  torso: 0.12,
  arms: 0.15,
  hands: 0.10,
  pelvis: 0.10,
  legs: 0.17,
  feet: 0.08,
  spatial: 0.05,
  framing: 0.07,
};

export const POSE_REGION_LABELS: Readonly<Record<PoseRegionKey, string>> = {
  head: "头部与视线",
  shoulders: "肩部",
  torso: "躯干与腰部",
  arms: "手臂",
  hands: "手部",
  pelvis: "骨盆与重心",
  legs: "腿部",
  feet: "脚部",
  spatial: "空间与遮挡",
  framing: "拍摄构图",
};

export type PoseRegionScore = {
  region: PoseRegionKey;
  label: string;
  baseWeight: number;
  effectiveWeight: number;
  comparable: boolean;
  score: number | null;
  detail: string;
};

export type PoseDeviation = {
  region: PoseRegionKey;
  severity: "critical" | "major" | "minor";
  message: string;
  correctionHint: string;
};

export type PoseSkeletonVerification = {
  status: "passed" | "failed" | "needs_review";
  overallScore: number | null;
  actionScore: number | null;
  compositionScore: number | null;
  /** 可比较区域权重覆盖率（0..1），避免不可见区域虚报高分 */
  detectionCoverage: number;
  retargetedComparison: boolean;
  regionScores: PoseRegionScore[];
  vetoReasons: string[];
  deviations: PoseDeviation[];
  protectedRegions: string[];
  /** 仅用于展示或用户手动确认后发起修正，绝不自动重复调用收费接口 */
  suggestedCorrectionInstruction?: string;
  referencePoseMapImage?: string;
  outputPoseMapImage?: string;
  outputOverlayImage?: string;
  checkedAt: string;
};

const MIN_CONF = 0.3;

function kpMap(skeleton: PosePersonSkeleton) {
  return new Map(skeleton.bodyKeypoints.map((kp) => [kp.name, kp]));
}

function usable(kp: PoseKeypoint | undefined): kp is PoseKeypoint {
  return Boolean(kp && !kp.outOfFrame && kp.confidence >= MIN_CONF);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function torsoAnchorAndScale(skeleton: PosePersonSkeleton) {
  const map = kpMap(skeleton);
  const ls = map.get("left_shoulder");
  const rs = map.get("right_shoulder");
  const lh = map.get("left_hip");
  const rh = map.get("right_hip");
  const sMid = usable(ls) && usable(rs) ? { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 } : null;
  const hMid = usable(lh) && usable(rh) ? { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 } : null;
  if (sMid && hMid) {
    return {
      cx: (sMid.x + hMid.x) / 2,
      cy: (sMid.y + hMid.y) / 2,
      scale: Math.max(24, Math.hypot(hMid.x - sMid.x, hMid.y - sMid.y)),
    };
  }
  return {
    cx: skeleton.bbox.x + skeleton.bbox.width / 2,
    cy: skeleton.bbox.y + skeleton.bbox.height / 2,
    scale: Math.max(40, skeleton.bbox.height * 0.3),
  };
}

/** 比较一组关键点相对各自躯干中心的归一化位置误差（不做镜像/旋转对齐，保留真实方向与左右差异） */
function normalizedKeypointError(
  target: PosePersonSkeleton,
  output: PosePersonSkeleton,
  names: string[],
): { meanErr: number; count: number; perJoint: Map<string, { dx: number; dy: number; dist: number }> } {
  const tMap = kpMap(target);
  const oMap = kpMap(output);
  const tRef = torsoAnchorAndScale(target);
  const oRef = torsoAnchorAndScale(output);
  const perJoint = new Map<string, { dx: number; dy: number; dist: number }>();
  let sum = 0;
  let count = 0;
  for (const name of names) {
    const tk = tMap.get(name);
    const ok = oMap.get(name);
    if (!usable(tk) || !usable(ok)) continue;
    const tx = (tk.x - tRef.cx) / tRef.scale;
    const ty = (tk.y - tRef.cy) / tRef.scale;
    const ox = (ok.x - oRef.cx) / oRef.scale;
    const oy = (ok.y - oRef.cy) / oRef.scale;
    const dx = ox - tx;
    const dy = oy - ty;
    const d = Math.hypot(dx, dy);
    perJoint.set(name, { dx, dy, dist: d });
    sum += d;
    count++;
  }
  return { meanErr: count ? sum / count : 0, count, perJoint };
}

function errorToScore(err: number, tolerance: number, maxErr: number) {
  if (err <= tolerance) return 100;
  return Math.round(clamp(100 * (1 - (err - tolerance) / Math.max(1e-4, maxErr - tolerance)), 0, 100));
}

function angleDiffScore(a: number | "unknown", b: number | "unknown", tolDeg = 8, maxDeg = 55): number | null {
  if (typeof a !== "number" || typeof b !== "number") return null;
  const diff = Math.abs(a - b);
  return errorToScore(diff, tolDeg, maxDeg);
}

export function verifyPoseSkeletonMatch(params: {
  targetRecord: PoseDetectionRecord;
  outputRecord: PoseDetectionRecord;
  targetSkeletonOverride?: PosePersonSkeleton | null;
  retargetedComparison?: boolean;
  referenceAnalysis?: {
    cameraAngle?: "high_angle" | "eye_level" | "low_angle" | "unknown";
    perspectiveForeshortening?: "strong" | "moderate" | "minimal" | "unknown";
    outOfFrameParts?: string[];
  };
}): PoseSkeletonVerification {
  const checkedAt = new Date().toISOString();
  const targetPerson = params.targetSkeletonOverride || params.targetRecord.primaryPerson;
  const outputPerson = params.outputRecord.primaryPerson;

  if (!targetPerson || !outputPerson) {
    const missing = !targetPerson ? "参考图未检出有效人体骨骼" : "生成结果未检出有效人体骨骼";
    return {
      status: !outputPerson ? "failed" : "needs_review",
      overallScore: null,
      actionScore: null,
      compositionScore: null,
      detectionCoverage: 0,
      retargetedComparison: Boolean(params.retargetedComparison),
      regionScores: [],
      vetoReasons: !outputPerson ? [missing] : [],
      deviations: [
        {
          region: "torso",
          severity: !outputPerson ? "critical" : "major",
          message: missing,
          correctionHint: "请检查参考图或生成结果的人物完整性后重新生成",
        },
      ],
      protectedRegions: [],
      referencePoseMapImage: params.targetRecord.poseMapImage,
      outputPoseMapImage: params.outputRecord.poseMapImage,
      outputOverlayImage: params.outputRecord.overlayImage,
      checkedAt,
    };
  }

  const targetAnalysisRecord: PoseDetectionRecord = { ...params.targetRecord, primaryPerson: targetPerson };
  const targetA = analyzePoseGeometry(targetAnalysisRecord)!;
  const outputA = analyzePoseGeometry(params.outputRecord)!;

  const vetoReasons: string[] = [];
  const deviations: PoseDeviation[] = [];
  const rawRegions: Array<{ region: PoseRegionKey; comparable: boolean; score: number | null; detail: string }> = [];

  // 1. 头部与视线（8%）
  {
    const err = normalizedKeypointError(targetPerson, outputPerson, ["nose", "left_eye", "right_eye", "left_ear", "right_ear"]);
    const yawScore = angleDiffScore(targetA.head.yawDeg, outputA.head.yawDeg, 10, 60);
    const rollScore = angleDiffScore(targetA.head.rollDeg, outputA.head.rollDeg, 8, 40);
    const parts = [err.count ? errorToScore(err.meanErr, 0.08, 0.55) : null, yawScore, rollScore].filter(
      (v): v is number => v !== null,
    );
    const score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
    rawRegions.push({
      region: "head",
      comparable: score !== null,
      score,
      detail: score !== null ? `头部位置/朝向匹配 ${score} 分` : "头部关键点不可见或置信度不足",
    });
    if (
      typeof targetA.head.yawDeg === "number" &&
      typeof outputA.head.yawDeg === "number" &&
      Math.abs(targetA.head.yawDeg) >= 20 &&
      targetA.head.yawDeg * outputA.head.yawDeg < 0 &&
      Math.abs(targetA.head.yawDeg - outputA.head.yawDeg) >= 35
    ) {
      deviations.push({
        region: "head",
        severity: "major",
        message: "头部转向方向与参考图相反",
        correctionHint: `将头部转向调整回参考图方向（参考偏航估算 ${targetA.head.yawDeg}°）`,
      });
    }
  }

  // 2. 肩部（8%）
  {
    const err = normalizedKeypointError(targetPerson, outputPerson, ["left_shoulder", "right_shoulder"]);
    const slopeScore = angleDiffScore(targetA.shoulders.slopeDeg, outputA.shoulders.slopeDeg, 5, 32);
    const parts = [err.count ? errorToScore(err.meanErr, 0.06, 0.45) : null, slopeScore].filter((v): v is number => v !== null);
    const score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
    rawRegions.push({
      region: "shoulders",
      comparable: score !== null,
      score,
      detail: score !== null ? `肩线倾角与高度匹配 ${score} 分` : "双肩关键点不足",
    });
    if (
      targetA.shoulders.higherAnatomicalShoulder !== "unknown" &&
      targetA.shoulders.higherAnatomicalShoulder !== "level" &&
      outputA.shoulders.higherAnatomicalShoulder !== "unknown" &&
      outputA.shoulders.higherAnatomicalShoulder !== "level" &&
      targetA.shoulders.higherAnatomicalShoulder !== outputA.shoulders.higherAnatomicalShoulder
    ) {
      deviations.push({
        region: "shoulders",
        severity: "major",
        message: "肩膀高低倾斜方向与参考图相反",
        correctionHint: `恢复参考图肩线高低关系（应为${targetA.shoulders.higherAnatomicalShoulder === "left" ? "左肩更高" : "右肩更高"}）`,
      });
    }
  }

  // 3. 躯干与腰部（12%）
  {
    const tiltScore = angleDiffScore(targetA.torso.sideTiltDeg, outputA.torso.sideTiltDeg, 5, 32);
    const twistScore = angleDiffScore(targetA.shoulderHipRelativeAngleDeg, outputA.shoulderHipRelativeAngleDeg, 7, 38);
    const facingPenalty =
      targetA.facingDirection !== "unknown" &&
      outputA.facingDirection !== "unknown" &&
      targetA.facingDirection !== outputA.facingDirection
        ? 45
        : 0;
    const parts = [tiltScore, twistScore].filter((v): v is number => v !== null);
    const base = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
    const score = base !== null ? Math.max(0, base - facingPenalty) : null;
    rawRegions.push({
      region: "torso",
      comparable: score !== null,
      score,
      detail: score !== null ? `躯干倾角与朝向匹配 ${score} 分` : "躯干关键点不足",
    });

    // 关键否决：正背面错误
    if (
      (targetA.facingDirection === "front" && outputA.facingDirection === "back") ||
      (targetA.facingDirection === "back" && outputA.facingDirection === "front")
    ) {
      const msg = `正背面朝向错误：参考图为${targetA.facingDirection === "front" ? "正面" : "背面"}，生成结果为${outputA.facingDirection === "front" ? "正面" : "背面"}`;
      vetoReasons.push(msg);
      deviations.push({
        region: "torso",
        severity: "critical",
        message: msg,
        correctionHint: `严格按参考图恢复${targetA.facingDirection === "front" ? "正面朝向镜头" : "背面朝向镜头"}`,
      });
    }
  }

  // 4. 手臂（15%）
  {
    const err = normalizedKeypointError(targetPerson, outputPerson, ["left_elbow", "right_elbow", "left_wrist", "right_wrist"]);
    const lAng = angleDiffScore(targetA.leftArm.elbowFlexionDeg, outputA.leftArm.elbowFlexionDeg, 12, 65);
    const rAng = angleDiffScore(targetA.rightArm.elbowFlexionDeg, outputA.rightArm.elbowFlexionDeg, 12, 65);
    const parts = [err.count ? errorToScore(err.meanErr, 0.1, 0.72) : null, lAng, rAng].filter((v): v is number => v !== null);
    const score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
    rawRegions.push({
      region: "arms",
      comparable: score !== null,
      score,
      detail: score !== null ? `双臂位置与肘部屈角匹配 ${score} 分` : "手臂关键点不足",
    });

    for (const side of ["left", "right"] as const) {
      const sideCn = side === "left" ? "左" : "右";
      const wristErr = err.perJoint.get(`${side}_wrist`);
      if (wristErr && wristErr.dist > 0.34) {
        const dirHint =
          Math.abs(wristErr.dy) >= Math.abs(wristErr.dx)
            ? wristErr.dy > 0
              ? `${sideCn}手腕位置偏低`
              : `${sideCn}手腕位置偏高`
            : wristErr.dx > 0
              ? `${sideCn}手腕偏向画面右侧`
              : `${sideCn}手腕偏向画面左侧`;
        deviations.push({
          region: "arms",
          severity: wristErr.dist > 0.55 ? "major" : "minor",
          message: dirHint,
          correctionHint: `调整${sideCn}臂与${sideCn}手腕高度及落点，与参考图保持一致`,
        });
      }
      const tElbow = side === "left" ? targetA.leftArm.elbowFlexionDeg : targetA.rightArm.elbowFlexionDeg;
      const oElbow = side === "left" ? outputA.leftArm.elbowFlexionDeg : outputA.rightArm.elbowFlexionDeg;
      if (typeof tElbow === "number" && typeof oElbow === "number" && Math.abs(tElbow - oElbow) >= 35) {
        const bendMsg = oElbow > tElbow ? `${sideCn}肘弯曲不足` : `${sideCn}肘弯曲过度`;
        deviations.push({
          region: "arms",
          severity: "minor",
          message: `${bendMsg}（参考约 ${tElbow}°，结果约 ${oElbow}°）`,
          correctionHint: `调整${sideCn}肘弯曲角度至接近 ${tElbow}°`,
        });
      }

      // 关键否决：参考图手臂明显向上抬起（含向镜头抬起/出画），但结果垂放到腰部或髋部以下
      const tArm = side === "left" ? targetA.leftArm : targetA.rightArm;
      const oArm = side === "left" ? outputA.leftArm : outputA.rightArm;
      const tWristKp = kpMap(targetPerson).get(`${side}_wrist`);
      const oWristKp = kpMap(outputPerson).get(`${side}_wrist`);
      const targetArmRaised =
        tArm.wristHeightZone === "above_head" ||
        tArm.wristHeightZone === "head_to_shoulder" ||
        (typeof tArm.upperArmAngleDeg === "number" && tArm.upperArmAngleDeg < -18) ||
        Boolean(tWristKp?.outOfFrame && typeof tArm.upperArmAngleDeg === "number" && tArm.upperArmAngleDeg < 0);
      const outputArmDropped =
        oArm.wristHeightZone === "shoulder_to_hip" ||
        oArm.wristHeightZone === "below_hip" ||
        (typeof oArm.upperArmAngleDeg === "number" && oArm.upperArmAngleDeg > 35 && !oWristKp?.outOfFrame);
      if (targetArmRaised && outputArmDropped) {
        const msg = `${sideCn}臂抬举方向错误：参考图${sideCn}臂明显向上抬起/伸向镜头，但生成结果改为垂放或放低`;
        vetoReasons.push(msg);
        deviations.push({
          region: "arms",
          severity: "critical",
          message: msg,
          correctionHint: `严格恢复参考图${sideCn}臂向上抬起方向与高度，不得改成自然垂放或扶腰`,
        });
      }
    }
  }

  // 5. 手部（10%）
  {
    const handChecks: number[] = [];
    for (const side of ["left", "right"] as const) {
      const sideCn = side === "left" ? "左" : "右";
      const tHand = side === "left" ? targetA.leftHand : targetA.rightHand;
      const oHand = side === "left" ? outputA.leftHand : outputA.rightHand;
      if (tHand.contactHint === "unknown" || oHand.contactHint === "unknown") continue;
      const matched = tHand.contactHint === oHand.contactHint;
      handChecks.push(matched ? 100 : 35);
      if (!matched && (tHand.contactHint === "near_head_hair" || tHand.contactHint === "near_hip_waist" || tHand.contactHint === "near_thigh_pocket")) {
        const msg = `${sideCn}手关键接触动作不符（参考为${tHand.contactHint}，结果偏离）`;
        deviations.push({
          region: "hands",
          severity: "major",
          message: msg,
          correctionHint: `恢复${sideCn}手与身体对应部位的接触动作（如叉腰/插兜/撩发）`,
        });
      }
    }
    const score = handChecks.length ? Math.round(handChecks.reduce((a, b) => a + b, 0) / handChecks.length) : null;
    rawRegions.push({
      region: "hands",
      comparable: score !== null,
      score,
      detail: score !== null ? `手部接触与姿态匹配 ${score} 分` : "手部关键点置信度不足，未打分",
    });
  }

  // 6. 骨盆与重心（10%）
  {
    const hipSlopeScore = angleDiffScore(targetA.pelvis.slopeDeg, outputA.pelvis.slopeDeg, 6, 32);
    const shiftScore =
      typeof targetA.pelvis.shiftFromAnklesNorm === "number" && typeof outputA.pelvis.shiftFromAnklesNorm === "number"
        ? errorToScore(Math.abs(targetA.pelvis.shiftFromAnklesNorm - outputA.pelvis.shiftFromAnklesNorm), 0.08, 0.55)
        : null;
    const parts = [hipSlopeScore, shiftScore].filter((v): v is number => v !== null);
    const score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
    rawRegions.push({
      region: "pelvis",
      comparable: score !== null,
      score,
      detail: score !== null ? `骨盆倾角与重心偏移匹配 ${score} 分` : "骨盆/重心关键点不足",
    });
  }

  // 7. 腿部（17%）
  {
    const err = normalizedKeypointError(targetPerson, outputPerson, ["left_knee", "right_knee", "left_ankle", "right_ankle"]);
    const lKnee = angleDiffScore(targetA.knees.leftFlexionDeg, outputA.knees.leftFlexionDeg, 10, 55);
    const rKnee = angleDiffScore(targetA.knees.rightFlexionDeg, outputA.knees.rightFlexionDeg, 10, 55);
    const crossMismatch =
      targetA.legCrossing !== "unknown" &&
      outputA.legCrossing !== "unknown" &&
      ((targetA.legCrossing === "crossed" && outputA.legCrossing !== "crossed") ||
        (targetA.legCrossing !== "crossed" && outputA.legCrossing === "crossed"));
    const parts = [err.count ? errorToScore(err.meanErr, 0.1, 0.72) : null, lKnee, rKnee].filter((v): v is number => v !== null);
    const base = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
    const score = base !== null ? (crossMismatch ? Math.min(base, 35) : base) : null;
    rawRegions.push({
      region: "legs",
      comparable: score !== null,
      score,
      detail: score !== null ? `双腿路径与膝角匹配 ${score} 分` : "腿部关键点不可见或画外",
    });

    if (crossMismatch) {
      const msg =
        targetA.legCrossing === "crossed"
          ? `双腿交叉状态错误：原姿势双腿交叉，但生成结果为${outputA.legCrossing === "parallel" ? "双腿并排" : "未交叉"}`
          : "双腿交叉状态错误：原姿势未交叉，但生成结果出现异常双腿交叉";
      vetoReasons.push(msg);
      deviations.push({
        region: "legs",
        severity: "critical",
        message: msg,
        correctionHint: targetA.legCrossing === "crossed" ? "明确恢复参考图的双腿交叉站姿与前后交叠路径" : "取消异常双腿交叉，恢复参考图的双腿分立/错步关系",
      });
    }
    for (const side of ["left", "right"] as const) {
      const sideCn = side === "left" ? "左" : "右";
      const tk = side === "left" ? targetA.knees.leftFlexionDeg : targetA.knees.rightFlexionDeg;
      const ok = side === "left" ? outputA.knees.leftFlexionDeg : outputA.knees.rightFlexionDeg;
      if (typeof tk === "number" && typeof ok === "number" && Math.abs(tk - ok) >= 28) {
        deviations.push({
          region: "legs",
          severity: "minor",
          message: ok > tk ? `${sideCn}膝弯曲不足（参考约 ${tk}°，结果约 ${ok}°）` : `${sideCn}膝弯曲过度（参考约 ${tk}°，结果约 ${ok}°）`,
          correctionHint: `调整${sideCn}膝弯曲幅度至接近参考图（约 ${tk}°）`,
        });
      }
    }
  }

  // 8. 脚部（8%）
  {
    const err = normalizedKeypointError(targetPerson, outputPerson, ["left_heel", "right_heel", "left_big_toe", "right_big_toe"]);
    const score = err.count ? errorToScore(err.meanErr, 0.12, 0.78) : null;
    rawRegions.push({
      region: "feet",
      comparable: score !== null,
      score,
      detail: score !== null ? `双脚落点与脚尖位置匹配 ${score} 分` : "脚部在画外或置信度不足",
    });
  }

  // 9. 空间与左右关系（5%）
  {
    const tMap = kpMap(targetPerson);
    const oMap = kpMap(outputPerson);
    const tls = tMap.get("left_shoulder");
    const trs = tMap.get("right_shoulder");
    const ols = oMap.get("left_shoulder");
    const ors = oMap.get("right_shoulder");
    let comparable = false;
    let score: number | null = null;
    if (usable(tls) && usable(trs) && usable(ols) && usable(ors)) {
      comparable = true;
      const tOrder = tls.x - trs.x;
      const oOrder = ols.x - ors.x;
      const sameOrder = Math.abs(tOrder) < 12 || Math.abs(oOrder) < 12 || tOrder * oOrder > 0;
      score = sameOrder ? 92 : 15;
      if (!sameOrder && targetA.facingDirection === outputA.facingDirection) {
        const msg = "左右肢体明显颠倒（肩部左右顺序与参考图相反）";
        vetoReasons.push(msg);
        deviations.push({
          region: "spatial",
          severity: "critical",
          message: msg,
          correctionHint: "严禁镜像翻转姿势，恢复与参考图一致的画面左右动作关系",
        });
      }
    }
    rawRegions.push({
      region: "spatial",
      comparable,
      score,
      detail: comparable ? `左右空间关系匹配 ${score} 分` : "空间左右关系证据不足",
    });
  }

  // 10. 拍摄构图（7% — 与动作独立计算）
  {
    const hDiff = Math.abs(targetA.subjectFraming.heightRatio - outputA.subjectFraming.heightRatio);
    const cxDiff = Math.abs(targetA.subjectFraming.centerNx - outputA.subjectFraming.centerNx);
    const cyDiff = Math.abs(targetA.subjectFraming.centerNy - outputA.subjectFraming.centerNy);
    const framingScore = Math.round(
      0.5 * errorToScore(hDiff, 0.06, 0.42) +
        0.25 * errorToScore(cxDiff, 0.05, 0.35) +
        0.25 * errorToScore(cyDiff, 0.05, 0.35),
    );
    rawRegions.push({
      region: "framing",
      comparable: true,
      score: framingScore,
      detail: `人物画幅占比与中心构图匹配 ${framingScore} 分`,
    });

    // 关键否决：原图完整全身被异常裁切
    if (
      targetA.framingCrop === "full_body" &&
      (outputA.margins.headroomRatio === "out_of_frame" || outputA.margins.footroomRatio === "out_of_frame")
    ) {
      const msg = "原参考图为完整全身，但生成结果的头部或双脚被异常裁切出画";
      vetoReasons.push(msg);
      deviations.push({
        region: "framing",
        severity: "critical",
        message: msg,
        correctionHint: "拉远取景保留完整全身（头顶与双脚均需完整留在画面内）",
      });
    }

    // 关键否决：参考图头部在画外（俯拍/近距无头构图），但生成结果擅自补全了完整头脸
    const oMapFraming = kpMap(outputPerson);
    const outputNose = oMapFraming.get("nose");
    const outputHasClearHead =
      outputA.margins.headroomRatio !== "out_of_frame" &&
      (outputPerson.faceVisibleCount >= 18 || (usable(outputNose) && outputNose.ny >= 0.08));
    if (
      targetA.margins.headroomRatio === "out_of_frame" &&
      targetPerson.faceVisibleCount < 8 &&
      outputHasClearHead
    ) {
      const msg = "参考图头脸在画外，但生成结果擅自补全了头部并改变了取景裁切";
      vetoReasons.push(msg);
      deviations.push({
        region: "framing",
        severity: "critical",
        message: msg,
        correctionHint: "严格遵循参考图上边缘裁切，不要拉远镜头或补画画外头部",
      });
    }

    // 画布归一化位置与占比偏差提醒（避免仅靠躯干相对坐标抹平构图偏移）
    if (hDiff > 0.25 || cxDiff > 0.2 || cyDiff > 0.2) {
      deviations.push({
        region: "framing",
        severity: "major",
        message: `人物在画布中的位置或占比明显偏移（参考高占比 ${Math.round(targetA.subjectFraming.heightRatio * 100)}%，结果 ${Math.round(outputA.subjectFraming.heightRatio * 100)}%）`,
        correctionHint: "对齐参考图的人物画幅占比、中心位置与裁切边界",
      });
    }

    // 高机位俯拍透视缩短辅助核验（2D 骨架相似不能单独证明机位一致）
    const shoulderToLegRatio = (person: PosePersonSkeleton): number | null => {
      const m = kpMap(person);
      const ls = m.get("left_shoulder");
      const rs = m.get("right_shoulder");
      const lh = m.get("left_hip");
      const rh = m.get("right_hip");
      const la = m.get("left_ankle");
      const ra = m.get("right_ankle");
      if (!usable(ls) || !usable(rs) || !usable(lh) || !usable(rh) || (!usable(la) && !usable(ra))) return null;
      const shoulderW = Math.hypot(ls.x - rs.x, ls.y - rs.y);
      const hipY = (lh.y + rh.y) / 2;
      const ankleY = usable(la) && usable(ra) ? (la.y + ra.y) / 2 : usable(la) ? la.y : ra!.y;
      const legSpan = Math.abs(ankleY - hipY);
      if (legSpan < 20) return null;
      return shoulderW / legSpan;
    };
    const tPerspective = shoulderToLegRatio(targetPerson);
    const oPerspective = shoulderToLegRatio(outputPerson);
    const refMarkedHighAngle =
      params.referenceAnalysis?.cameraAngle === "high_angle" &&
      params.referenceAnalysis?.perspectiveForeshortening === "strong";
    if (
      tPerspective !== null &&
      oPerspective !== null &&
      (tPerspective >= 0.48 || refMarkedHighAngle) &&
      oPerspective < tPerspective * 0.68 &&
      oPerspective < 0.34
    ) {
      const msg = "疑似高机位俯拍透视被拉平成平视站姿（上身相对下肢的透视缩短明显消失）";
      deviations.push({
        region: "framing",
        severity: "major",
        message: msg,
        correctionHint: "保持参考图的高机位俯拍视角与近大远小透视缩短，禁止改回平视站立",
      });
      if (refMarkedHighAngle) {
        vetoReasons.push(msg);
      }
    }
  }

  // 关键否决：参考图可见的核心肢体在结果中大面积缺失
  if (targetPerson.coverage.visibleBody >= 12 && outputPerson.coverage.visibleBody <= targetPerson.coverage.visibleBody - 6) {
    const msg = `生成结果缺失明显肢体或躯干关键点（参考可见 ${targetPerson.coverage.visibleBody} 点，结果仅 ${outputPerson.coverage.visibleBody} 点）`;
    vetoReasons.push(msg);
    deviations.push({
      region: "torso",
      severity: "critical",
      message: msg,
      correctionHint: "确保人物头、双臂、双腿及可见肢体完整自然，不截断不缺失",
    });
  }

  // 按可比较区域重新归一化权重，绝不对不可见区域打假分
  const comparableWeightSum = rawRegions.reduce(
    (sum, item) => sum + (item.comparable ? POSE_REGION_WEIGHTS[item.region] : 0),
    0,
  );
  const actionWeightSum = rawRegions.reduce(
    (sum, item) => sum + (item.comparable && item.region !== "framing" ? POSE_REGION_WEIGHTS[item.region] : 0),
    0,
  );

  const regionScores: PoseRegionScore[] = rawRegions.map((item) => {
    const baseWeight = POSE_REGION_WEIGHTS[item.region];
    const effectiveWeight =
      item.comparable && comparableWeightSum > 0 ? Number((baseWeight / comparableWeightSum).toFixed(4)) : 0;
    return {
      region: item.region,
      label: POSE_REGION_LABELS[item.region],
      baseWeight,
      effectiveWeight,
      comparable: item.comparable,
      score: item.score,
      detail: item.detail,
    };
  });

  const overallScore =
    comparableWeightSum > 0
      ? Math.round(
          regionScores.reduce((sum, item) => sum + (item.score !== null ? item.score * item.effectiveWeight : 0), 0),
        )
      : null;

  const actionScore =
    actionWeightSum > 0
      ? Math.round(
          regionScores.reduce(
            (sum, item) =>
              sum +
              (item.region !== "framing" && item.score !== null
                ? item.score * (item.baseWeight / actionWeightSum)
                : 0),
            0,
          ),
        )
      : null;

  const compositionScore = regionScores.find((item) => item.region === "framing")?.score ?? null;
  const detectionCoverage = Number(comparableWeightSum.toFixed(3));

  const protectedRegions = regionScores
    .filter((item) => item.comparable && item.score !== null && item.score >= 82)
    .map((item) => item.label);

  const suggestedCorrectionInstruction = deviations.length
    ? [
        `仅修正以下动作偏差：${deviations.slice(0, 4).map((d) => d.correctionHint).join("；")}。`,
        protectedRegions.length ? `严格保持已准确的部位（${protectedRegions.join("、")}）不变。` : "",
        "严禁改变原模特身份、身材比例、服装版型、面料纹理及商品细节。",
      ]
        .filter(Boolean)
        .join("")
    : undefined;

  let status: PoseSkeletonVerification["status"] = "passed";
  if (vetoReasons.length > 0 || (actionScore !== null && actionScore < 65)) {
    status = "failed";
  } else if (
    detectionCoverage < 0.45 ||
    (actionScore !== null && actionScore < 78) ||
    (compositionScore !== null && compositionScore < 55) ||
    deviations.some((item) => item.region === "framing" && item.severity === "major")
  ) {
    status = "needs_review";
  }

  return {
    status,
    overallScore,
    actionScore,
    compositionScore,
    detectionCoverage,
    retargetedComparison: Boolean(params.retargetedComparison),
    regionScores,
    vetoReasons,
    deviations,
    protectedRegions,
    suggestedCorrectionInstruction,
    referencePoseMapImage: params.targetRecord.poseMapImage,
    outputPoseMapImage: params.outputRecord.poseMapImage,
    outputOverlayImage: params.outputRecord.overlayImage,
    checkedAt,
  };
}
