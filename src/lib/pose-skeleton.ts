/**
 * 第一阶段：真实人体骨骼关键点数据结构（基于 COCO-WholeBody 133 点 / DWPose ONNX）
 * 严格区分人体自身左右侧（anatomicalSide）与画面左右（x / nx），不编造未知的深度或坐标。
 */

export const POSE_SKELETON_DETECTOR_ID = "dwpose-onnx" as const;
export const POSE_SKELETON_DETECTOR_VERSION = "dwpose-ll-ucoco-384-v1";
export const POSE_SKELETON_PREPROCESS_VERSION = "sharp-rot-yolox640-simcc288x384-v1";
export const POSE_MAP_FORMAT = "openpose-dwpose-18+feet+hands" as const;

export type PoseKeypointGroup =
  | "head"
  | "torso"
  | "left_arm"
  | "right_arm"
  | "left_leg"
  | "right_leg"
  | "left_foot"
  | "right_foot"
  | "left_hand"
  | "right_hand";

export type AnatomicalSide = "left" | "right" | "center";
export type KeypointVisibility = "visible" | "occluded" | "out_of_frame" | "unknown";

export type PoseKeypoint = {
  /** COCO-WholeBody 133 索引（0-16 身体，17-22 足部，91-111 左手，112-132 右手） */
  index: number;
  name: string;
  label: string;
  group: PoseKeypointGroup;
  /** 人体自身左右侧（解剖学左右，非画面左右） */
  anatomicalSide: AnatomicalSide;
  /** 原图旋转校正后的像素坐标 */
  x: number;
  y: number;
  /** 归一化坐标（0..1，画外可能超出此区间） */
  nx: number;
  ny: number;
  /** 推理置信度（0..1） */
  confidence: number;
  visibility: KeypointVisibility;
  occluded: boolean | "unknown";
  outOfFrame: boolean;
  /** 2D 检测模型无法直接测得真实三维深度时必须明确标记为 "unknown" */
  depth: number | "unknown";
};

export type PosePersonBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  confidence: number;
  source: "yolox" | "full_frame_fallback";
};

export type PoseCoverageSummary = {
  totalBody: number;
  visibleBody: number;
  occludedBody: number;
  outOfFrameBody: number;
  unknownBody: number;
  bodyRatio: number;
  leftHandTotal: number;
  leftHandVisible: number;
  rightHandTotal: number;
  rightHandVisible: number;
};

export type PosePersonSkeleton = {
  bbox: PosePersonBox;
  /** 23 个核心身体+足部关键点（COCO 17 点 + 左右大脚趾/小脚趾/脚跟 6 点） */
  bodyKeypoints: PoseKeypoint[];
  /** 左手 21 个关键点 */
  leftHandKeypoints: PoseKeypoint[];
  /** 右手 21 个关键点 */
  rightHandKeypoints: PoseKeypoint[];
  /** 面部 68 个关键点中可见点数量（用于头部朝向辅助判断） */
  faceVisibleCount: number;
  coverage: PoseCoverageSummary;
};

export type PoseDetectionRecord = {
  cacheKey: string;
  imageHash: string;
  sourceImage: string;
  detector: typeof POSE_SKELETON_DETECTOR_ID;
  detectorVersion: string;
  preprocessVersion: string;
  width: number;
  height: number;
  detectedAt: string;
  inferenceMs: number;
  personCount: number;
  primaryPerson: PosePersonSkeleton | null;
  /** 持久化保存的纯骨骼控制图（黑底标准 OpenPose/DWPose 配色） */
  poseMapImage?: string;
  /** 持久化保存的原图骨骼叠加预览图 */
  overlayImage?: string;
  poseMapFormat: typeof POSE_MAP_FORMAT;
  warnings: string[];
  /** 用户是否在第四阶段手动拖动微调过骨骼关键点 */
  manuallyAdjusted?: boolean;
  /** 首次自动检测出的原始躯干+足部关键点快照，供一键恢复初始骨骼 */
  originalBodyKeypoints?: PoseKeypoint[];
};

export type PoseKeypointSpec = {
  index: number;
  name: string;
  label: string;
  group: PoseKeypointGroup;
  anatomicalSide: AnatomicalSide;
};

/** COCO-WholeBody 0..22：17 个身体关键点 + 6 个足部关键点（脚尖、脚跟） */
export const COCO_BODY_AND_FOOT_SPECS: readonly PoseKeypointSpec[] = [
  { index: 0, name: "nose", label: "鼻子", group: "head", anatomicalSide: "center" },
  { index: 1, name: "left_eye", label: "左眼", group: "head", anatomicalSide: "left" },
  { index: 2, name: "right_eye", label: "右眼", group: "head", anatomicalSide: "right" },
  { index: 3, name: "left_ear", label: "左耳", group: "head", anatomicalSide: "left" },
  { index: 4, name: "right_ear", label: "右耳", group: "head", anatomicalSide: "right" },
  { index: 5, name: "left_shoulder", label: "左肩", group: "torso", anatomicalSide: "left" },
  { index: 6, name: "right_shoulder", label: "右肩", group: "torso", anatomicalSide: "right" },
  { index: 7, name: "left_elbow", label: "左肘", group: "left_arm", anatomicalSide: "left" },
  { index: 8, name: "right_elbow", label: "右肘", group: "right_arm", anatomicalSide: "right" },
  { index: 9, name: "left_wrist", label: "左手腕", group: "left_arm", anatomicalSide: "left" },
  { index: 10, name: "right_wrist", label: "右手腕", group: "right_arm", anatomicalSide: "right" },
  { index: 11, name: "left_hip", label: "左髋", group: "torso", anatomicalSide: "left" },
  { index: 12, name: "right_hip", label: "右髋", group: "torso", anatomicalSide: "right" },
  { index: 13, name: "left_knee", label: "左膝", group: "left_leg", anatomicalSide: "left" },
  { index: 14, name: "right_knee", label: "右膝", group: "right_leg", anatomicalSide: "right" },
  { index: 15, name: "left_ankle", label: "左脚踝", group: "left_leg", anatomicalSide: "left" },
  { index: 16, name: "right_ankle", label: "右脚踝", group: "right_leg", anatomicalSide: "right" },
  { index: 17, name: "left_big_toe", label: "左大脚趾", group: "left_foot", anatomicalSide: "left" },
  { index: 18, name: "left_small_toe", label: "左小脚趾", group: "left_foot", anatomicalSide: "left" },
  { index: 19, name: "left_heel", label: "左脚跟", group: "left_foot", anatomicalSide: "left" },
  { index: 20, name: "right_big_toe", label: "右大脚趾", group: "right_foot", anatomicalSide: "right" },
  { index: 21, name: "right_small_toe", label: "右小脚趾", group: "right_foot", anatomicalSide: "right" },
  { index: 22, name: "right_heel", label: "右脚跟", group: "right_foot", anatomicalSide: "right" },
] as const;

const HAND_JOINT_NAMES: ReadonlyArray<{ suffix: string; label: string }> = [
  { suffix: "wrist", label: "手腕" },
  { suffix: "thumb_cmc", label: "拇指掌骨" },
  { suffix: "thumb_mcp", label: "拇指根" },
  { suffix: "thumb_ip", label: "拇指中节" },
  { suffix: "thumb_tip", label: "拇指尖" },
  { suffix: "index_mcp", label: "食指根" },
  { suffix: "index_pip", label: "食指中节" },
  { suffix: "index_dip", label: "食指远节" },
  { suffix: "index_tip", label: "食指尖" },
  { suffix: "middle_mcp", label: "中指根" },
  { suffix: "middle_pip", label: "中指中节" },
  { suffix: "middle_dip", label: "中指远节" },
  { suffix: "middle_tip", label: "中指尖" },
  { suffix: "ring_mcp", label: "无名指根" },
  { suffix: "ring_pip", label: "无名指中节" },
  { suffix: "ring_dip", label: "无名指远节" },
  { suffix: "ring_tip", label: "无名指尖" },
  { suffix: "pinky_mcp", label: "小指根" },
  { suffix: "pinky_pip", label: "小指中节" },
  { suffix: "pinky_dip", label: "小指远节" },
  { suffix: "pinky_tip", label: "小指尖" },
];

export const COCO_LEFT_HAND_SPECS: readonly PoseKeypointSpec[] = HAND_JOINT_NAMES.map((item, offset) => ({
  index: 91 + offset,
  name: `left_hand_${item.suffix}`,
  label: `左${item.label}`,
  group: "left_hand",
  anatomicalSide: "left",
}));

export const COCO_RIGHT_HAND_SPECS: readonly PoseKeypointSpec[] = HAND_JOINT_NAMES.map((item, offset) => ({
  index: 112 + offset,
  name: `right_hand_${item.suffix}`,
  label: `右${item.label}`,
  group: "right_hand",
  anatomicalSide: "right",
}));

/** 21 点手部骨骼连线（相对 0..20 偏移） */
export const HAND_BONE_EDGES: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
];

/** 供生图服务商能力矩阵使用的姿势控制能力声明（严格按真实接口能力声明，禁止虚标） */
export type ProviderPoseControlCapabilities = {
  singleImageReference: boolean;
  multiImageReference: boolean;
  /** 是否支持“以姿势参考图为第 1 张待编辑底图直接换装” */
  directReferenceTryon: boolean;
  dedicatedPoseControl: boolean;
  controlNetPose: boolean;
  depthControl: boolean;
  poseStrengthControl: boolean;
  summary: string;
};

export function providerPoseControlCapabilities(providerType?: string): ProviderPoseControlCapabilities {
  switch (providerType) {
    case "syc":
    case "syc-openai-compatible":
    case "volcengine":
    case "gemini":
    case "dashscope":
    case "openai-compatible":
    case "flux":
    case "custom":
      return {
        singleImageReference: true,
        multiImageReference: true,
        directReferenceTryon: true,
        dedicatedPoseControl: false,
        controlNetPose: false,
        depthControl: false,
        poseStrengthControl: false,
        summary: "支持多图参考及“以姿势参考图为底图直接换装”，不支持原生 ControlNet Pose、深度图或 pose_strength 参数",
      };
    case "fashn":
      return {
        singleImageReference: true,
        multiImageReference: false,
        directReferenceTryon: true,
        dedicatedPoseControl: false,
        controlNetPose: false,
        depthControl: false,
        poseStrengthControl: false,
        summary: "支持单张姿势参考图直接试衣 / 单图上下文编辑，不支持独立骨骼或深度 ControlNet 控制",
      };
    case "bfl":
      return {
        singleImageReference: false,
        multiImageReference: false,
        directReferenceTryon: false,
        dedicatedPoseControl: false,
        controlNetPose: false,
        depthControl: false,
        poseStrengthControl: false,
        summary: "仅支持换装，不支持三姿势生成或骨骼控制",
      };
    default:
      return {
        singleImageReference: false,
        multiImageReference: false,
        directReferenceTryon: false,
        dedicatedPoseControl: false,
        controlNetPose: false,
        depthControl: false,
        poseStrengthControl: false,
        summary: "尚未配置可用的三姿势生图服务商",
      };
  }
}

export function classifyKeypointVisibility(
  x: number,
  y: number,
  width: number,
  height: number,
  confidence: number,
): { visibility: KeypointVisibility; occluded: boolean | "unknown"; outOfFrame: boolean } {
  const marginX = width * 0.02;
  const marginY = height * 0.02;
  const outOfFrame = x < -marginX || x > width + marginX || y < -marginY || y > height + marginY;
  if (outOfFrame) {
    return { visibility: "out_of_frame", occluded: "unknown", outOfFrame: true };
  }
  if (confidence >= 0.35) {
    return { visibility: "visible", occluded: false, outOfFrame: false };
  }
  if (confidence >= 0.15) {
    return { visibility: "occluded", occluded: true, outOfFrame: false };
  }
  return { visibility: "unknown", occluded: "unknown", outOfFrame: false };
}

export function summarizePoseCoverage(
  bodyKeypoints: PoseKeypoint[],
  leftHandKeypoints: PoseKeypoint[],
  rightHandKeypoints: PoseKeypoint[],
): PoseCoverageSummary {
  const visibleBody = bodyKeypoints.filter((kp) => kp.visibility === "visible").length;
  const occludedBody = bodyKeypoints.filter((kp) => kp.visibility === "occluded").length;
  const outOfFrameBody = bodyKeypoints.filter((kp) => kp.visibility === "out_of_frame").length;
  const unknownBody = bodyKeypoints.filter((kp) => kp.visibility === "unknown").length;
  const leftHandVisible = leftHandKeypoints.filter((kp) => kp.visibility === "visible").length;
  const rightHandVisible = rightHandKeypoints.filter((kp) => kp.visibility === "visible").length;
  return {
    totalBody: bodyKeypoints.length,
    visibleBody,
    occludedBody,
    outOfFrameBody,
    unknownBody,
    bodyRatio: bodyKeypoints.length ? Number((visibleBody / bodyKeypoints.length).toFixed(3)) : 0,
    leftHandTotal: leftHandKeypoints.length,
    leftHandVisible,
    rightHandTotal: rightHandKeypoints.length,
    rightHandVisible,
  };
}

export type ManualKeypointUpdate = { name: string; x: number; y: number };

/** 应用用户手动拖动的骨骼关键点调整，并保留初始检测快照以支持一键恢复。 */
export function applyManualSkeletonEdits(
  record: PoseDetectionRecord,
  updates: ManualKeypointUpdate[],
): PoseDetectionRecord {
  if (!record.primaryPerson) {
    throw new Error("当前槽位尚未检出人体骨骼，无法手动调整");
  }
  const updateMap = new Map(updates.map((item) => [item.name, item]));
  const originalBodyKeypoints = record.originalBodyKeypoints || record.primaryPerson.bodyKeypoints;
  const oldByName = new Map(record.primaryPerson.bodyKeypoints.map((kp) => [kp.name, kp]));

  const nextBody = record.primaryPerson.bodyKeypoints.map((kp) => {
    const edited = updateMap.get(kp.name);
    if (!edited) return kp;
    const x = Number(Math.max(0, Math.min(record.width, edited.x)).toFixed(2));
    const y = Number(Math.max(0, Math.min(record.height, edited.y)).toFixed(2));
    const confidence = Math.max(kp.confidence, 0.9);
    const status = classifyKeypointVisibility(x, y, record.width, record.height, confidence);
    return {
      ...kp,
      x,
      y,
      nx: Number((x / record.width).toFixed(5)),
      ny: Number((y / record.height).toFixed(5)),
      confidence,
      ...status,
    };
  });

  // 手腕被手动拖动时，同步平移对应手部 21 点保持手指相对位置自然
  const translateHand = (hand: PoseKeypoint[], wristName: "left_wrist" | "right_wrist") => {
    const oldWrist = oldByName.get(wristName);
    const newWrist = nextBody.find((kp) => kp.name === wristName);
    if (!oldWrist || !newWrist || (oldWrist.x === newWrist.x && oldWrist.y === newWrist.y)) return hand;
    const dx = newWrist.x - oldWrist.x;
    const dy = newWrist.y - oldWrist.y;
    return hand.map((kp) => {
      const x = Number((kp.x + dx).toFixed(2));
      const y = Number((kp.y + dy).toFixed(2));
      const status = classifyKeypointVisibility(x, y, record.width, record.height, kp.confidence);
      return {
        ...kp,
        x,
        y,
        nx: Number((x / record.width).toFixed(5)),
        ny: Number((y / record.height).toFixed(5)),
        ...status,
      };
    });
  };

  const nextLeftHand = translateHand(record.primaryPerson.leftHandKeypoints, "left_wrist");
  const nextRightHand = translateHand(record.primaryPerson.rightHandKeypoints, "right_wrist");

  return {
    ...record,
    manuallyAdjusted: true,
    originalBodyKeypoints,
    primaryPerson: {
      ...record.primaryPerson,
      bodyKeypoints: nextBody,
      leftHandKeypoints: nextLeftHand,
      rightHandKeypoints: nextRightHand,
      coverage: summarizePoseCoverage(nextBody, nextLeftHand, nextRightHand),
    },
  };
}

/** 恢复初始自动检测出的骨骼关键点。 */
export function restoreOriginalSkeleton(record: PoseDetectionRecord): PoseDetectionRecord {
  if (!record.primaryPerson || !record.originalBodyKeypoints) {
    return { ...record, manuallyAdjusted: false };
  }
  const bodyKeypoints = record.originalBodyKeypoints;
  return {
    ...record,
    manuallyAdjusted: false,
    originalBodyKeypoints: undefined,
    primaryPerson: {
      ...record.primaryPerson,
      bodyKeypoints,
      coverage: summarizePoseCoverage(
        bodyKeypoints,
        record.primaryPerson.leftHandKeypoints,
        record.primaryPerson.rightHandKeypoints,
      ),
    },
  };
}
