import sharp from "sharp";
import type { BoundingBox } from "./db";
import {
  deltaE00,
  detectAmbiguousColorPair,
  hexToLab,
  isValidHex6,
  rgbToHex,
  rgbToLab,
  type DisambiguationCandidate,
  type LabColor,
} from "./color-delta-e00";
import { MAX_INPUT_PIXELS } from "./image-limits";
import type { RecolorSamplePoint } from "./recolor-region-plan";

export type DecodedSrgbImage = {
  data: Uint8Array;
  width: number;
  height: number;
  channels: number;
  originalWidth: number;
  originalHeight: number;
  cropBoxApplied?: BoundingBox;
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * 统一从原始图片解码：自动 EXIF 方向矫正 + ICC 转标准 sRGB。
 * 保留真实像素分辨率（仅超高图按 MAX_INPUT_PIXELS/2048 限制），绝不用缩略图或全局灰度世界白平衡。
 */
export async function decodeOriginalSrgbForSampling(
  buffer: Buffer,
  cropRegion?: BoundingBox,
): Promise<DecodedSrgbImage> {
  const basePipeline = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  const meta = await basePipeline.metadata();
  const originalWidth = meta.width || 0;
  const originalHeight = meta.height || 0;
  if (originalWidth < 4 || originalHeight < 4) {
    throw new Error("参考图片尺寸过小，无法提取有效颜色像素");
  }

  let extracted = basePipeline;
  let actualCropW = originalWidth;
  let actualCropH = originalHeight;
  if (cropRegion && cropRegion.width > 0.02 && cropRegion.height > 0.02) {
    const left = Math.max(0, Math.floor(cropRegion.x * originalWidth));
    const top = Math.max(0, Math.floor(cropRegion.y * originalHeight));
    actualCropW = Math.max(8, Math.min(originalWidth - left, Math.ceil(cropRegion.width * originalWidth)));
    actualCropH = Math.max(8, Math.min(originalHeight - top, Math.ceil(cropRegion.height * originalHeight)));
    extracted = extracted.extract({ left, top, width: actualCropW, height: actualCropH });
  }

  const { data, info } = await extracted
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    data,
    width: info.width,
    height: info.height,
    channels: info.channels,
    originalWidth: actualCropW,
    originalHeight: actualCropH,
    ...(cropRegion ? { cropBoxApplied: cropRegion } : {}),
  };
}

function isLikelySkinLab(lab: LabColor): boolean {
  return lab.L > 50 && lab.L < 91 && lab.a > 10 && lab.a < 32 && lab.b > 7 && lab.b < 34;
}

/**
 * 为参考图计算前景服装有效掩码（1 = 有效服装像素，0 = 背景/皮肤/相邻色款溢出/强反光/死黑阴影）。
 * 当裁剪框存在轻微重叠（如 ZM11829 黑色款左右混入相邻红衣或白衣）时，利用中心主色与相邻款锚点对比剔除边缘串色。
 */
export function buildReferenceForegroundMask(
  img: DecodedSrgbImage,
  options?: {
    hasSharedCropBorder?: boolean;
    adjacentVariantHexes?: string[];
  },
): Uint8Array {
  const { data, width, height, channels } = img;
  const total = width * height;
  const mask = new Uint8Array(total);
  mask.fill(1);

  // 1) 四角估算纯背景色（仅当四角较为一致时视作背景）
  const corners: LabColor[] = [];
  for (const [cx, cy] of [
    [1, 1],
    [width - 2, 1],
    [1, height - 2],
    [width - 2, height - 2],
  ]) {
    const off = (Math.max(0, cy) * width + Math.max(0, cx)) * channels;
    corners.push(rgbToLab(data[off], data[off + 1], data[off + 2]));
  }
  const avgCorner: LabColor = {
    L: corners.reduce((s, c) => s + c.L, 0) / 4,
    a: corners.reduce((s, c) => s + c.a, 0) / 4,
    b: corners.reduce((s, c) => s + c.b, 0) / 4,
  };
  const cornerConsistent = corners.every((c) => deltaE00(c, avgCorner) < 12);

  // 2) 计算裁图中心竖带（28%~72% 宽度）的主导颜色，用来排除左右边界混入的相邻衣服
  const adjacentLabs = (options?.adjacentVariantHexes || [])
    .filter((h) => isValidHex6(h))
    .map((h) => hexToLab(h));

  let centerLab: LabColor | undefined;
  if (options?.hasSharedCropBorder && adjacentLabs.length > 0) {
    let Lsum = 0;
    let asum = 0;
    let bsum = 0;
    let cnt = 0;
    const xMin = Math.floor(width * 0.3);
    const xMax = Math.ceil(width * 0.7);
    const yMin = Math.floor(height * 0.25);
    const yMax = Math.ceil(height * 0.75);
    for (let y = yMin; y < yMax; y += 2) {
      for (let x = xMin; x < xMax; x += 2) {
        const off = (y * width + x) * channels;
        const lab = rgbToLab(data[off], data[off + 1], data[off + 2]);
        if (isLikelySkinLab(lab) || lab.L > 96 || lab.L < 3) continue;
        if (cornerConsistent && deltaE00(lab, avgCorner) < 8) continue;
        Lsum += lab.L;
        asum += lab.a;
        bsum += lab.b;
        cnt += 1;
      }
    }
    if (cnt >= 10) {
      centerLab = { L: Lsum / cnt, a: asum / cnt, b: bsum / cnt };
    }
  }

  for (let y = 0; y < height; y++) {
    const ny = y / height;
    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const idx = y * width + x;
      const off = idx * channels;
      const lab = rgbToLab(data[off], data[off + 1], data[off + 2]);

      // 排除明显皮肤、极端过曝高光(L>97)、极死黑阴影(L<2)
      if (isLikelySkinLab(lab) || lab.L > 97 || lab.L < 2) {
        mask[idx] = 0;
        continue;
      }
      // 共享多色合照框选时：收缩 5% 外缘避免衣架/白墙/相邻袖子进入取样
      if (options?.hasSharedCropBorder && (nx < 0.05 || nx > 0.95 || ny < 0.03 || ny > 0.97)) {
        mask[idx] = 0;
        continue;
      }
      // 若边框外角落为明显白墙/浅灰背景，只在图像外缘 18% 内过滤背景（防止把白色图案中心也抹掉）
      if (
        cornerConsistent &&
        avgCorner.L > 82 &&
        Math.hypot(avgCorner.a, avgCorner.b) < 12 &&
        (nx < 0.14 || nx > 0.86 || ny < 0.08 || ny > 0.94) &&
        deltaE00(lab, avgCorner) < 9
      ) {
        mask[idx] = 0;
        continue;
      }
      // 裁框左右 22% 边缘区域：如果该像素明显属于相邻色款而不是中心目标衣身，剔除！
      if (centerLab && adjacentLabs.length > 0 && (nx < 0.22 || nx > 0.78)) {
        const dCenter = deltaE00(lab, centerLab);
        const minAdj = Math.min(...adjacentLabs.map((al) => deltaE00(lab, al)));
        if (minAdj + 6 < dCenter && dCenter > 22) {
          mask[idx] = 0;
        }
      }
    }
  }
  return mask;
}

export type SampleRegionResult = {
  hex?: string;
  lab?: LabColor;
  validPixelCount: number;
  clusterStdDev: number;
  samplePoints: RecolorSamplePoint[];
  ambiguous: boolean;
  ambiguousReason?: string;
  candidateSwatches?: [DisambiguationCandidate, DisambiguationCandidate];
};

/**
 * 在原图指定部位范围内执行多点中间调取样与离群点剔除：
 * - 对较大面料区域（主体、大条纹带）选取 3~7 个分散子区域取样；
 * - 对细条纹、小雪花/圣诞帽/驯鹿等局部图案紧贴有效中心区域取样，避免跨边缘污染；
 * - 先聚类去离群，再取最大稳定中间调簇质心，输出真实 sRGB HEX、Lab 及置信度量。
 */
export function sampleRegionFromDecodedImage(
  img: DecodedSrgbImage,
  mask: Uint8Array,
  options: {
    box?: BoundingBox;
    points?: Array<{ x: number; y: number }>;
    isNarrowOrMotif?: boolean;
    hintName?: string;
    expectedHintHex?: string;
  },
): SampleRegionResult {
  const { data, width, height, channels } = img;
  const box = options.box || { x: 0.15, y: 0.15, width: 0.7, height: 0.7 };
  const x0 = Math.max(0, Math.floor(clamp01(box.x) * width));
  const y0 = Math.max(0, Math.floor(clamp01(box.y) * height));
  const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil(clamp01(box.x + box.width) * width)));
  const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil(clamp01(box.y + box.height) * height)));

  const subBoxes: Array<{ lx: number; rx: number; ty: number; by: number; cx: number; cy: number }> = [];
  if (options.points?.length) {
    const r = Math.max(2, Math.round(Math.min(width, height) * (options.isNarrowOrMotif ? 0.012 : 0.022)));
    for (const pt of options.points.slice(0, 7)) {
      const px = Math.max(0, Math.min(width - 1, Math.round(clamp01(pt.x) * width)));
      const py = Math.max(0, Math.min(height - 1, Math.round(clamp01(pt.y) * height)));
      subBoxes.push({
        lx: Math.max(0, px - r),
        rx: Math.min(width, px + r + 1),
        ty: Math.max(0, py - r),
        by: Math.min(height, py + r + 1),
        cx: clamp01(pt.x),
        cy: clamp01(pt.y),
      });
    }
  } else {
    // 无预设点位时：较大区域按 5 个安全内缩锚点取样，窄/小部位直接采用内缩中心核
    const bw = x1 - x0;
    const bh = y1 - y0;
    const insetX = Math.floor(bw * (options.isNarrowOrMotif ? 0.15 : 0.12));
    const insetY = Math.floor(bh * (options.isNarrowOrMotif ? 0.15 : 0.12));
    const safeX0 = Math.min(x1 - 1, x0 + insetX);
    const safeX1 = Math.max(safeX0 + 1, x1 - insetX);
    const safeY0 = Math.min(y1 - 1, y0 + insetY);
    const safeY1 = Math.max(safeY0 + 1, y1 - insetY);
    if (options.isNarrowOrMotif || bw < 18 || bh < 18) {
      subBoxes.push({
        lx: safeX0,
        rx: safeX1,
        ty: safeY0,
        by: safeY1,
        cx: (safeX0 + safeX1) / (2 * width),
        cy: (safeY0 + safeY1) / (2 * height),
      });
    } else {
      const patchR = Math.max(3, Math.min(Math.floor((safeX1 - safeX0) / 5), Math.floor((safeY1 - safeY0) / 5)));
      const anchors = [
        [0.5, 0.5],
        [0.28, 0.3],
        [0.72, 0.3],
        [0.28, 0.7],
        [0.72, 0.7],
      ];
      for (const [ax, ay] of anchors) {
        const px = Math.round(safeX0 + (safeX1 - safeX0) * ax);
        const py = Math.round(safeY0 + (safeY1 - safeY0) * ay);
        subBoxes.push({
          lx: Math.max(safeX0, px - patchR),
          rx: Math.min(safeX1, px + patchR + 1),
          ty: Math.max(safeY0, py - patchR),
          by: Math.min(safeY1, py + patchR + 1),
          cx: px / width,
          cy: py / height,
        });
      }
    }
  }

  type PixelSample = { r: number; g: number; b: number; lab: LabColor; patchIdx: number };
  const samples: PixelSample[] = [];
  for (let pIdx = 0; pIdx < subBoxes.length; pIdx++) {
    const sb = subBoxes[pIdx];
    const step = (sb.rx - sb.lx) * (sb.by - sb.ty) > 400 ? 2 : 1;
    for (let y = sb.ty; y < sb.by; y += step) {
      for (let x = sb.lx; x < sb.rx; x += step) {
        const idx = y * width + x;
        if (mask[idx] === 0) continue;
        const off = idx * channels;
        const r = data[off];
        const g = data[off + 1];
        const b = data[off + 2];
        const lab = rgbToLab(r, g, b);
        samples.push({ r, g, b, lab, patchIdx: pIdx });
      }
    }
  }

  if (samples.length < 4) {
    return {
      validPixelCount: samples.length,
      clusterStdDev: 99,
      samplePoints: [],
      ambiguous: false,
    };
  }

  // Lab 空间分桶聚类（按每轴 ~10 单位量子化并合并 ΔE00 <= 8 的簇）
  const buckets = new Map<string, { r: number; g: number; b: number; L: number; a: number; bCh: number; count: number }>();
  for (const s of samples) {
    const key = `${Math.round(s.lab.L / 10)}|${Math.round(s.lab.a / 10)}|${Math.round(s.lab.b / 10)}`;
    const bucket = buckets.get(key) || { r: 0, g: 0, b: 0, L: 0, a: 0, bCh: 0, count: 0 };
    bucket.r += s.r;
    bucket.g += s.g;
    bucket.b += s.b;
    bucket.L += s.lab.L;
    bucket.a += s.lab.a;
    bucket.bCh += s.lab.b;
    bucket.count += 1;
    buckets.set(key, bucket);
  }

  const rawClusters = [...buckets.values()]
    .map((b) => ({
      r: b.r / b.count,
      g: b.g / b.count,
      b: b.b / b.count,
      lab: { L: b.L / b.count, a: b.a / b.count, b: b.bCh / b.count } as LabColor,
      count: b.count,
    }))
    .sort((a, b) => b.count - a.count);

  const merged: typeof rawClusters = [];
  for (const c of rawClusters) {
    const hit = merged.find((m) => deltaE00(m.lab, c.lab) <= 8);
    if (hit) {
      const tot = hit.count + c.count;
      hit.r = (hit.r * hit.count + c.r * c.count) / tot;
      hit.g = (hit.g * hit.count + c.g * c.count) / tot;
      hit.b = (hit.b * hit.count + c.b * c.count) / tot;
      hit.lab = rgbToLab(hit.r, hit.g, hit.b);
      hit.count = tot;
    } else {
      merged.push({ ...c });
    }
  }
  merged.sort((a, b) => b.count - a.count);

  // 如果存在明确非暗黑提示色，在比例接近的首两簇中选择更贴近可见非阴影中间调的簇
  let chosen = merged[0];
  if (
    merged.length >= 2 &&
    options.expectedHintHex &&
    isValidHex6(options.expectedHintHex) &&
    merged[1].count >= merged[0].count * 0.55
  ) {
    const hintLab = hexToLab(options.expectedHintHex);
    if (deltaE00(merged[1].lab, hintLab) + 6 < deltaE00(merged[0].lab, hintLab)) {
      chosen = merged[1];
    }
  }

  // 在主簇周边 ΔE00 <= 12 内精选中间调像素计算标准差与每个样点坐标颜色
  const inliers = samples.filter((s) => deltaE00(s.lab, chosen.lab) <= 12);
  const effective = inliers.length >= 4 ? inliers : samples;
  const meanR = effective.reduce((s, p) => s + p.r, 0) / effective.length;
  const meanG = effective.reduce((s, p) => s + p.g, 0) / effective.length;
  const meanB = effective.reduce((s, p) => s + p.b, 0) / effective.length;
  const centroidHex = rgbToHex(meanR, meanG, meanB);
  const centroidLab = rgbToLab(meanR, meanG, meanB);

  const sqDist = effective.reduce((s, p) => {
    const d = deltaE00(p.lab, centroidLab);
    return s + d * d;
  }, 0);
  const clusterStdDev = Number(Math.sqrt(sqDist / effective.length).toFixed(2));

  const samplePoints: RecolorSamplePoint[] = [];
  for (let pIdx = 0; pIdx < subBoxes.length; pIdx++) {
    const sb = subBoxes[pIdx];
    const pts = effective.filter((p) => p.patchIdx === pIdx);
    const group = pts.length ? pts : samples.filter((p) => p.patchIdx === pIdx);
    if (!group.length) continue;
    const pr = group.reduce((s, p) => s + p.r, 0) / group.length;
    const pg = group.reduce((s, p) => s + p.g, 0) / group.length;
    const pb = group.reduce((s, p) => s + p.b, 0) / group.length;
    samplePoints.push({
      x: Number(sb.cx.toFixed(4)),
      y: Number(sb.cy.toFixed(4)),
      hex: rgbToHex(pr, pg, pb),
    });
  }

  const disambig = detectAmbiguousColorPair(centroidHex, options.hintName);

  return {
    hex: centroidHex,
    lab: centroidLab,
    validPixelCount: effective.length,
    clusterStdDev,
    samplePoints: samplePoints.slice(0, 7),
    ambiguous: disambig.ambiguous,
    ambiguousReason: disambig.reason,
    candidateSwatches: disambig.candidates,
  };
}

/**
 * 界面“点击实拍吸取真实颜色”入口：从原图像素精准取点并剔除离群反光噪点。
 */
export async function samplePointFromOriginalImage(
  buffer: Buffer,
  point: { x: number; y: number },
  cropRegion?: BoundingBox,
): Promise<{
  hex: string;
  lab: LabColor;
  validPixelCount: number;
  ambiguous: boolean;
  ambiguousReason?: string;
  candidateSwatches?: [DisambiguationCandidate, DisambiguationCandidate];
}> {
  const decoded = await decodeOriginalSrgbForSampling(buffer, cropRegion);
  const mask = new Uint8Array(decoded.width * decoded.height).fill(1);
  const res = sampleRegionFromDecodedImage(decoded, mask, {
    points: [point],
    isNarrowOrMotif: true,
  });
  if (!res.hex || !res.lab) {
    throw new Error("点击位置没有可识别的有效颜色像素，请避开透明或纯边角再点选");
  }
  return {
    hex: res.hex,
    lab: res.lab,
    validPixelCount: res.validPixelCount,
    ambiguous: res.ambiguous,
    ambiguousReason: res.ambiguousReason,
    candidateSwatches: res.candidateSwatches,
  };
}
