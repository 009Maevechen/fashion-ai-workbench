import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { runtimeDataDir } from "../runtime-paths";
import { durableWriteJson } from "../durable-json";
import { localImage, saveOutput } from "./storage";
import { renderPoseMaps } from "./pose-map-renderer";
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
  type PoseKeypointSpec,
  type PosePersonSkeleton,
} from "../pose-skeleton";

type WorkerRawKeypoint = { x: number; y: number; score: number };
type WorkerResult = {
  width: number;
  height: number;
  inferenceMs: number;
  personCount: number;
  box: {
    x: number;
    y: number;
    width: number;
    height: number;
    confidence: number;
    source: "yolox" | "full_frame_fallback";
  } | null;
  keypoints: WorkerRawKeypoint[];
  warnings: string[];
};

const WORKER_IDLE_MS = 5 * 60 * 1000;

let activeWorker: Worker | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let requestCounter = 0;
const pendingRequests = new Map<
  number,
  { resolve: (value: WorkerResult) => void; reject: (error: Error) => void }
>();
const inFlightDetections = new Map<string, Promise<PoseDetectionRecord>>();

export function dwposeModelDir() {
  const configured = process.env.DWPOSE_MODEL_DIR?.trim();
  if (configured && path.isAbsolute(configured)) return configured;
  return path.join(runtimeDataDir(), "models", "dwpose");
}

export function dwposeModelStatus() {
  const dir = dwposeModelDir();
  const detPath = path.join(dir, "yolox_l.onnx");
  const posePath = path.join(dir, "dw-ll_ucoco_384.onnx");
  const detReady = fs.existsSync(detPath);
  const poseReady = fs.existsSync(posePath);
  return {
    ready: detReady && poseReady,
    modelDir: dir,
    detectorVersion: POSE_SKELETON_DETECTOR_VERSION,
    preprocessVersion: POSE_SKELETON_PREPROCESS_VERSION,
    files: {
      yolox: { path: detPath, ready: detReady },
      dwpose: { path: posePath, ready: poseReady },
    },
  };
}

function workerScriptPath() {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    path.join(process.cwd(), "scripts", "dwpose-worker.cjs"),
    path.resolve(__dirname, "../../../scripts/dwpose-worker.cjs"),
    resourcesPath ? path.join(resourcesPath, "dwpose-worker.cjs") : "",
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("找不到本地骨骼推理 Worker 脚本（scripts/dwpose-worker.cjs）");
  return found;
}

function scheduleWorkerIdleCleanup() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (pendingRequests.size === 0 && activeWorker) {
      void activeWorker.terminate();
      activeWorker = null;
    }
  }, WORKER_IDLE_MS);
  idleTimer.unref?.();
}

function getWorker(): Worker {
  if (activeWorker) {
    scheduleWorkerIdleCleanup();
    return activeWorker;
  }
  const worker = new Worker(workerScriptPath());
  worker.on("message", (msg: { id: number; ok: boolean; result?: WorkerResult; error?: string }) => {
    const entry = pendingRequests.get(msg.id);
    if (!entry) return;
    pendingRequests.delete(msg.id);
    scheduleWorkerIdleCleanup();
    if (msg.ok && msg.result) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error || "DWPose ONNX 推理失败"));
    }
  });
  worker.on("error", (error) => {
    for (const entry of pendingRequests.values()) {
      entry.reject(error instanceof Error ? error : new Error(String(error)));
    }
    pendingRequests.clear();
    if (activeWorker === worker) activeWorker = null;
  });
  worker.on("exit", (code) => {
    if (code !== 0) {
      for (const entry of pendingRequests.values()) {
        entry.reject(new Error(`DWPose 推理工作线程异常退出（code=${code}）`));
      }
      pendingRequests.clear();
    }
    if (activeWorker === worker) activeWorker = null;
  });
  activeWorker = worker;
  scheduleWorkerIdleCleanup();
  return worker;
}

function runWorkerDetect(imageBuffer: Buffer, modelDir: string): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    const id = ++requestCounter;
    pendingRequests.set(id, { resolve, reject });
    worker.postMessage({
      id,
      type: "detect",
      payload: { imageBuffer, modelDir },
    });
  });
}

function cacheDir() {
  return path.join(runtimeDataDir(), "pose-skeleton-cache");
}

function computeCacheKey(imageHash: string) {
  return crypto
    .createHash("sha256")
    .update(`${imageHash}:${POSE_SKELETON_DETECTOR_VERSION}:${POSE_SKELETON_PREPROCESS_VERSION}`)
    .digest("hex")
    .slice(0, 32);
}

function mapKeypoints(
  raw: WorkerRawKeypoint[],
  specs: readonly PoseKeypointSpec[],
  width: number,
  height: number,
): PoseKeypoint[] {
  return specs.map((spec) => {
    const point = raw[spec.index];
    const x = point ? Number(point.x.toFixed(2)) : 0;
    const y = point ? Number(point.y.toFixed(2)) : 0;
    const confidence = point ? Number(point.score.toFixed(4)) : 0;
    const status = classifyKeypointVisibility(x, y, width, height, confidence);
    return {
      index: spec.index,
      name: spec.name,
      label: spec.label,
      group: spec.group,
      anatomicalSide: spec.anatomicalSide,
      x,
      y,
      nx: Number((x / width).toFixed(5)),
      ny: Number((y / height).toFixed(5)),
      confidence,
      visibility: status.visibility,
      occluded: status.occluded,
      outOfFrame: status.outOfFrame,
      depth: "unknown",
    };
  });
}

async function readCachedDetection(
  cacheKey: string,
  sourceImage: string,
): Promise<PoseDetectionRecord | null> {
  const file = path.join(cacheDir(), `${cacheKey}.json`);
  try {
    const parsed = JSON.parse(await fsp.readFile(file, "utf8")) as PoseDetectionRecord;
    if (
      parsed.cacheKey !== cacheKey ||
      parsed.detectorVersion !== POSE_SKELETON_DETECTOR_VERSION ||
      parsed.preprocessVersion !== POSE_SKELETON_PREPROCESS_VERSION
    ) {
      return null;
    }
    // 验证关联的骨骼图是否仍然存在，避免缓存指向已删除文件
    if (parsed.poseMapImage) {
      await localImage(parsed.poseMapImage);
    }
    if (parsed.overlayImage) {
      await localImage(parsed.overlayImage);
    }
    return { ...parsed, sourceImage };
  } catch {
    return null;
  }
}

export async function detectPoseSkeleton(
  sourceImage: string,
  options: { force?: boolean } = {},
): Promise<PoseDetectionRecord> {
  const status = dwposeModelStatus();
  if (!status.ready) {
    throw new Error(
      `本地人体骨骼检测模型尚未就绪（缺少 ONNX 权重，目录：${status.modelDir}）`,
    );
  }
  const imageBuffer = await localImage(sourceImage);
  const imageHash = crypto.createHash("sha256").update(imageBuffer).digest("hex");
  const cacheKey = computeCacheKey(imageHash);

  if (!options.force) {
    const cached = await readCachedDetection(cacheKey, sourceImage);
    if (cached) return cached;
  }

  const inflightKey = `${cacheKey}:${options.force ? "force" : "cached"}`;
  const existing = inFlightDetections.get(inflightKey);
  if (existing) return existing;

  const task = (async (): Promise<PoseDetectionRecord> => {
    const raw = await runWorkerDetect(imageBuffer, status.modelDir);
    let primaryPerson: PosePersonSkeleton | null = null;
    let poseMapImage: string | undefined;
    let overlayImage: string | undefined;

    if (raw.personCount > 0 && raw.box && raw.keypoints.length >= 133) {
      const bodyKeypoints = mapKeypoints(raw.keypoints, COCO_BODY_AND_FOOT_SPECS, raw.width, raw.height);
      const leftHandKeypoints = mapKeypoints(raw.keypoints, COCO_LEFT_HAND_SPECS, raw.width, raw.height);
      const rightHandKeypoints = mapKeypoints(raw.keypoints, COCO_RIGHT_HAND_SPECS, raw.width, raw.height);
      const faceVisibleCount = raw.keypoints.slice(23, 91).filter((kp) => kp.score >= 0.35).length;

      primaryPerson = {
        bbox: {
          x: Number(raw.box.x.toFixed(1)),
          y: Number(raw.box.y.toFixed(1)),
          width: Number(raw.box.width.toFixed(1)),
          height: Number(raw.box.height.toFixed(1)),
          nx: Number((raw.box.x / raw.width).toFixed(5)),
          ny: Number((raw.box.y / raw.height).toFixed(5)),
          nw: Number((raw.box.width / raw.width).toFixed(5)),
          nh: Number((raw.box.height / raw.height).toFixed(5)),
          confidence: Number(raw.box.confidence.toFixed(4)),
          source: raw.box.source,
        },
        bodyKeypoints,
        leftHandKeypoints,
        rightHandKeypoints,
        faceVisibleCount,
        coverage: summarizePoseCoverage(bodyKeypoints, leftHandKeypoints, rightHandKeypoints),
      };

      const { poseMapBuffer, overlayBuffer } = await renderPoseMaps(
        imageBuffer,
        primaryPerson,
        raw.width,
        raw.height,
      );
      [poseMapImage, overlayImage] = await Promise.all([
        saveOutput("_pose_skeletons", "pose-maps", `${cacheKey}_posemap.png`, poseMapBuffer),
        saveOutput("_pose_skeletons", "pose-maps", `${cacheKey}_overlay.jpg`, overlayBuffer),
      ]);
    }

    const record: PoseDetectionRecord = {
      cacheKey,
      imageHash,
      sourceImage,
      detector: POSE_SKELETON_DETECTOR_ID,
      detectorVersion: POSE_SKELETON_DETECTOR_VERSION,
      preprocessVersion: POSE_SKELETON_PREPROCESS_VERSION,
      width: raw.width,
      height: raw.height,
      detectedAt: new Date().toISOString(),
      inferenceMs: raw.inferenceMs,
      personCount: raw.personCount,
      primaryPerson,
      poseMapImage,
      overlayImage,
      poseMapFormat: POSE_MAP_FORMAT,
      warnings: raw.warnings,
    };

    await fsp.mkdir(cacheDir(), { recursive: true });
    await durableWriteJson(path.join(cacheDir(), `${cacheKey}.json`), record);
    return record;
  })().finally(() => {
    inFlightDetections.delete(inflightKey);
  });

  inFlightDetections.set(inflightKey, task);
  return task;
}
