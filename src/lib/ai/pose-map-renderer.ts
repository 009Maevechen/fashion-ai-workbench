import "server-only";
import sharp from "sharp";
import { HAND_BONE_EDGES, type PoseKeypoint, type PosePersonSkeleton } from "../pose-skeleton";

const MIN_DRAW_CONFIDENCE = 0.25;

type Point = { x: number; y: number; confidence: number; visible: boolean };

/**
 * 标准 OpenPose / DWPose 18 关键点连线与官方配色（确保生成的 Pose Map 与 ControlNet OpenPose/DWPose 兼容）。
 * OpenPose 18 顺序：0:Nose, 1:Neck, 2:RShoulder, 3:RElbow, 4:RWrist, 5:LShoulder, 6:LElbow, 7:LWrist,
 * 8:RHip, 9:RKnee, 10:RAnkle, 11:LHip, 12:LKnee, 13:LAnkle, 14:REye, 15:LEye, 16:REar, 17:LEar
 */
const OPENPOSE_LIMBS: ReadonlyArray<{ from: number; to: number; color: string }> = [
  { from: 1, to: 2, color: "#FF0000" },
  { from: 1, to: 5, color: "#FF5500" },
  { from: 2, to: 3, color: "#FFAA00" },
  { from: 3, to: 4, color: "#FFFF00" },
  { from: 5, to: 6, color: "#AAFF00" },
  { from: 6, to: 7, color: "#55FF00" },
  { from: 1, to: 8, color: "#00FF00" },
  { from: 8, to: 9, color: "#00FF55" },
  { from: 9, to: 10, color: "#00FFAA" },
  { from: 1, to: 11, color: "#00FFFF" },
  { from: 11, to: 12, color: "#00AAFF" },
  { from: 12, to: 13, color: "#0055FF" },
  { from: 1, to: 0, color: "#0000FF" },
  { from: 0, to: 14, color: "#5500FF" },
  { from: 14, to: 16, color: "#AA00FF" },
  { from: 0, to: 15, color: "#FF00FF" },
  { from: 15, to: 17, color: "#FF00AA" },
];

const OPENPOSE_POINT_COLORS: readonly string[] = [
  "#FF0000", "#FF5500", "#FFAA00", "#FFFF00", "#AAFF00", "#55FF00",
  "#00FF00", "#00FF55", "#00FFAA", "#00FFFF", "#00AAFF", "#0055FF",
  "#0000FF", "#5500FF", "#AA00FF", "#FF00FF", "#FF00AA", "#FF0055",
];

const HAND_FINGER_COLORS = ["#FF3366", "#FFAA00", "#33DD66", "#00BBFF", "#AA66FF"] as const;

function toOpenPose18(bodyKeypoints: PoseKeypoint[]): Array<Point | null> {
  const byName = new Map(bodyKeypoints.map((kp) => [kp.name, kp]));
  const pick = (name: string): Point | null => {
    const kp = byName.get(name);
    if (!kp || kp.outOfFrame || kp.confidence < MIN_DRAW_CONFIDENCE) return null;
    return { x: kp.x, y: kp.y, confidence: kp.confidence, visible: kp.visibility === "visible" };
  };
  const ls = pick("left_shoulder");
  const rs = pick("right_shoulder");
  const neck: Point | null =
    ls && rs
      ? {
          x: (ls.x + rs.x) / 2,
          y: (ls.y + rs.y) / 2,
          confidence: Math.min(ls.confidence, rs.confidence),
          visible: ls.visible && rs.visible,
        }
      : null;

  return [
    pick("nose"),           // 0
    neck,                   // 1
    rs,                     // 2 RShoulder
    pick("right_elbow"),    // 3
    pick("right_wrist"),    // 4
    ls,                     // 5 LShoulder
    pick("left_elbow"),     // 6
    pick("left_wrist"),     // 7
    pick("right_hip"),      // 8
    pick("right_knee"),     // 9
    pick("right_ankle"),    // 10
    pick("left_hip"),       // 11
    pick("left_knee"),      // 12
    pick("left_ankle"),     // 13
    pick("right_eye"),      // 14
    pick("left_eye"),       // 15
    pick("right_ear"),      // 16
    pick("left_ear"),       // 17
  ];
}

function buildSkeletonSvg(
  skeleton: PosePersonSkeleton,
  width: number,
  height: number,
  options: { background?: string; overlayMode: boolean },
) {
  const baseUnit = Math.max(2, Math.round(Math.min(width, height) / 170));
  const limbWidth = Math.max(3, Math.round(baseUnit * 1.45));
  const jointRadius = Math.max(3, Math.round(baseUnit * 1.25));
  const handWidth = Math.max(1.5, Number((baseUnit * 0.55).toFixed(1)));
  const handRadius = Math.max(2, Number((baseUnit * 0.55).toFixed(1)));
  const opacity = options.overlayMode ? "0.86" : "0.95";

  const elements: string[] = [];
  if (options.background) {
    elements.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${options.background}" />`);
  }

  const op18 = toOpenPose18(skeleton.bodyKeypoints);
  for (const limb of OPENPOSE_LIMBS) {
    const a = op18[limb.from];
    const b = op18[limb.to];
    if (!a || !b) continue;
    elements.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${limb.color}" stroke-width="${limbWidth}" stroke-linecap="round" stroke-opacity="${opacity}" />`,
    );
  }

  // 足部细节连线（脚踝 -> 脚跟 / 大脚趾 / 小脚趾）
  const byName = new Map(skeleton.bodyKeypoints.map((kp) => [kp.name, kp]));
  const footEdges: Array<[string, string, string]> = [
    ["left_ankle", "left_heel", "#0066FF"],
    ["left_ankle", "left_big_toe", "#00CCFF"],
    ["left_ankle", "left_small_toe", "#0099FF"],
    ["right_ankle", "right_heel", "#00CC66"],
    ["right_ankle", "right_big_toe", "#00FF99"],
    ["right_ankle", "right_small_toe", "#33FFAA"],
  ];
  for (const [fromName, toName, color] of footEdges) {
    const a = byName.get(fromName);
    const b = byName.get(toName);
    if (!a || !b || a.outOfFrame || b.outOfFrame || a.confidence < MIN_DRAW_CONFIDENCE || b.confidence < MIN_DRAW_CONFIDENCE) continue;
    elements.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${color}" stroke-width="${Math.max(2, Math.round(limbWidth * 0.72))}" stroke-linecap="round" stroke-opacity="${opacity}" />`,
    );
  }

  for (let idx = 0; idx < op18.length; idx++) {
    const p = op18[idx];
    if (!p) continue;
    elements.push(
      `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${jointRadius}" fill="${OPENPOSE_POINT_COLORS[idx]}" fill-opacity="0.98" />`,
    );
  }

  // 左右手 21 点骨骼
  const renderHand = (handKeypoints: PoseKeypoint[]) => {
    if (handKeypoints.length !== 21) return;
    for (let edgeIdx = 0; edgeIdx < HAND_BONE_EDGES.length; edgeIdx++) {
      const [fromIdx, toIdx] = HAND_BONE_EDGES[edgeIdx];
      const a = handKeypoints[fromIdx];
      const b = handKeypoints[toIdx];
      if (!a || !b || a.outOfFrame || b.outOfFrame || a.confidence < MIN_DRAW_CONFIDENCE || b.confidence < MIN_DRAW_CONFIDENCE) continue;
      const color = HAND_FINGER_COLORS[Math.floor(edgeIdx / 4) % HAND_FINGER_COLORS.length];
      elements.push(
        `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${color}" stroke-width="${handWidth}" stroke-linecap="round" stroke-opacity="${opacity}" />`,
      );
    }
    for (const kp of handKeypoints) {
      if (kp.outOfFrame || kp.confidence < MIN_DRAW_CONFIDENCE) continue;
      elements.push(
        `<circle cx="${kp.x.toFixed(1)}" cy="${kp.y.toFixed(1)}" r="${handRadius}" fill="#FFFFFF" stroke="#0088FF" stroke-width="1" fill-opacity="0.95" />`,
      );
    }
  };
  renderHand(skeleton.leftHandKeypoints);
  renderHand(skeleton.rightHandKeypoints);

  // 叠加预览模式下标注人体自身左/右肩与左/右踝，方便人工确认左右不混淆
  if (options.overlayMode) {
    const fontSize = Math.max(12, Math.round(Math.min(width, height) / 52));
    const labels: Array<[string, string]> = [
      ["left_shoulder", "L肩"],
      ["right_shoulder", "R肩"],
      ["left_wrist", "L腕"],
      ["right_wrist", "R腕"],
      ["left_ankle", "L踝"],
      ["right_ankle", "R踝"],
    ];
    for (const [name, text] of labels) {
      const kp = byName.get(name);
      if (!kp || kp.outOfFrame || kp.confidence < 0.35) continue;
      const lx = Math.max(6, Math.min(width - fontSize * 2.4, kp.x + jointRadius + 4));
      const ly = Math.max(fontSize + 4, Math.min(height - 6, kp.y - 4));
      elements.push(
        `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-family="sans-serif" font-size="${fontSize}" font-weight="700" fill="#FFFFFF" stroke="#000000" stroke-width="3" paint-order="stroke">${text}</text>`,
      );
    }
  }

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${elements.join("")}</svg>`,
  );
}

/** 生成纯骨骼控制图（黑底 PNG）与原图骨骼叠加图（JPEG） */
export async function renderPoseMaps(
  sourceImageBuffer: Buffer,
  skeleton: PosePersonSkeleton,
  width: number,
  height: number,
): Promise<{ poseMapBuffer: Buffer; overlayBuffer: Buffer }> {
  const poseMapSvg = buildSkeletonSvg(skeleton, width, height, {
    background: "#000000",
    overlayMode: false,
  });
  const overlaySvg = buildSkeletonSvg(skeleton, width, height, {
    overlayMode: true,
  });

  const [poseMapBuffer, overlayBuffer] = await Promise.all([
    sharp(poseMapSvg).png({ compressionLevel: 7 }).toBuffer(),
    sharp(sourceImageBuffer, { failOn: "error", animated: false })
      .rotate()
      .composite([{ input: overlaySvg, top: 0, left: 0 }])
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer(),
  ]);

  return { poseMapBuffer, overlayBuffer };
}
