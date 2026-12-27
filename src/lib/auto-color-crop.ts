import sharp from "sharp";

export type NormalizedCropRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type AutoColorCropCandidate = {
  id?: string;
  name?: string;
  hex: string;
};

export type AutoColorCropResult = {
  region: NormalizedCropRegion;
  sampledHex: string;
  matchedRatio: number;
};

type Lab = [number, number, number];

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

function normalizeHex(hex?: string): string | null {
  const cleaned = (hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return `#${cleaned.toUpperCase()}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = normalizeHex(hex) || "#808080";
  return [
    Number.parseInt(n.slice(1, 3), 16),
    Number.parseInt(n.slice(3, 5), 16),
    Number.parseInt(n.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) => clamp255(v).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

function linearize(channel: number): number {
  const n = channel / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function rgbToLab(r: number, g: number, b: number): Lab {
  const lr = linearize(r);
  const lg = linearize(g);
  const lb = linearize(b);
  const x = (lr * 0.4124564 + lg * 0.3575761 + lb * 0.1804375) / 0.95047;
  const y = lr * 0.2126729 + lg * 0.7151522 + lb * 0.072175;
  const z = (lr * 0.0193339 + lg * 0.119192 + lb * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function labDistance(a: Lab, b: Lab): number {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * 自动在颜色参考图（多色挂拍图或单色独立参考图）中定位指定色款的服装框选区域。
 * 纯本地像素 Lab 竞争评分，无需额外大模型调用，单款耗时 < 80ms。
 */
export async function detectAutoColorCropRegion(
  imageBuffer: Buffer,
  target: AutoColorCropCandidate,
  allVariants: AutoColorCropCandidate[] = [],
): Promise<AutoColorCropResult> {
  const targetHex = normalizeHex(target.hex) || "#808080";
  const [tr, tg, tb] = hexToRgb(targetHex);
  const targetLab = rgbToLab(tr, tg, tb);

  const otherLabs: Lab[] = allVariants
    .filter((v) => {
      if (target.id && v.id) return v.id !== target.id;
      const vh = normalizeHex(v.hex);
      return Boolean(vh && vh !== targetHex);
    })
    .map((v) => normalizeHex(v.hex))
    .filter((h): h is string => Boolean(h))
    .map((h) => {
      const [r, g, b] = hexToRgb(h);
      return rgbToLab(r, g, b);
    })
    // 排除与目标色几乎相同的重复候选，避免互相抵消
    .filter((lab) => labDistance(lab, targetLab) >= 8);

  const { data, info } = await sharp(imageBuffer)
    .rotate()
    .resize({ width: 220, height: 220, fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;

  if (width < 4 || height < 4 || channels < 3) {
    return {
      region: { x: 0.08, y: 0.05, width: 0.84, height: 0.9 },
      sampledHex: targetHex,
      matchedRatio: 0,
    };
  }

  const isMultiVariant = otherLabs.length >= 1;
  const pixelLabs = new Array<Lab>(width * height);
  for (let i = 0; i < width * height; i++) {
    const off = i * channels;
    pixelLabs[i] = rgbToLab(data[off], data[off + 1], data[off + 2]);
  }

  // 估算四角背景色（用于单件独立参考图去背景）
  const cornerCoords = [
    [1, 1],
    [width - 2, 1],
    [1, height - 2],
    [width - 2, height - 2],
  ];
  const cornerLabs = cornerCoords.map(([cx, cy]) => pixelLabs[cy * width + cx]);
  const bgLab: Lab = [
    median(cornerLabs.map((c) => c[0])),
    median(cornerLabs.map((c) => c[1])),
    median(cornerLabs.map((c) => c[2])),
  ];
  const targetLooksLikeBg = labDistance(targetLab, bgLab) < 15;

  const yBandStart = Math.floor(height * 0.08);
  const yBandEnd = Math.max(yBandStart + 1, Math.ceil(height * 0.94));
  const bandHeight = yBandEnd - yBandStart;

  // 计算每个像素对目标色款的归属得分
  const scoreGrid = new Float32Array(width * height);
  const strictMask = new Uint8Array(width * height);

  const computeScores = (maxDist: number, requireCompetitive: boolean) => {
    scoreGrid.fill(0);
    strictMask.fill(0);
    let hits = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const pLab = pixelLabs[idx];
        const dTarget = labDistance(pLab, targetLab);
        if (dTarget > maxDist) continue;

        // 单件图去纯色背景（如果目标色本身不接近背景色）
        if (!isMultiVariant && !targetLooksLikeBg && labDistance(pLab, bgLab) < 10) {
          continue;
        }

        let weight = Math.max(0, 1 - dTarget / (maxDist + 4));
        if (otherLabs.length > 0) {
          let minOther = Infinity;
          for (let k = 0; k < otherLabs.length; k++) {
            const d = labDistance(pLab, otherLabs[k]);
            if (d < minOther) minOther = d;
          }
          if (requireCompetitive && dTarget > minOther + 1.5) continue;
          if (dTarget < minOther) {
            const margin = Math.min(1.5, (minOther - dTarget) / 14);
            weight *= 1 + margin;
          } else {
            weight *= 0.25;
          }
        }

        scoreGrid[idx] = weight;
        if (dTarget <= maxDist * 0.78) {
          strictMask[idx] = 1;
          hits += 1;
        }
      }
    }
    return hits;
  };

  let hitCount = computeScores(26, isMultiVariant);
  if (hitCount < width * height * 0.008) {
    hitCount = computeScores(40, isMultiVariant);
  }
  if (hitCount < width * height * 0.004) {
    hitCount = computeScores(55, false);
  }

  // 1. 水平方向投影（列得分）
  const colRaw = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = yBandStart; y < yBandEnd; y++) {
      sum += scoreGrid[y * width + x];
    }
    colRaw[x] = sum / bandHeight;
  }

  const smoothRadius = Math.max(2, Math.round(width * 0.015));
  const colSmooth = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;
    for (let dx = -smoothRadius; dx <= smoothRadius; dx++) {
      const nx = x + dx;
      if (nx >= 0 && nx < width) {
        sum += colRaw[nx];
        count += 1;
      }
    }
    colSmooth[x] = sum / Math.max(1, count);
  }

  let peakX = Math.floor(width / 2);
  let peakScore = 0;
  for (let x = 0; x < width; x++) {
    if (colSmooth[x] > peakScore) {
      peakScore = colSmooth[x];
      peakX = x;
    }
  }

  // 若完全未匹配到足够像素，返回居中默认框
  if (peakScore < 0.01) {
    return {
      region: { x: 0.1, y: 0.06, width: 0.8, height: 0.88 },
      sampledHex: targetHex,
      matchedRatio: 0,
    };
  }

  // 从峰值向左右扩展连续高分区间
  const colThreshold = peakScore * 0.24;
  let x1 = peakX;
  let x2 = peakX;
  let gap = 0;
  const maxGap = Math.max(2, Math.round(width * 0.025));

  for (let x = peakX - 1; x >= 0; x--) {
    if (colSmooth[x] >= colThreshold) {
      x1 = x;
      gap = 0;
    } else {
      gap += 1;
      if (gap > maxGap) break;
    }
  }
  gap = 0;
  for (let x = peakX + 1; x < width; x++) {
    if (colSmooth[x] >= colThreshold) {
      x2 = x;
      gap = 0;
    } else {
      gap += 1;
      if (gap > maxGap) break;
    }
  }

  // 限制宽度范围：多色挂拍图避免把相邻色款框进去，同时保证单件服装完整
  const minWFrac = otherLabs.length >= 4 ? 0.12 : otherLabs.length >= 2 ? 0.16 : 0.28;
  const maxWFrac = otherLabs.length >= 4 ? 0.42 : otherLabs.length >= 2 ? 0.56 : 0.94;
  let normX1 = clamp01(x1 / width - 0.015);
  let normX2 = clamp01((x2 + 1) / width + 0.015);
  let normW = normX2 - normX1;

  if (normW < minWFrac) {
    const center = (normX1 + normX2) / 2;
    normX1 = clamp01(center - minWFrac / 2);
    normX2 = clamp01(normX1 + minWFrac);
    normX1 = clamp01(normX2 - minWFrac);
    normW = normX2 - normX1;
  } else if (normW > maxWFrac) {
    const peakFrac = peakX / width;
    normX1 = clamp01(peakFrac - maxWFrac / 2);
    normX2 = clamp01(normX1 + maxWFrac);
    normX1 = clamp01(normX2 - maxWFrac);
    normW = normX2 - normX1;
  }

  // 2. 在水平区间 [px1, px2] 内计算垂直范围，完整包裹领口与下摆/条纹
  const px1 = Math.max(0, Math.floor(normX1 * width));
  const px2 = Math.min(width - 1, Math.ceil(normX2 * width));
  const spanW = Math.max(1, px2 - px1 + 1);

  const rowScore = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = px1; x <= px2; x++) {
      sum += scoreGrid[y * width + x];
    }
    rowScore[y] = sum / spanW;
  }

  let peakRowScore = 0;
  for (let y = 0; y < height; y++) {
    if (rowScore[y] > peakRowScore) peakRowScore = rowScore[y];
  }

  const rowThreshold = Math.max(0.02, peakRowScore * 0.14);
  let y1 = Math.floor(height * 0.05);
  let y2 = Math.ceil(height * 0.95);
  let foundTop = false;
  for (let y = 0; y < height; y++) {
    if (rowScore[y] >= rowThreshold) {
      y1 = y;
      foundTop = true;
      break;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    if (rowScore[y] >= rowThreshold) {
      y2 = y;
      break;
    }
  }

  let normY1 = foundTop ? clamp01(y1 / height - 0.03) : 0.04;
  let normY2 = foundTop ? clamp01((y2 + 1) / height + 0.04) : 0.96;

  // 多色挂拍图往往上衣和裤脚有对比色条纹（不匹配主色），确保上下至少涵盖服装完整高度
  if (isMultiVariant && normY2 - normY1 < 0.72) {
    normY1 = Math.min(normY1, 0.06);
    normY2 = Math.max(normY2, 0.94);
  }
  if (normY2 - normY1 < 0.24) {
    const cy = (normY1 + normY2) / 2;
    normY1 = clamp01(cy - 0.25);
    normY2 = clamp01(normY1 + 0.5);
    normY1 = clamp01(normY2 - 0.5);
  }

  // 3. 在框内汲取真实中位面料色 HEX
  const py1 = Math.max(0, Math.floor(normY1 * height));
  const py2 = Math.min(height - 1, Math.ceil(normY2 * height));
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  let boxPixels = 0;
  for (let y = py1; y <= py2; y++) {
    for (let x = px1; x <= px2; x++) {
      boxPixels += 1;
      const idx = y * width + x;
      if (strictMask[idx]) {
        const off = idx * channels;
        rs.push(data[off]);
        gs.push(data[off + 1]);
        bs.push(data[off + 2]);
      }
    }
  }

  const sampledHex =
    rs.length >= 8 ? rgbToHex(median(rs), median(gs), median(bs)) : targetHex;

  return {
    region: {
      x: Number(normX1.toFixed(4)),
      y: Number(normY1.toFixed(4)),
      width: Number((normX2 - normX1).toFixed(4)),
      height: Number((normY2 - normY1).toFixed(4)),
    },
    sampledHex,
    matchedRatio: Number((rs.length / Math.max(1, boxPixels)).toFixed(4)),
  };
}
