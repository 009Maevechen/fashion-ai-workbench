import { colorDistance, readableColorName } from "./color-palette";
import { sampleStripeColor } from "./stripe-color-sample";

type Box = { x: number; y: number; width: number; height: number };
type StripeRegion = { part: string; colorName: string; hex: string; confidence: number };
type Lab = [number, number, number];

const isStripe = (part: string) => /条纹|stripe/i.test(part);

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const rgbToHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => clamp255(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

function hexToRgb(hex: string): [number, number, number] {
  const clean = (hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [128, 128, 128];
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function linearize(c: number): number {
  const n = c / 255;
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

function labDist(a: Lab, b: Lab): number {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * 纯本地像素级条纹自动识别器：
 * 在单件服装框选区域内，找出“与衣身主色高对比、水平连续、且上下被衣身主色夹住”的条纹带像素，
 * 从而精准排除相邻衣服、衣架、背景与边缘混色，输出真实中位面料条纹 HEX 与中文色名。
 */
export function detectAutoStripeColorFromRegion(
  image: { data: Uint8Array; width: number; height: number; channels?: number },
  garmentBox: Box,
  bodyHex: string,
  regions: string[] = ["胸前条纹", "裤脚条纹"],
): { name: string; hex: string; regions: string[]; sampleCount: number } | undefined {
  const channels = image.channels || 4;
  if (channels < 3 || image.width < 8 || image.height < 8) return undefined;

  const gx = Math.max(0, Math.floor(garmentBox.x * image.width));
  const gy = Math.max(0, Math.floor(garmentBox.y * image.height));
  const gw = Math.min(image.width - gx, Math.max(4, Math.ceil(garmentBox.width * image.width)));
  const gh = Math.min(image.height - gy, Math.max(4, Math.ceil(garmentBox.height * image.height)));
  if (gw < 8 || gh < 16) return undefined;

  // 下采样到固定工作网格（最多 120x200），保证极速（< 8ms）且抗噪
  const sw = Math.min(gw, 120);
  const sh = Math.min(gh, 200);
  const gridR = new Uint8Array(sw * sh);
  const gridG = new Uint8Array(sw * sh);
  const gridB = new Uint8Array(sw * sh);
  const gridLab = new Array<Lab>(sw * sh);

  for (let y = 0; y < sh; y++) {
    const sy = gy + Math.min(gh - 1, Math.floor(((y + 0.5) * gh) / sh));
    for (let x = 0; x < sw; x++) {
      const sx = gx + Math.min(gw - 1, Math.floor(((x + 0.5) * gw) / sw));
      const off = (sy * image.width + sx) * channels;
      const idx = y * sw + x;
      const r = image.data[off];
      const g = image.data[off + 1];
      const b = image.data[off + 2];
      gridR[idx] = r;
      gridG[idx] = g;
      gridB[idx] = b;
      gridLab[idx] = rgbToLab(r, g, b);
    }
  }

  const [br, bg, bb] = hexToRgb(bodyHex);
  const bodyLab = rgbToLab(br, bg, bb);

  // 标记衣身主体像素（适应光照起伏）
  const isBody = new Uint8Array(sw * sh);
  let bodyCount = 0;
  for (let i = 0; i < sw * sh; i++) {
    if (labDist(gridLab[i], bodyLab) <= 22) {
      isBody[i] = 1;
      bodyCount += 1;
    }
  }
  // 若传入的 bodyHex 偏离图内实际光照，放宽一次以建立衣身掩码
  if (bodyCount < sw * sh * 0.12) {
    bodyCount = 0;
    for (let i = 0; i < sw * sh; i++) {
      if (labDist(gridLab[i], bodyLab) <= 32) {
        isBody[i] = 1;
        bodyCount += 1;
      }
    }
  }
  if (bodyCount < sw * sh * 0.08) return undefined;

  const yMin = Math.floor(sh * 0.12);
  const yMax = Math.ceil(sh * 0.98);
  const maxBandH = Math.max(4, Math.round(sh * 0.11));
  const minRunW = Math.max(3, Math.round(sw * 0.045));

  // 逐行扫描：找出与衣身主色高对比、水平连续、且在垂直方向被衣身主色夹住（或裤脚上方紧贴衣身）的条纹像素
  const candidates: Array<{ r: number; g: number; b: number; lab: Lab; weight: number }> = [];

  for (let y = yMin; y < yMax; y++) {
    const isHemZone = y >= sh * 0.78;
    let x = 0;
    while (x < sw) {
      const idx = y * sw + x;
      const dBody = labDist(gridLab[idx], bodyLab);
      if (dBody < 24) {
        x += 1;
        continue;
      }
      // 沿水平方向聚合色差接近的连续段
      const runStart = x;
      const seedLab = gridLab[idx];
      let runEnd = x;
      while (runEnd + 1 < sw) {
        const nextLab = gridLab[y * sw + (runEnd + 1)];
        if (labDist(nextLab, bodyLab) >= 22 && labDist(nextLab, seedLab) <= 18) {
          runEnd += 1;
        } else {
          break;
        }
      }
      const runLen = runEnd - runStart + 1;
      if (runLen >= minRunW) {
        // 统计这一段里有多少列满足“上下被衣身夹住”（裤脚区允许上方紧贴衣身）
        let sandwichedCols = 0;
        for (let cx = runStart; cx <= runEnd; cx++) {
          let hasBodyAbove = false;
          for (let dy = 1; dy <= maxBandH && y - dy >= 0; dy++) {
            if (isBody[(y - dy) * sw + cx]) {
              hasBodyAbove = true;
              break;
            }
          }
          if (!hasBodyAbove) continue;
          let hasBodyBelow = false;
          for (let dy = 1; dy <= maxBandH && y + dy < sh; dy++) {
            if (isBody[(y + dy) * sw + cx]) {
              hasBodyBelow = true;
              break;
            }
          }
          if (hasBodyBelow || isHemZone) {
            sandwichedCols += 1;
          }
        }
        if (sandwichedCols >= Math.max(2, Math.ceil(runLen * 0.55))) {
          // 跳过左右两端各 1 像素的抗锯齿过渡边，只采条纹内部纯净像素
          const innerStart = runLen >= 5 ? runStart + 1 : runStart;
          const innerEnd = runLen >= 5 ? runEnd - 1 : runEnd;
          // 胸前被上下同时夹住的条纹权重更高；且与衣身主色对比度越强，越优先胜过相邻衣物的阴影边缘
          const baseWeight = isHemZone ? 1 : 1.35;
          for (let cx = innerStart; cx <= innerEnd; cx++) {
            const pIdx = y * sw + cx;
            const contrastBoost = Math.min(2.8, Math.max(0.6, labDist(gridLab[pIdx], bodyLab) / 30));
            candidates.push({
              r: gridR[pIdx],
              g: gridG[pIdx],
              b: gridB[pIdx],
              lab: gridLab[pIdx],
              weight: baseWeight * contrastBoost,
            });
          }
        }
      }
      x = runEnd + 1;
    }
  }

  if (candidates.length < 12) return undefined;

  // 对候选条纹像素做 Lab 聚类（ΔE <= 16 归入同一簇），选总权重最大的主条纹簇
  const clusters: Array<{
    sumL: number;
    sumA: number;
    sumB: number;
    weight: number;
    items: typeof candidates;
  }> = [];

  for (const item of candidates) {
    let bestCluster: (typeof clusters)[number] | undefined;
    let bestDist = Infinity;
    for (const c of clusters) {
      const center: Lab = [c.sumL / c.weight, c.sumA / c.weight, c.sumB / c.weight];
      const d = labDist(item.lab, center);
      if (d <= 16 && d < bestDist) {
        bestDist = d;
        bestCluster = c;
      }
    }
    if (bestCluster) {
      bestCluster.sumL += item.lab[0] * item.weight;
      bestCluster.sumA += item.lab[1] * item.weight;
      bestCluster.sumB += item.lab[2] * item.weight;
      bestCluster.weight += item.weight;
      bestCluster.items.push(item);
    } else {
      clusters.push({
        sumL: item.lab[0] * item.weight,
        sumA: item.lab[1] * item.weight,
        sumB: item.lab[2] * item.weight,
        weight: item.weight,
        items: [item],
      });
    }
  }

  clusters.sort((a, b) => b.weight - a.weight);
  const best = clusters[0];
  if (!best || best.items.length < 10) return undefined;

  // 在主条纹簇中避开与衣身交界的抗锯齿混色边缘：
  // 深底浅条纹取偏亮核心（55%..88% 亮度分位），浅底深条纹取偏深核心（12%..45% 亮度分位），
  // 避免黑/深蓝边缘把白色细条纹拉灰，或白底边缘把黑色细条纹洗浅。
  const byLum = [...best.items].sort((a, b) => a.lab[0] - b.lab[0]);
  const clusterMeanL = best.sumL / Math.max(1e-6, best.weight);
  const [lowFrac, highFrac] =
    clusterMeanL > bodyLab[0] + 18
      ? [0.68, 0.95]
      : clusterMeanL < bodyLab[0] - 18
        ? [0.08, 0.38]
        : [0.25, 0.75];
  const q1 = Math.floor(byLum.length * lowFrac);
  const q3 = Math.max(q1 + 1, Math.ceil(byLum.length * highFrac));
  const mid = byLum.slice(q1, q3);

  const median = (arr: number[]) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const hex = rgbToHex(
    median(mid.map((p) => p.r)),
    median(mid.map((p) => p.g)),
    median(mid.map((p) => p.b)),
  );

  // 二次校验：采出的条纹色必须与衣身主色有明显差异
  if (colorDistance(hex, bodyHex) < 20) return undefined;

  return {
    name: readableColorName(hex, []),
    hex,
    regions: regions.length ? regions : ["胸前条纹", "裤脚条纹"],
    sampleCount: best.items.length,
  };
}

export function resolveAutoStripeColor(
  image: { data: Uint8Array; width: number; height: number },
  color: { hex: string; trimPart: string; trimHex: string; colorRegions: StripeRegion[]; boundingBox: Box; stripeSampleBoxes: Box[] },
) {
  const stripes = color.colorRegions.filter(({ part }) => isStripe(part));
  const hints = stripes.map(({ hex }) => hex).filter(Boolean);
  if (isStripe(color.trimPart) && color.trimHex) hints.unshift(color.trimHex);
  if (!hints.length || hints.some((hex) => colorDistance(hex, hints[0]) > 12)) return undefined;

  const garment = color.boundingBox;
  const samples: { hex: string; y: number; radius: number }[] = [];
  for (const box of color.stripeSampleBoxes) {
    const y = box.y + box.height / 2;
    if (box.x < garment.x || box.y < garment.y ||
        box.x + box.width > garment.x + garment.width ||
        box.y + box.height > garment.y + garment.height ||
        box.width > garment.width / 2 || box.height > garment.height / 5) continue;
    const radius = Math.max(box.height, .018);
    if (samples.some((previous) => Math.abs(y - previous.y) <= Math.max(radius, previous.radius))) continue;
    const left = Math.floor((box.x + box.width * .2) * image.width);
    const top = Math.floor((box.y + box.height * .2) * image.height);
    const width = Math.min(image.width - left, Math.round(box.width * .6 * image.width));
    const height = Math.min(image.height - top, Math.round(box.height * .6 * image.height));
    if (left < 0 || top < 0 || width < 2 || height < 2) continue;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const offset = ((top + row) * image.width + left) * 4;
      pixels.set(image.data.subarray(offset, offset + width * 4), row * width * 4);
    }
    const sample = sampleStripeColor(pixels, width, height);
    if (!sample || sample.count < width * height * .65 ||
        colorDistance(sample.hex, color.hex) < 14 || colorDistance(sample.hex, hints[0]) > 20) continue;
    samples.push({ hex: sample.hex, y, radius });
  }

  const matching = samples.map((first) =>
    samples.filter((other) => colorDistance(first.hex, other.hex) <= 8),
  ).sort((left, right) => right.length - left.length)[0];
  if (!matching || matching.length < 2 || matching.length <= samples.length / 2) return undefined;
  const distanceSum = (hex: string) => matching.reduce((sum, other) => sum + colorDistance(hex, other.hex), 0);
  const hex = matching.map((sample) => sample.hex).sort((a, b) => distanceSum(a) - distanceSum(b))[0];
  return { name: readableColorName(hex), hex, regions: [...new Set(stripes.map(({ part }) => part))] };
}
