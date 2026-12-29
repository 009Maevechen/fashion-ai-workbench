import test from "node:test";
import assert from "node:assert/strict";
import {
  poseInputImages,
  poseReferenceTryonImages,
  poseReferenceTryonPrompt,
  posePrompt,
} from "../src/lib/ai/prompts/pose";
import {
  parsePoseReferenceResult,
  detectPoseSettingConflicts,
} from "../src/lib/ai/pose-reference-result";
import { assessPoseAnatomy } from "../src/lib/pose-anatomy";
import { verifyPoseSkeletonMatch } from "../src/lib/pose-skeleton-verification";
import {
  COCO_BODY_AND_FOOT_SPECS,
  providerPoseControlCapabilities,
  summarizePoseCoverage,
  type PoseDetectionRecord,
  type PoseKeypoint,
  type PosePersonSkeleton,
} from "../src/lib/pose-skeleton";

function makeSkeletonRecord(
  points: Record<string, { x: number; y: number; conf?: number; outOfFrame?: boolean }>,
  opts: { width?: number; height?: number; faceVisibleCount?: number; bbox?: { x: number; y: number; w: number; h: number } } = {},
): PoseDetectionRecord {
  const width = opts.width ?? 1000;
  const height = opts.height ?? 1400;
  const bodyKeypoints: PoseKeypoint[] = COCO_BODY_AND_FOOT_SPECS.map((spec) => {
    const p = points[spec.name];
    if (!p) {
      return {
        ...spec,
        x: 0,
        y: 0,
        nx: 0,
        ny: 0,
        confidence: 0,
        visibility: "unknown",
        occluded: "unknown",
        outOfFrame: false,
        depth: "unknown",
      };
    }
    const outOfFrame = Boolean(p.outOfFrame || p.x < 0 || p.x > width || p.y < 0 || p.y > height);
    const confidence = p.conf ?? 0.92;
    return {
      ...spec,
      x: p.x,
      y: p.y,
      nx: Number((p.x / width).toFixed(5)),
      ny: Number((p.y / height).toFixed(5)),
      confidence,
      visibility: outOfFrame ? "out_of_frame" : confidence >= 0.35 ? "visible" : "occluded",
      occluded: outOfFrame ? "unknown" : confidence < 0.35,
      outOfFrame,
      depth: "unknown",
    };
  });

  const visible = bodyKeypoints.filter((kp) => kp.visibility === "visible");
  const minX = opts.bbox ? opts.bbox.x : Math.min(...visible.map((kp) => kp.x));
  const maxX = opts.bbox ? opts.bbox.x + opts.bbox.w : Math.max(...visible.map((kp) => kp.x));
  const minY = opts.bbox ? opts.bbox.y : Math.min(...visible.map((kp) => kp.y));
  const maxY = opts.bbox ? opts.bbox.y + opts.bbox.h : Math.max(...visible.map((kp) => kp.y));
  const bw = Math.max(10, maxX - minX);
  const bh = Math.max(10, maxY - minY);

  const person: PosePersonSkeleton = {
    bbox: {
      x: minX,
      y: minY,
      width: bw,
      height: bh,
      nx: Number((minX / width).toFixed(4)),
      ny: Number((minY / height).toFixed(4)),
      nw: Number((bw / width).toFixed(4)),
      nh: Number((bh / height).toFixed(4)),
      confidence: 0.95,
      source: "yolox",
    },
    bodyKeypoints,
    leftHandKeypoints: [],
    rightHandKeypoints: [],
    faceVisibleCount: opts.faceVisibleCount ?? 0,
    coverage: summarizePoseCoverage(bodyKeypoints, [], []),
  };

  return {
    cacheKey: "test",
    imageHash: "hash",
    sourceImage: "/api/files/test.jpg",
    detector: "dwpose-onnx",
    detectorVersion: "test-v1",
    preprocessVersion: "test-v1",
    width,
    height,
    detectedAt: new Date().toISOString(),
    inferenceMs: 10,
    personCount: 1,
    primaryPerson: person,
    poseMapFormat: "openpose-dwpose-18+feet+hands",
    warnings: [],
  };
}

test("双模式输入图顺序与提示词职责严格分离：reference_tryon 将姿势参考图放在首位，keep_model_identity 保持原模式", () => {
  const tryonModel = "/api/files/tryon-confirmed.jpg";
  const poseRef = "/api/files/pose-topdown-01.jpg";
  const evidence = [
    { image: "/api/files/product-main.jpg", role: "primary" as const, label: "套装主图" },
    { image: "/api/files/product-detail.jpg", role: "detail" as const, label: "刺绣特写" },
  ];

  const refTryonImages = poseReferenceTryonImages(poseRef, tryonModel, evidence);
  assert.deepEqual(refTryonImages, [
    poseRef,
    tryonModel,
    "/api/files/product-main.jpg",
    "/api/files/product-detail.jpg",
  ]);

  const keepIdentityImages = poseInputImages(tryonModel, poseRef, evidence);
  assert.deepEqual(keepIdentityImages, [
    tryonModel,
    "/api/files/product-main.jpg",
    "/api/files/product-detail.jpg",
    poseRef,
  ]);

  const refPrompt = poseReferenceTryonPrompt({
    pose: "高机位俯拍，画面右侧起臂向上向镜头抬起并出画，画面左侧手提白色手提包",
    productType: "套装",
    shot: "全身",
    face: false,
    details: "米白色无袖马甲配黑色波浪滚边与刺绣，配同色阔腿长裤",
    hasGarmentModel: true,
    evidence,
    referenceSide: "front",
    referenceAnalysis: {
      cameraAngle: "high_angle",
      perspectiveForeshortening: "strong",
      visibleBodyRange: "锁骨以下至双脚，头脸在画外",
      outOfFrameParts: ["头部与面部", "画面右侧手臂末端与手部"],
      armStates: {
        screenLeft: "自然下垂，手提白色手提包",
        screenRight: "向上向镜头抬起，肘部与手部伸出画外",
      },
      propsAndContacts: ["画面左侧手提白色手提包"],
      subjectFrameSummary: "人物居中占画高约92%，上宽下窄明显俯拍透视",
    },
  });

  assert.match(refPrompt, /第1张图是本次图像编辑的唯一底图/);
  assert.match(refPrompt, /高机位俯拍/);
  assert.match(refPrompt, /明显近大远小透视缩短/);
  assert.match(refPrompt, /头部与面部/);
  assert.match(refPrompt, /彻底清除底图原服装残留/);
  assert.match(refPrompt, /画外头部裁切锁定/);

  const topOnlyPrompt = poseReferenceTryonPrompt({
    pose: "正面站姿",
    productType: "上衣",
    shot: "全身",
    face: false,
    details: "米白色马甲",
    hasGarmentModel: true,
    evidence,
  });
  assert.match(topOnlyPrompt, /只替换上衣区域；底图人物原本穿的裤子\/半裙/);

  const keepPrompt = posePrompt(
    "侧面回眸",
    "套装",
    "全身",
    true,
    true,
    "米白色套装",
    evidence,
    "",
    "side",
    false,
    undefined,
    "base",
    { cameraAngle: "eye_level", perspectiveForeshortening: "minimal" },
  );
  assert.match(keepPrompt, /模特身份绝对锁定/);
  assert.match(keepPrompt, /平视机位/);
});

test("服务商能力矩阵诚实声明支持直接换装但不虚构 ControlNet/pose_strength", () => {
  for (const provider of ["volcengine", "gemini", "dashscope", "syc-openai-compatible"]) {
    const cap = providerPoseControlCapabilities(provider);
    assert.equal(cap.directReferenceTryon, true);
    assert.equal(cap.controlNetPose, false);
    assert.equal(cap.depthControl, false);
    assert.equal(cap.poseStrengthControl, false);
  }
  const fashnCap = providerPoseControlCapabilities("fashn");
  assert.equal(fashnCap.directReferenceTryon, true);
  assert.equal(fashnCap.multiImageReference, false);
});

test("结构化姿势参考分析支持俯拍/抬臂出画/持包/背面/侧面，并准确检出页面设置冲突", () => {
  const highAngleParsed = parsePoseReferenceResult(
    {
      shotType: "全身",
      poseDescription: "高机位俯拍站立，画面右侧手臂向镜头抬起出画，画面左侧手提白色手提包",
      framingDescription: "上边缘在锁骨上方（头脸在画外），下边缘在双脚下方；近距离高机位俯拍，透视缩短明显",
      compositionDescription: "人物居中，木地板呈斜角透视",
      orientationEvidence: "胸口与前腰朝向镜头",
      limbPlacement:
        "双腿关系：双腿并拢直立；画面左起腿：垂直向下至左脚鞋尖；画面右起腿：垂直向下至右脚鞋尖；画面左起臂：自然下垂并手提白色手提包；画面右起臂：向上向镜头抬起，前臂与手部伸出画外",
      garmentSide: "front",
      cameraAngle: "high_angle",
      perspectiveForeshortening: "strong",
      visibleBodyRange: "锁骨以下至双脚，头脸在画外",
      outOfFrameParts: ["头部与面部", "画面右侧手腕与手部"],
      armStates: {
        screenLeft: "自然下垂，手提白色手提包",
        screenRight: "向镜头上方抬起，前臂与手部在画外",
      },
      propsAndContacts: ["画面左侧手提白色手提包"],
      subjectFrameSummary: "人物居中偏上，占画面高度约90%",
    },
    { requireScreenPlacement: true },
  );

  assert.equal(highAngleParsed.cameraAngle, "high_angle");
  assert.equal(highAngleParsed.perspectiveForeshortening, "strong");
  assert.deepEqual(highAngleParsed.outOfFrameParts, ["头部与面部", "画面右侧手腕与手部"]);
  assert.deepEqual(highAngleParsed.propsAndContacts, ["画面左侧手提白色手提包"]);
  assert.match(highAngleParsed.instruction, /高机位俯拍/);
  assert.match(highAngleParsed.instruction, /画外部位：头部与面部/);

  const conflicts = detectPoseSettingConflicts(highAngleParsed, { shotType: "全身", face: true });
  assert.equal(conflicts.length, 3);
  assert.ok(conflicts.some((item) => item.includes("露脸")));
  assert.ok(conflicts.some((item) => item.includes("全身")));
  assert.ok(conflicts.some((item) => item.includes("高机位俯拍")));

  const backParsed = parsePoseReferenceResult(
    {
      shotType: "全身",
      poseDescription: "背对镜头站立，右手轻扶包包",
      framingDescription: "上边缘在头顶上方，下边缘在脚底下方；平视全身",
      compositionDescription: "人物居中",
      orientationEvidence: "后背与后腰完全朝向镜头，看不到面部",
      limbPlacement:
        "双腿关系：双腿自然微开；画面左起腿：左腿直立承重；画面右起腿：右腿微曲；画面左起臂：自然垂放；画面右起臂：微曲手提包",
      garmentSide: "back",
      cameraAngle: "eye_level",
      perspectiveForeshortening: "minimal",
    },
    { requireScreenPlacement: true },
  );
  assert.equal(backParsed.garmentSide, "back");
  assert.equal(detectPoseSettingConflicts(backParsed, { shotType: "全身", face: false }).length, 0);
});

test("独立验收：高机位俯拍+抬臂出画参考图生成平视垂臂站姿时必须判 failed（不允许画质通过掩盖姿势失败）", () => {
  // 参考图：高机位俯拍，无头脸（头在画外），左臂（画面右侧）向上抬起伸出画外，上身宽大、下肢透视缩短
  const highAngleRef = makeSkeletonRecord(
    {
      left_shoulder: { x: 740, y: 180 },
      right_shoulder: { x: 310, y: 190 },
      left_elbow: { x: 890, y: 70 },
      left_wrist: { x: 1050, y: -40, outOfFrame: true },
      right_elbow: { x: 260, y: 470 },
      right_wrist: { x: 280, y: 740 },
      left_hip: { x: 640, y: 690 },
      right_hip: { x: 390, y: 700 },
      left_knee: { x: 590, y: 980 },
      right_knee: { x: 430, y: 985 },
      left_ankle: { x: 545, y: 1210 },
      right_ankle: { x: 465, y: 1215 },
    },
    { faceVisibleCount: 0, bbox: { x: 240, y: 0, w: 740, h: 1260 } },
  );

  // 失败成片：平视正面站姿，补出了头脸，左臂垂放并放到腰部，上身窄、双腿笔直拉长
  const flatStandingOutput = makeSkeletonRecord(
    {
      nose: { x: 500, y: 180 },
      left_eye: { x: 525, y: 160 },
      right_eye: { x: 475, y: 160 },
      left_shoulder: { x: 620, y: 270 },
      right_shoulder: { x: 380, y: 270 },
      left_elbow: { x: 680, y: 490 },
      left_wrist: { x: 550, y: 560 },
      right_elbow: { x: 350, y: 490 },
      right_wrist: { x: 340, y: 690 },
      left_hip: { x: 590, y: 560 },
      right_hip: { x: 410, y: 560 },
      left_knee: { x: 575, y: 930 },
      right_knee: { x: 425, y: 930 },
      left_ankle: { x: 560, y: 1320 },
      right_ankle: { x: 440, y: 1320 },
    },
    { faceVisibleCount: 30, bbox: { x: 330, y: 110, w: 360, h: 1230 } },
  );

  const verification = verifyPoseSkeletonMatch({
    targetRecord: highAngleRef,
    outputRecord: flatStandingOutput,
    referenceAnalysis: {
      cameraAngle: "high_angle",
      perspectiveForeshortening: "strong",
      outOfFrameParts: ["头部与面部", "左臂手部"],
    },
  });

  assert.equal(verification.status, "failed");
  assert.ok(verification.vetoReasons.some((r) => r.includes("左臂抬举方向错误")));
  assert.ok(verification.vetoReasons.some((r) => r.includes("参考图头脸在画外")));
  assert.ok(verification.vetoReasons.some((r) => r.includes("高机位俯拍透视被拉平")));

  // 视觉验收：cameraPerspective = different 同样强制判 failed
  const anatomyFailed = assessPoseAnatomy({
    legStance: { reference: "parallel", result: "parallel" },
    footHeight: { reference: "roughly_level", result: "roughly_level" },
    head: { reference: "头脸在画外", result: "露出下巴与颈部", verdict: "different" },
    torso: { reference: "正面略俯拍", result: "正面平视", verdict: "matched" },
    arms: { reference: "画面右臂向上抬起出画", result: "画面右臂垂放扶腰", verdict: "different" },
    legs: { reference: "并拢透视缩短", result: "笔直并排站立", verdict: "different" },
    feet: { reference: "双脚并拢朝前", result: "双脚并拢朝前", verdict: "matched" },
    cameraPerspective: { reference: "近距高机位俯拍强透视", result: "平视正面站姿无透视缩短", verdict: "different" },
  });
  assert.equal(anatomyFailed.status, "failed");
  assert.ok(anatomyFailed.issues.some((i) => i.includes("机位俯仰、透视或画外裁切")));

  // 极端俯拍证据不足时允许返回 needs_review（无法判断），不给假通过
  const anatomyUnclear = assessPoseAnatomy({
    legStance: { reference: "parallel", result: "parallel" },
    footHeight: { reference: "roughly_level", result: "roughly_level" },
    head: { reference: "头脸在画外", result: "头脸在画外", verdict: "out_of_frame" },
    torso: { reference: "俯拍正面", result: "俯拍正面", verdict: "matched" },
    arms: { reference: "右臂抬起出画", result: "右臂抬起出画", verdict: "matched" },
    legs: { reference: "并拢", result: "并拢", verdict: "matched" },
    feet: { reference: "并拢", result: "并拢", verdict: "matched" },
    cameraPerspective: { reference: "极端俯拍", result: "角度难以精确确认", verdict: "unclear" },
  });
  assert.equal(anatomyUnclear.status, "needs_review");
});

test("独立验收：高机位俯拍参考图与忠实保留俯拍/抬臂/无头裁切的输出应判 passed", () => {
  const highAngleRef = makeSkeletonRecord(
    {
      left_shoulder: { x: 740, y: 180 },
      right_shoulder: { x: 310, y: 190 },
      left_elbow: { x: 890, y: 70 },
      left_wrist: { x: 1050, y: -40, outOfFrame: true },
      right_elbow: { x: 260, y: 470 },
      right_wrist: { x: 280, y: 740 },
      left_hip: { x: 640, y: 690 },
      right_hip: { x: 390, y: 700 },
      left_knee: { x: 590, y: 980 },
      right_knee: { x: 430, y: 985 },
      left_ankle: { x: 545, y: 1210 },
      right_ankle: { x: 465, y: 1215 },
    },
    { faceVisibleCount: 0, bbox: { x: 240, y: 0, w: 740, h: 1260 } },
  );

  const faithfulOutput = makeSkeletonRecord(
    {
      left_shoulder: { x: 735, y: 185 },
      right_shoulder: { x: 315, y: 192 },
      left_elbow: { x: 885, y: 75 },
      left_wrist: { x: 1040, y: -35, outOfFrame: true },
      right_elbow: { x: 265, y: 472 },
      right_wrist: { x: 285, y: 738 },
      left_hip: { x: 638, y: 692 },
      right_hip: { x: 392, y: 702 },
      left_knee: { x: 588, y: 982 },
      right_knee: { x: 432, y: 986 },
      left_ankle: { x: 546, y: 1212 },
      right_ankle: { x: 466, y: 1216 },
    },
    { faceVisibleCount: 0, bbox: { x: 245, y: 0, w: 735, h: 1260 } },
  );

  const verification = verifyPoseSkeletonMatch({
    targetRecord: highAngleRef,
    outputRecord: faithfulOutput,
    referenceAnalysis: {
      cameraAngle: "high_angle",
      perspectiveForeshortening: "strong",
      outOfFrameParts: ["头部与面部", "左臂手部"],
    },
  });

  assert.equal(verification.status, "passed");
  assert.equal(verification.vetoReasons.length, 0);
});
