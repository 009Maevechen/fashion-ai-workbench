/* eslint-disable @typescript-eslint/no-require-imports */
const { parentPort } = require("node:worker_threads");
const { createRequire } = require("node:module");
const path = require("node:path");
const fs = require("node:fs");

function loadRuntimeModule(name) {
  try {
    return require(name);
  } catch {
    const runtimePkg = path.join(__dirname, "desktop-runtime", "package.json");
    if (fs.existsSync(runtimePkg)) {
      return createRequire(runtimePkg)(name);
    }
    throw new Error(`无法加载本地推理依赖：${name}`);
  }
}

const sharp = loadRuntimeModule("sharp");
const ort = loadRuntimeModule("onnxruntime-node");

const YOLOX_SIZE = 640;
const POSE_W = 288;
const POSE_H = 384;
const SIMCC_SPLIT_RATIO = 2.0;
const MEAN_BGR = [123.675, 116.28, 103.53];
const STD_BGR = [58.395, 57.12, 57.375];

let cachedModelDir = "";
let detSession = null;
let poseSession = null;

async function ensureSessions(modelDir) {
  if (detSession && poseSession && cachedModelDir === modelDir) return;
  const detPath = path.join(modelDir, "yolox_l.onnx");
  const posePath = path.join(modelDir, "dw-ll_ucoco_384.onnx");
  if (!fs.existsSync(detPath) || !fs.existsSync(posePath)) {
    throw new Error(`缺少本地 DWPose ONNX 模型文件（需要 ${detPath} 与 ${posePath}）`);
  }
  const sessionOptions = {
    executionProviders: ["cpu"],
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
  };
  const [det, pose] = await Promise.all([
    ort.InferenceSession.create(detPath, sessionOptions),
    ort.InferenceSession.create(posePath, sessionOptions),
  ]);
  detSession = det;
  poseSession = pose;
  cachedModelDir = modelDir;
}

function iou(a, b) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  return inter / (areaA + areaB - inter + 1e-6);
}

function nms(boxes, iouThreshold) {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const kept = [];
  for (const candidate of sorted) {
    if (kept.every((existing) => iou(existing, candidate) <= iouThreshold)) {
      kept.push(candidate);
    }
  }
  return kept;
}

async function detectPersons(rotatedBuffer, width, height) {
  const ratio = Math.min(YOLOX_SIZE / width, YOLOX_SIZE / height);
  const resizedW = Math.max(1, Math.round(width * ratio));
  const resizedH = Math.max(1, Math.round(height * ratio));

  const { data } = await sharp(rotatedBuffer)
    .resize(resizedW, resizedH, { fit: "fill" })
    .extend({
      top: 0,
      left: 0,
      bottom: YOLOX_SIZE - resizedH,
      right: YOLOX_SIZE - resizedW,
      background: { r: 114, g: 114, b: 114 },
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const area = YOLOX_SIZE * YOLOX_SIZE;
  const input = new Float32Array(3 * area);
  // YOLOX expects BGR order in 0..255 float32 NCHW
  for (let i = 0; i < area; i++) {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];
    input[i] = b;
    input[area + i] = g;
    input[2 * area + i] = r;
  }

  const tensor = new ort.Tensor("float32", input, [1, 3, YOLOX_SIZE, YOLOX_SIZE]);
  const outputs = await detSession.run({ [detSession.inputNames[0]]: tensor });
  const raw = outputs[detSession.outputNames[0]].data;

  const strides = [8, 16, 32];
  const candidates = [];
  let rowIndex = 0;
  for (const stride of strides) {
    const grid = YOLOX_SIZE / stride;
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const offset = rowIndex * 85;
        rowIndex++;
        const objConf = raw[offset + 4];
        if (objConf < 0.15) continue;
        // COCO class 0 is person
        const personConf = objConf * raw[offset + 5];
        if (personConf < 0.3) continue;
        const cx = (raw[offset] + gx) * stride;
        const cy = (raw[offset + 1] + gy) * stride;
        const bw = Math.exp(raw[offset + 2]) * stride;
        const bh = Math.exp(raw[offset + 3]) * stride;
        const x1 = Math.max(0, (cx - bw / 2) / ratio);
        const y1 = Math.max(0, (cy - bh / 2) / ratio);
        const x2 = Math.min(width, (cx + bw / 2) / ratio);
        const y2 = Math.min(height, (cy + bh / 2) / ratio);
        if (x2 - x1 < 8 || y2 - y1 < 8) continue;
        candidates.push({ x1, y1, x2, y2, score: personConf });
      }
    }
  }
  return nms(candidates, 0.45);
}

function selectPrimaryPerson(boxes, width, height) {
  if (!boxes.length) return null;
  const imgCx = width / 2;
  const imgCy = height / 2;
  const imgArea = width * height;
  let best = boxes[0];
  let bestWeight = -1;
  for (const box of boxes) {
    const bw = box.x2 - box.x1;
    const bh = box.y2 - box.y1;
    const areaRatio = (bw * bh) / imgArea;
    const cx = (box.x1 + box.x2) / 2;
    const cy = (box.y1 + box.y2) / 2;
    const dist = Math.hypot((cx - imgCx) / width, (cy - imgCy) / height);
    const weight = areaRatio * (0.65 + 0.35 * box.score) * (1 - 0.3 * Math.min(1, dist));
    if (weight > bestWeight) {
      bestWeight = weight;
      best = box;
    }
  }
  return best;
}

async function estimatePoseForBox(rotatedBuffer, width, height, box) {
  const rawW = Math.max(1, box.x2 - box.x1);
  const rawH = Math.max(1, box.y2 - box.y1);
  const cx = (box.x1 + box.x2) / 2;
  const cy = (box.y1 + box.y2) / 2;
  let scaleW = rawW * 1.25;
  let scaleH = rawH * 1.25;
  const aspect = POSE_W / POSE_H;
  if (scaleW > scaleH * aspect) {
    scaleH = scaleW / aspect;
  } else {
    scaleW = scaleH * aspect;
  }

  const cropX1 = Math.floor(cx - scaleW / 2);
  const cropY1 = Math.floor(cy - scaleH / 2);
  const cropW = Math.max(1, Math.ceil(scaleW));
  const cropH = Math.max(1, Math.ceil(scaleH));

  const padLeft = Math.max(0, -cropX1);
  const padTop = Math.max(0, -cropY1);
  const padRight = Math.max(0, cropX1 + cropW - width);
  const padBottom = Math.max(0, cropY1 + cropH - height);

  const extractLeft = Math.max(0, cropX1);
  const extractTop = Math.max(0, cropY1);
  const extractWidth = Math.max(1, Math.min(width - extractLeft, cropW - padLeft));
  const extractHeight = Math.max(1, Math.min(height - extractTop, cropH - padTop));

  const extractedBuffer = await sharp(rotatedBuffer)
    .extract({
      left: extractLeft,
      top: extractTop,
      width: extractWidth,
      height: extractHeight,
    })
    .toBuffer();

  let padded = sharp(extractedBuffer);
  if (padLeft || padTop || padRight || padBottom) {
    padded = padded.extend({
      left: padLeft,
      top: padTop,
      right: padRight,
      bottom: padBottom,
      background: { r: 0, g: 0, b: 0 },
    });
  }
  const paddedBuffer = await padded.toBuffer();

  const { data } = await sharp(paddedBuffer)
    .resize(POSE_W, POSE_H, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const area = POSE_W * POSE_H;
  const input = new Float32Array(3 * area);
  // Official DWPose / MMPose RTMPose preprocessing: RGB normalized by ImageNet mean/std
  for (let i = 0; i < area; i++) {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];
    input[i] = (r - MEAN_BGR[0]) / STD_BGR[0];
    input[area + i] = (g - MEAN_BGR[1]) / STD_BGR[1];
    input[2 * area + i] = (b - MEAN_BGR[2]) / STD_BGR[2];
  }

  const tensor = new ort.Tensor("float32", input, [1, 3, POSE_H, POSE_W]);
  const outputs = await poseSession.run({ [poseSession.inputNames[0]]: tensor });
  const simccX = outputs.simcc_x || outputs[poseSession.outputNames[0]];
  const simccY = outputs.simcc_y || outputs[poseSession.outputNames[1]];
  const numJoints = simccX.dims[1];
  const binsX = simccX.dims[2];
  const binsY = simccY.dims[2];
  const dataX = simccX.data;
  const dataY = simccY.data;

  const keypoints = new Array(numJoints);
  for (let k = 0; k < numJoints; k++) {
    const offX = k * binsX;
    let maxX = -Infinity;
    let argX = 0;
    for (let j = 0; j < binsX; j++) {
      const v = dataX[offX + j];
      if (v > maxX) {
        maxX = v;
        argX = j;
      }
    }
    const offY = k * binsY;
    let maxY = -Infinity;
    let argY = 0;
    for (let j = 0; j < binsY; j++) {
      const v = dataY[offY + j];
      if (v > maxY) {
        maxY = v;
        argY = j;
      }
    }
    const localX = argX / SIMCC_SPLIT_RATIO;
    const localY = argY / SIMCC_SPLIT_RATIO;
    const origX = cropX1 + (localX / POSE_W) * cropW;
    const origY = cropY1 + (localY / POSE_H) * cropH;
    const score = Math.max(0, Math.min(1, 0.5 * (maxX + maxY)));
    keypoints[k] = { x: origX, y: origY, score };
  }
  return keypoints;
}

async function runInference({ imageBuffer, modelDir }) {
  const startedAt = Date.now();
  await ensureSessions(modelDir);

  const buffer = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer);
  const rotated = await sharp(buffer, { failOn: "error", animated: false })
    .rotate()
    .jpeg({ quality: 95 })
    .toBuffer({ resolveWithObject: true });

  const width = rotated.info.width;
  const height = rotated.info.height;
  const warnings = [];

  const boxes = await detectPersons(rotated.data, width, height);
  let primary = selectPrimaryPerson(boxes, width, height);
  let boxSource = "yolox";
  if (!primary) {
    warnings.push("YOLOX 未检测到明确人体边界框，已回退整图检测（结果仅供参考）");
    primary = { x1: 0, y1: 0, x2: width, y2: height, score: 0 };
    boxSource = "full_frame_fallback";
  }

  const rawKeypoints = await estimatePoseForBox(rotated.data, width, height, primary);
  const bodyStrongCount = rawKeypoints.slice(0, 17).filter((kp) => kp.score >= 0.35).length;
  const hasPerson = boxSource === "yolox" || bodyStrongCount >= 4;

  return {
    width,
    height,
    inferenceMs: Date.now() - startedAt,
    personCount: hasPerson ? Math.max(1, boxes.length) : 0,
    box: hasPerson
      ? {
          x: primary.x1,
          y: primary.y1,
          width: primary.x2 - primary.x1,
          height: primary.y2 - primary.y1,
          confidence: primary.score,
          source: boxSource,
        }
      : null,
    keypoints: hasPerson ? rawKeypoints : [],
    warnings: hasPerson ? warnings : [...warnings, "未检测到置信度达标的人体关键点"],
  };
}

if (parentPort) {
  parentPort.on("message", async (message) => {
    const { id, type, payload } = message || {};
    if (type !== "detect") return;
    try {
      const result = await runInference(payload);
      parentPort.postMessage({ id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

module.exports = { runInference };
