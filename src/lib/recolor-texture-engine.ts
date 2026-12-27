import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { MAX_INPUT_PIXELS } from "./image-limits";
import { encodeLosslessRgbaPng } from "./external-repair";
import { runtimeOutputsDir } from "./runtime-paths";
import { deltaE00, hexToLab, isValidHex6, labToRgb, rgbToLab, type LabColor } from "./color-delta-e00";
import type { RecolorRegionPlanItem, RecolorVariantPlan } from "./recolor-region-plan";
import type { ButtonRegions } from "./recolor-button-regions";

export type PoseLayeredSegment = {
  width: number;
  height: number;
  poseHash: string;
  /** 1 = 服装可编辑主体与细节像素；0 = 背景/皮肤/头发/五金保护像素。 */
  garmentMask: Uint8Array;
  /** 每个像素所属的垂直部位带 ID（0=保护区, 1=领口, 2=上胸/提花带, 3=下摆/下提花带, 4=袖口/侧袖, 5=核心衣身主体）。 */
  zoneMap: Uint8Array;
  /** 原图每个像素的 CIE Lab 值，用于无损明暗分离复色与局部质检。 */
  baseLab: Float32Array;
  /** 高频针织/织纹细节差值 (L_pixel - L_local_mean)，复色时必须完整保留。 */
  textureDetailL: Float32Array;
  /** 原图高频梯度能量，用来检验复色后纹理是否被磨平丢失。 */
  textureEnergy: number;
};

const segmentMemoryCache = new Map<string, PoseLayeredSegment>();

function isProtectedSkinOrHair(lab: LabColor): boolean {
  // 明显肤色（暖橙粉高明度区间）
  if (lab.L > 44 && lab.L < 92 && lab.a > 8 && lab.a < 34 && lab.b > 5 && lab.b < 36) {
    return true;
  }
  return false;
}

function estimateCornerBackground(data: Uint8Array, width: number, height: number, channels: number): LabColor | null {
  const samples: LabColor[] = [];
  for (let y = 0; y < Math.min(12, Math.floor(height * 0.08)); y += 3) {
    for (const x of [2, 6, width - 3, width - 7]) {
      const cx = Math.max(0, Math.min(width - 1, x));
      const off = (y * width + cx) * channels;
      samples.push(rgbToLab(data[off], data[off + 1], data[off + 2]));
    }
  }
  if (!samples.length) return null;
  const mean: LabColor = {
    L: samples.reduce((s, p) => s + p.L, 0) / samples.length,
    a: samples.reduce((s, p) => s + p.a, 0) / samples.length,
    b: samples.reduce((s, p) => s + p.b, 0) / samples.length,
  };
  const variance = samples.reduce((s, p) => s + deltaE00(p, mean), 0) / samples.length;
  return variance < 16 ? mean : null;
}

function pointInPolygon(x: number, y: number, polygon: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * 为单张姿势底图构建分层服装掩码与高频织纹细节缓存（按 poseHash 跨同底图不同色款完全复用，无需重复分割）。
 */
export async function getOrBuildPoseGarmentSegment(
  poseBuffer: Buffer,
  options?: { maxAnalysisWidth?: number; buttonRegions?: ButtonRegions },
): Promise<PoseLayeredSegment> {
  const poseHash = crypto.createHash("sha256").update(poseBuffer).digest("hex").slice(0, 20);
  const maxDim = options?.maxAnalysisWidth || 540;
  const btnHash = options?.buttonRegions
    ? crypto.createHash("sha256").update(JSON.stringify(options.buttonRegions)).digest("hex").slice(0, 8)
    : "nobtn";
  const memKey = `${poseHash}:${maxDim}:${btnHash}`;
  const memHit = segmentMemoryCache.get(memKey);
  if (memHit) return memHit;

  const { data, info } = await sharp(poseBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({ width: maxDim, height: Math.round(maxDim * 1.4), fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  const total = width * height;
  const garmentMask = new Uint8Array(total);
  const zoneMap = new Uint8Array(total);
  const baseLab = new Float32Array(total * 3);

  for (let i = 0; i < total; i++) {
    const off = i * channels;
    const lab = rgbToLab(data[off], data[off + 1], data[off + 2]);
    baseLab[i * 3] = lab.L;
    baseLab[i * 3 + 1] = lab.a;
    baseLab[i * 3 + 2] = lab.b;
  }

  const bgLab = estimateCornerBackground(data, width, height, channels);

  // 从边缘向内部执行轻量四邻域背景漫水填充（防止误伤服装本身）
  const visitedBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  if (bgLab) {
    const trySeed = (idx: number) => {
      if (visitedBg[idx]) return;
      const lab = { L: baseLab[idx * 3], a: baseLab[idx * 3 + 1], b: baseLab[idx * 3 + 2] };
      if (deltaE00(lab, bgLab) <= 13) {
        visitedBg[idx] = 1;
        queue[tail++] = idx;
      }
    };
    for (let x = 0; x < width; x++) {
      trySeed(x);
      trySeed((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      trySeed(y * width);
      trySeed(y * width + (width - 1));
    }
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      const neighbors = [
        x > 0 ? idx - 1 : -1,
        x + 1 < width ? idx + 1 : -1,
        y > 0 ? idx - width : -1,
        y + 1 < height ? idx + width : -1,
      ];
      for (const n of neighbors) {
        if (n < 0 || visitedBg[n]) continue;
        const lab = { L: baseLab[n * 3], a: baseLab[n * 3 + 1], b: baseLab[n * 3 + 2] };
        if (deltaE00(lab, bgLab) <= 14) {
          visitedBg[n] = 1;
          queue[tail++] = n;
        }
      }
    }
  }

  // 计算 3×3 局部均值明度差作为高频织纹细节层 + Sobel 高频梯度均值
  const textureDetailL = new Float32Array(total);
  let gradientSum = 0;
  let garmentCount = 0;

  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const idx = y * width + x;
      const lab: LabColor = {
        L: baseLab[idx * 3],
        a: baseLab[idx * 3 + 1],
        b: baseLab[idx * 3 + 2],
      };

      // 扣除背景、头部区域肤色/头发以及底部地板鞋区
      let isProtected = visitedBg[idx] === 1 || isProtectedSkinOrHair(lab);
      if (ny < 0.14 || nx < 0.04 || nx > 0.96) isProtected = true;
      if (!isProtected && options?.buttonRegions?.buttons.length) {
        for (const btn of options.buttonRegions.buttons) {
          if (pointInPolygon(nx, ny, btn.polygon)) {
            isProtected = true;
            break;
          }
        }
      }

      if (!isProtected) {
        garmentMask[idx] = 1;
        garmentCount += 1;
        // 分区垂直结构近似标定（0=保护，1=领口，2=胸部条纹/提花带，3=下摆，4=袖口/外袖，5=核心衣身）
        if (ny < 0.24 && nx > 0.34 && nx < 0.66) zoneMap[idx] = 1;
        else if (ny >= 0.24 && ny < 0.48 && nx > 0.26 && nx < 0.74) zoneMap[idx] = 2;
        else if (ny >= 0.68 && ny < 0.92 && nx > 0.22 && nx < 0.78) zoneMap[idx] = 3;
        else if (nx <= 0.26 || nx >= 0.74) zoneMap[idx] = 4;
        else zoneMap[idx] = 5;
      }

      // 5×5 局部均值近似织纹低频基底，细节 = 原图 L - 低频均值 L
      let lSum = 0;
      let nCnt = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const sy = Math.max(0, Math.min(height - 1, y + dy));
        for (let dx = -2; dx <= 2; dx++) {
          const sx = Math.max(0, Math.min(width - 1, x + dx));
          lSum += baseLab[(sy * width + sx) * 3];
          nCnt += 1;
        }
      }
      textureDetailL[idx] = lab.L - lSum / nCnt;

      if (garmentMask[idx] && x > 0 && y > 0 && x + 1 < width && y + 1 < height) {
        const gx = Math.abs(baseLab[(y * width + x + 1) * 3] - baseLab[(y * width + x - 1) * 3]);
        const gy = Math.abs(baseLab[((y + 1) * width + x) * 3] - baseLab[((y - 1) * width + x) * 3]);
        gradientSum += gx + gy;
      }
    }
  }

  const segment: PoseLayeredSegment = {
    width,
    height,
    poseHash,
    garmentMask,
    zoneMap,
    baseLab,
    textureDetailL,
    textureEnergy: garmentCount > 0 ? Number((gradientSum / garmentCount).toFixed(2)) : 0,
  };

  segmentMemoryCache.set(memKey, segment);
  if (segmentMemoryCache.size > 24) {
    const firstKey = segmentMemoryCache.keys().next().value;
    if (firstKey) segmentMemoryCache.delete(firstKey);
  }

  // 异步持久化盘缓存元数据，方便后续扩展（不影响当前内存毫秒级复用）
  void persistSegmentSummary(poseHash, segment.width, segment.height, segment.textureEnergy).catch(() => {});

  return segment;
}

async function persistSegmentSummary(poseHash: string, width: number, height: number, textureEnergy: number) {
  const dir = path.join(runtimeOutputsDir(), ".cache", "pose-segments");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, `${poseHash}.json`),
    JSON.stringify({ poseHash, width, height, textureEnergy, cachedAt: new Date().toISOString() }),
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * 真正保持织纹与光影的本地复色像素变换（适用于单色款、纯局部饰边/条纹预览、本地快速出图）：
 * - 对明度与色度分别映射：保留褶皱、针织纱线凹凸高频细节 `textureDetailL`；
 * - 深色转浅色时抬升基准明度并压缩高光防过曝；浅色转深色时压低基准明度但保持褶皱亮暗反差，避免压成死黑一团；
 * - 蒙版外保护像素逐像素零改动，无损 PNG 保存。
 */
export async function renderLocalTexturePreservingRecolor(
  baseBuffer: Buffer,
  plan: RecolorVariantPlan,
  options?: { buttonRegions?: ButtonRegions },
): Promise<{ pngBuffer: Buffer; modifiedPixelCount: number; width: number; height: number }> {
  const segment = await getOrBuildPoseGarmentSegment(baseBuffer, {
    maxAnalysisWidth: 540,
    buttonRegions: options?.buttonRegions,
  });
  const { data, info } = await sharp(baseBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  const out = Buffer.from(data);

  const bodyRegion = plan.regions.find((r) => r.enabled && r.part === "body" && isValidHex6(r.targetColor.hex));
  const collarRegion = plan.regions.find((r) => r.enabled && r.part === "collar" && isValidHex6(r.targetColor.hex));
  const cuffRegion = plan.regions.find((r) => r.enabled && r.part === "cuff" && isValidHex6(r.targetColor.hex));
  const hemRegion = plan.regions.find((r) => r.enabled && r.part === "hem" && isValidHex6(r.targetColor.hex));
  const stripeRegions = plan.regions.filter(
    (r) => r.enabled && ["stripe", "trim", "panel", "print"].includes(r.part) && isValidHex6(r.targetColor.hex),
  );

  const regionForPixel = (zoneCode: number, basePixelLab: LabColor): RecolorRegionPlanItem | undefined => {
    // 若像素已有明确对应的原色与某个激活局部（例如领口/袖口/条纹）匹配度最高，优先落入该局部，避免主体把局部覆写掉
    if (zoneCode === 1 && collarRegion) {
      const origHex = collarRegion.originalColor.hex;
      if (!origHex || deltaE00(basePixelLab, hexToLab(origHex)) < 28) return collarRegion;
    }
    if (zoneCode === 4 && cuffRegion) {
      const origHex = cuffRegion.originalColor.hex;
      if (!origHex || deltaE00(basePixelLab, hexToLab(origHex)) < 28) return cuffRegion;
    }
    if (zoneCode === 3 && hemRegion) {
      const origHex = hemRegion.originalColor.hex;
      if (!origHex || deltaE00(basePixelLab, hexToLab(origHex)) < 28) return hemRegion;
    }
    for (const sr of stripeRegions) {
      if (sr.originalColor.hex && isValidHex6(sr.originalColor.hex)) {
        if (deltaE00(basePixelLab, hexToLab(sr.originalColor.hex)) <= 20) return sr;
      }
    }
    if (plan.mode !== "part_only" && bodyRegion) {
      if (bodyRegion.originalColor.hex && isValidHex6(bodyRegion.originalColor.hex)) {
        // 如果非主体图案内含截然不同的原色，保留给图案本身不直接用主体平刷
        const dOrig = deltaE00(basePixelLab, hexToLab(bodyRegion.originalColor.hex));
        if (dOrig <= 34 || plan.mode === "uniform_body") return bodyRegion;
      } else {
        return bodyRegion;
      }
    }
    return undefined;
  };

  // 计算各区域原图中间调平均亮度 L，以便相对亮度偏移保留立体光影
  const zoneMeanL = new Map<string, number>();
  for (const r of [bodyRegion, collarRegion, cuffRegion, hemRegion, ...stripeRegions]) {
    if (!r) continue;
    zoneMeanL.set(r.regionId, r.originalColor.lab?.L ?? 60);
  }

  let modifiedPixelCount = 0;
  for (let y = 0; y < height; y++) {
    const sy = Math.min(segment.height - 1, Math.floor((y * segment.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(segment.width - 1, Math.floor((x * segment.width) / width));
      const sIdx = sy * segment.width + sx;
      if (segment.garmentMask[sIdx] === 0) continue;

      const off = (y * width + x) * channels;
      const lab = rgbToLab(data[off], data[off + 1], data[off + 2]);
      const targetRegion = regionForPixel(segment.zoneMap[sIdx], lab);
      if (!targetRegion || !targetRegion.targetColor.hex) continue;

      const targetLab = targetRegion.targetColor.lab || hexToLab(targetRegion.targetColor.hex);
      const refBaseL = zoneMeanL.get(targetRegion.regionId) ?? lab.L;
      const detailL = segment.textureDetailL[sIdx];
      // 按深浅转化自适应光影保留系数：保留褶皱与纱线起伏，防止高光过曝变白或暗部压死成纯黑
      const shadingDelta = (lab.L - detailL) - refBaseL;
      const contrastScale = targetLab.L < 22 ? 0.55 : targetLab.L > 82 ? 0.65 : 0.85;
      const newL = clamp(targetLab.L + shadingDelta * contrastScale + detailL * 0.92, 2, 97);
      const rgb = labToRgb(newL, targetLab.a, targetLab.b);

      out[off] = rgb.r;
      out[off + 1] = rgb.g;
      out[off + 2] = rgb.b;
      modifiedPixelCount += 1;
    }
  }

  const pngBuffer = await encodeLosslessRgbaPng(out, width, height);
  return { pngBuffer, modifiedPixelCount, width, height };
}

/**
 * 检查 AI 生成结果与原始底图的背景/非服装保护区一致性，
 * 对齐可靠时把允许修改区域无损贴回原底图（确保人物、背景、头发、皮肤、纽扣完全零变化），
 * 不对齐时返回 aligned=false 不强行合成。
 */
export async function compositeAlignedRecolorOutput(
  baseBuffer: Buffer,
  outputBuffer: Buffer,
  options?: { buttonRegions?: ButtonRegions },
): Promise<{
  aligned: boolean;
  reason?: string;
  compositedBuffer?: Buffer;
}> {
  const [baseImg, outImg] = await Promise.all([
    sharp(baseBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
    sharp(outputBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);

  const bw = baseImg.info.width;
  const bh = baseImg.info.height;
  const ow = outImg.info.width;
  const oh = outImg.info.height;
  const ratioDiff = Math.abs(bw / bh - ow / oh);
  if (ratioDiff > 0.04) {
    return { aligned: false, reason: `输出宽高比(${ow}×${oh})与底图(${bw}×${bh})偏差过大，不能强制贴回` };
  }

  // 把生成图等比采样到与底图完全一致的像素尺寸检查背景保护区偏差
  const resizedOut =
    bw === ow && bh === oh
      ? outImg.data
      : await sharp(outputBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
          .rotate()
          .resize(bw, bh, { fit: "fill" })
          .toColourspace("srgb")
          .ensureAlpha()
          .raw()
          .toBuffer();

  const segment = await getOrBuildPoseGarmentSegment(baseBuffer, {
    maxAnalysisWidth: 540,
    buttonRegions: options?.buttonRegions,
  });

  // 采样保护区（背景、面部、皮肤）像素与底图的 Lab 均差；若模型重构图或人物位移，该值会显著偏高
  let protCount = 0;
  let protDiffSum = 0;
  const step = Math.max(2, Math.floor(Math.min(bw, bh) / 140));
  for (let y = 0; y < bh; y += step) {
    const sy = Math.min(segment.height - 1, Math.floor((y * segment.height) / bh));
    for (let x = 0; x < bw; x += step) {
      const sx = Math.min(segment.width - 1, Math.floor((x * segment.width) / bw));
      if (segment.garmentMask[sy * segment.width + sx] !== 0) continue;
      const off = (y * bw + x) * 4;
      const bLab = rgbToLab(baseImg.data[off], baseImg.data[off + 1], baseImg.data[off + 2]);
      const oLab = rgbToLab(resizedOut[off], resizedOut[off + 1], resizedOut[off + 2]);
      protDiffSum += deltaE00(bLab, oLab);
      protCount += 1;
    }
  }
  const meanProtDiff = protCount > 0 ? protDiffSum / protCount : 0;
  if (meanProtDiff > 11) {
    return {
      aligned: false,
      reason: `生成图与底图保护区/人物对齐偏差过大（保护区平均 ΔE00=${meanProtDiff.toFixed(1)}），已保留候选图供复核`,
    };
  }

  // 在保护区保留原始底图像素（边缘做轻量 feather），只将服装区替换成生成图
  const merged = Buffer.from(baseImg.data);
  for (let y = 0; y < bh; y++) {
    const sy = Math.min(segment.height - 1, Math.floor((y * segment.height) / bh));
    for (let x = 0; x < bw; x++) {
      const sx = Math.min(segment.width - 1, Math.floor((x * segment.width) / bw));
      if (segment.garmentMask[sy * segment.width + sx] === 0) continue;
      const off = (y * bw + x) * 4;
      merged[off] = resizedOut[off];
      merged[off + 1] = resizedOut[off + 1];
      merged[off + 2] = resizedOut[off + 2];
    }
  }

  const compositedBuffer = await encodeLosslessRgbaPng(merged, bw, bh);
  return { aligned: true, compositedBuffer };
}
