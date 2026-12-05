import sharp from "sharp";
import { z } from "zod";
import { MAX_INPUT_PIXELS, rotatedDimensions } from "./image-limits";

const point = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
export const buttonRegionsSchema = z.object({
  complete: z.literal(true),
  confidence: z.number().min(0.9).max(1),
  buttons: z.array(z.object({ polygon: z.array(point).min(3).max(32) })).max(40),
});
export type ButtonRegions = z.infer<typeof buttonRegionsSchema>;

export type ButtonCoordinateUnit = "normalized" | "normalized_1000" | "percent" | "pixels";
export type ButtonCoordinateContext = {
  /** 调用方明确要求的坐标协议；不能根据数值大小猜单位。 */
  coordinateUnit?: ButtonCoordinateUnit;
  /** 真正发送给模型的图片尺寸，不信任模型自报尺寸。 */
  imageSize?: { width: number; height: number };
  /** 局部图相对于原图的面积，用原图尺度判断选区是否过大。 */
  canvasFraction?: number;
};

/** 方舟结构化输出只约束类型；范围、完整性与真实像素仍由本机检查。 */
export const buttonLocationJsonSchema = {
  name: "visible_garment_buttons",
  schema: {
    type: "object", additionalProperties: false,
    properties: {
      coordinateUnit: { type: "string", enum: ["normalized_1000"] },
      complete: { type: "boolean" }, confidence: { type: "number" }, reason: { type: "string" },
      buttons: { type: "array", items: {
        type: "object", additionalProperties: false, required: ["polygon"],
        properties: { polygon: { type: "array", items: {
          type: "object", additionalProperties: false, required: ["x", "y"],
          properties: { x: { type: "number" }, y: { type: "number" } },
        } } },
      } },
    },
    required: ["coordinateUnit", "complete", "confidence", "reason", "buttons"],
  },
};

function normalizeButtonCoordinates(raw: unknown, context: ButtonCoordinateContext) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const payload = raw as Record<string, unknown>;
  const declared = payload.coordinateUnit ?? context.coordinateUnit ?? "normalized";
  const units: Record<string, ButtonCoordinateUnit> = {
    normalized: "normalized", "0-1": "normalized",
    normalized_1000: "normalized_1000", "0-1000": "normalized_1000",
    percent: "percent", "0-100": "percent", "%": "percent",
    pixels: "pixels", pixel: "pixels", px: "pixels",
  };
  const unit = typeof declared === "string" ? units[declared.toLowerCase()] : undefined;
  if (!unit) throw new Error("纽扣定位返回了无法识别的坐标单位，需要重新定位");
  let dx = unit === "normalized_1000" ? 1000 : unit === "percent" ? 100 : 1;
  let dy = dx;
  if (unit === "pixels") {
    const size = context.imageSize;
    if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0)
      throw new Error("纽扣定位使用像素坐标，但缺少实际输入图片尺寸，需要重新定位");
    dx = size.width; dy = size.height;
  }
  if (!Array.isArray(payload.buttons)) return raw;
  return { ...payload, buttons: payload.buttons.map(button => {
    if (!button || typeof button !== "object" || !Array.isArray(button.polygon)) return button;
    return { ...button, polygon: button.polygon.map((p: unknown) => {
      if (!p || typeof p !== "object") return p;
      const point = p as Record<string, unknown>;
      return { ...point, x: typeof point.x === "number" ? point.x / dx : point.x,
        y: typeof point.y === "number" ? point.y / dy : point.y };
    }) };
  }) };
}

export function validateButtonRegions(raw: unknown, context: ButtonCoordinateContext = {}): ButtonRegions {
  const result = buttonRegionsSchema.safeParse(normalizeButtonCoordinates(raw, context));
  if (!result.success) {
    const issues = result.error.issues;
    const indices = [...new Set(issues.filter(issue => issue.path[0] === "buttons" && typeof issue.path[1] === "number")
      .map(issue => Number(issue.path[1]) + 1))];
    const detail = issues.some(issue => issue.path[0] === "complete") ? "可见纽扣尚未全部可靠定位"
      : issues.some(issue => issue.path[0] === "confidence") ? "纽扣定位把握不足或返回值无效"
      : indices.length ? `第 ${indices.slice(0, 8).join("、")}${indices.length > 8 ? "等" : ""} 颗纽扣的轮廓坐标无效或超出图片范围`
      : "纽扣定位返回的数据格式不正确";
    throw new Error(`${detail}，需要重新定位；尚未提交图片生成`, { cause: result.error });
  }
  const parsed = result.data;
  const canvasFraction = context.canvasFraction ?? 1;
  const bounds: Array<{ left: number; top: number; right: number; bottom: number; area: number }> = [];
  let total = 0;
  for (const { polygon } of parsed.buttons) {
    const xs = polygon.map((p) => p.x), ys = polygon.map((p) => p.y);
    const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
    const w = right - left, h = bottom - top;
    const area = Math.abs(polygon.reduce((sum, p, i) => {
      const next = polygon[(i + 1) % polygon.length];
      return sum + p.x * next.y - next.x * p.y;
    }, 0)) / 2;
    if (area * canvasFraction < 0.000001 || w * h * canvasFraction > 0.02 || area < w * h * 0.2) throw new Error("纽扣选区范围不可靠，需要重新定位；尚未提交图片生成");
    if (bounds.some(previous => {
      const overlapWidth = Math.max(0, Math.min(right, previous.right) - Math.max(left, previous.left));
      const overlapHeight = Math.max(0, Math.min(bottom, previous.bottom) - Math.max(top, previous.top));
      return overlapWidth * overlapHeight > Math.min(w * h, previous.area) * .5;
    })) throw new Error("纽扣选区重复，无法确认每颗纽扣均已定位");
    bounds.push({ left, top, right, bottom, area: w * h });
    total += w * h * canvasFraction;
  }
  if (total > 0.06) throw new Error("纽扣选区覆盖过大，不能拿原图冒充复色结果");
  return parsed;
}

const image = (buffer: Buffer) => sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS });
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
type ButtonMatte = { left: number; top: number; width: number; height: number; pixels: Uint8Array };

const buttonRingDirections = Array.from({ length: 24 }, (_, index) => [
  Math.cos(index * Math.PI / 12),
  Math.sin(index * Math.PI / 12),
]);

/** 白扣和浅色面料的平均颜色可能相同，改用小范围内的闭合亮度边缘。 */
function whiteButtonMatte(
  data: Buffer,
  width: number,
  height: number,
  channels: number,
  polygon: ButtonRegions["buttons"][number]["polygon"],
): ButtonMatte | undefined {
  const xs = polygon.map(point => point.x * width);
  const ys = polygon.map(point => point.y * height);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2;
  const y = (Math.min(...ys) + Math.max(...ys)) / 2;
  const diameterX = Math.max(...xs) - Math.min(...xs);
  const diameterY = Math.max(...ys) - Math.min(...ys);
  // 在固定分析尺度中，模型给出的候选轮廓直径约为 20 像素。
  // 限制候选大小与中心位移，避免把邻近扣子或门襟接缝作为新轮廓。
  const scale = Math.sqrt(diameterX * diameterY) / 20;
  if (scale < .37 || scale > Math.min(width, height) * .003 ||
      diameterX / diameterY < .62 || diameterX / diameterY > 1.6) return;
  if (x - 25 * scale < 0 || x + 25 * scale >= width - 1 ||
      y - 25 * scale < 0 || y + 25 * scale >= height - 1) return;

  const light = (imageX: number, imageY: number) => {
    const left = Math.floor(imageX), top = Math.floor(imageY);
    const dx = imageX - left, dy = imageY - top;
    const pixel = (px: number, py: number) => {
      const k = (py * width + px) * channels;
      return data[k] * .2126 + data[k + 1] * .7152 + data[k + 2] * .0722;
    };
    return (pixel(left, top) * (1 - dx) + pixel(left + 1, top) * dx) * (1 - dy) +
      (pixel(left, top + 1) * (1 - dx) + pixel(left + 1, top + 1) * dx) * dy;
  };
  const edge = (cx: number, cy: number, radius: number, aspect: number, u: number, v: number) => {
    const px = x + (cx + u * radius) * scale;
    const py = y + (cy + v * radius * aspect) * scale;
    return Math.abs(light(px - u * 1.6 * scale, py - v * 1.6 * scale) -
      light(px + u * 1.6 * scale, py + v * 1.6 * scale));
  };
  const isLightNeutral = (u: number, v: number) => {
    const px = Math.round(x + u * scale), py = Math.round(y + v * scale);
    const k = (py * width + px) * channels;
    const a = data[k], b = data[k + 1], c = data[k + 2];
    return Math.min(a, b, c) >= 150 && Math.max(a, b, c) - Math.min(a, b, c) <= 32;
  };
  if (!isLightNeutral(0, 0) || buttonRingDirections.filter(([u, v]) => isLightNeutral(u * 14, v * 14)).length < 22) return;

  let best: { cx: number; cy: number; radius: number; aspect: number; score: number } | undefined;
  for (let cx = -3; cx <= 3; cx++) for (let cy = -3; cy <= 3; cy++) {
    for (let radius = 8; radius <= 12; radius += .5) for (const aspect of [.8, 1, 1.2]) {
      const quadrants = [0, 0, 0, 0];
      let sum = 0, separate = 0;
      for (const [index, [u, v]] of buttonRingDirections.entries()) {
        const difference = edge(cx, cy, radius, aspect, u, v);
        if (difference >= 4) quadrants[Math.floor(index / 6)]++;
        sum += Math.min(difference, 25);
        separate += Math.min(edge(cx, cy, radius * 1.4, aspect, u, v), 25);
      }
      const evidenceCount = quadrants.reduce((sum, value) => sum + value, 0);
      if (evidenceCount < 20 || quadrants.some(value => value < 4)) continue;
      const mean = sum / buttonRingDirections.length;
      const score = mean * evidenceCount / buttonRingDirections.length -
        separate / buttonRingDirections.length * .3 -
        Math.hypot(cx, cy) * .7 - Math.abs(radius - 10) * .8 - Math.abs(1 - aspect) * 4;
      if (mean >= 9 && score >= 6 && (!best || score > best.score))
        best = { cx, cy, radius, aspect, score };
    }
  }
  if (!best) return;
  const centerX = x + best.cx * scale, centerY = y + best.cy * scale;
  // 保守取轮廓内侧；不复制边缘外侧的原面料。
  const rx = best.radius * scale * .89, ry = rx * best.aspect;
  const left = Math.floor(centerX - rx), top = Math.floor(centerY - ry);
  const maskWidth = Math.ceil(centerX + rx) - left, maskHeight = Math.ceil(centerY + ry) - top;
  const pixels = new Uint8Array(maskWidth * maskHeight);
  for (let yy = 0; yy < maskHeight; yy++) for (let xx = 0; xx < maskWidth; xx++) {
    if (((left + xx + .5 - centerX) / rx) ** 2 + ((top + yy + .5 - centerY) / ry) ** 2 <= 1)
      pixels[yy * maskWidth + xx] = 255;
  }
  return { left, top, width: maskWidth, height: maskHeight, pixels };
}

/** 去掉连到纽扣边上的细缝线/针织纹；只用于找轮廓核心，不能扩大复制范围。 */
function buttonForegroundCore(foreground: Uint8Array, width: number, height: number, radius: number) {
  const offsets: Array<[number, number]> = [];
  for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++)
    if (Math.abs(x) + Math.abs(y) <= radius) offsets.push([x, y]);
  const eroded = new Uint8Array(foreground.length), opened = new Uint8Array(foreground.length);
  for (let y = radius; y < height - radius; y++) for (let x = radius; x < width - radius; x++) {
    const value = foreground[y * width + x];
    if (value && offsets.every(([dx, dy]) => foreground[(y + dy) * width + x + dx] === value)) eroded[y * width + x] = value;
  }
  for (let y = radius; y < height - radius; y++) for (let x = radius; x < width - radius; x++) {
    const value = eroded[y * width + x];
    if (value) for (const [dx, dy] of offsets) opened[(y + dy) * width + x + dx] = value;
  }
  return { opened, radius };
}

/** 坐标只用于找候选区域，不能直接成为复制原图的蒙版。 */
async function buttonMattes(source: Buffer, regions: ButtonRegions, width: number, height: number) {
  const checked = validateButtonRegions(regions);
  const { data, info } = await image(source).rotate().resize(width, height).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const mattes: ButtonMatte[] = [];
  for (const [index, { polygon: originalPolygon }] of checked.buttons.entries()) {
    const fail = () => new Error(`第 ${index + 1} 颗纽扣选区无法与周围面料可靠分离，可能定位偏移、包含皮肤或纽扣边缘不清晰；已停止纽扣像素贴回，请检查底图后重新定位`);
    const candidateMatte = (polygon: ButtonRegions["buttons"][number]["polygon"]): ButtonMatte => {
    const xs = polygon.map(p => p.x * width), ys = polygon.map(p => p.y * height);
    const x0 = Math.floor(Math.min(...xs)), y0 = Math.floor(Math.min(...ys));
    const x1 = Math.ceil(Math.max(...xs)), y1 = Math.ceil(Math.max(...ys));
    if ((x1 - x0) * (y1 - y0) > width * height * .02) throw fail();
    const margin = Math.max(3, Math.ceil(Math.max(x1 - x0, y1 - y0) * .6));
    const left = Math.max(0, x0 - margin), top = Math.max(0, y0 - margin);
    const w = Math.min(width, x1 + margin) - left, h = Math.min(height, y1 + margin) - top;
    if (x1 - x0 < 4 || y1 - y0 < 4 || w < 6 || h < 6) throw fail();
    const inside = (x: number, y: number) => {
      let hit = false;
      for (let a = 0, b = polygon.length - 1; a < polygon.length; b = a++) {
        if ((ys[a] > y) !== (ys[b] > y) && x < (xs[b] - xs[a]) * (y - ys[a]) / (ys[b] - ys[a]) + xs[a]) hit = !hit;
      }
      return hit;
    };
    const rgb = (x: number, y: number) => {
      const k = ((top + y) * width + left + x) * info.channels;
      return [data[k], data[k + 1], data[k + 2]];
    };
    // 用候选框外圈的中位色估计局部面料；对低对比或复杂底纹宁可交人工审核。
    const ring: number[][] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) ring.push(rgb(x, y));
    }
    const background = [0, 1, 2].map(c => median(ring.map(p => p[c])));
    const distance = (p: number[]) => Math.hypot(...p.map((v, c) => v - background[c]));
    const noise = ring.map(distance).sort((a, b) => a - b)[Math.floor(ring.length * .6)];
    const threshold = Math.max(35, noise + 18);
    const rawForeground = new Uint8Array(w * h), candidate = new Uint8Array(w * h);
    let candidateArea = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x;
      const color = rgb(x, y);
      rawForeground[k] = distance(color) > threshold
        ? color.reduce((sum, v, c) => sum + v - background[c], 0) >= 0 ? 1 : 2
        : 0;
      if (inside(left + x + .5, top + y + .5)) { candidate[k] = 1; candidateArea++; }
    }
    const { opened: foreground, radius } = buttonForegroundCore(rawForeground, w, h,
      Math.min(x1 - x0, y1 - y0) >= 12 ? 2 : 1);
    const seen = new Uint8Array(w * h);
    const cx = (x0 + x1) / 2 - left, cy = (y0 + y1) / 2 - top;
    let best: number[] = [];
    for (let start = 0; start < foreground.length; start++) {
      if (!foreground[start] || seen[start]) continue;
      const component = [start]; seen[start] = 1;
      let contained = 0, touchesEdge = false, central = false;
      for (let n = 0; n < component.length; n++) {
        const k = component[n], x = k % w, y = Math.floor(k / w);
        contained += candidate[k];
        touchesEdge ||= x === 0 || y === 0 || x === w - 1 || y === h - 1;
        central ||= Math.abs(x + .5 - cx) < (x1 - x0) * .25 && Math.abs(y + .5 - cy) < (y1 - y0) * .25;
        for (const next of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1]) {
          if (next < 0 || seen[next] || foreground[next] !== foreground[start]) continue;
          seen[next] = 1; component.push(next);
        }
      }
      if (!touchesEdge && central && contained / component.length >= .85 && contained >= candidateArea * .25 && component.length > best.length) best = component;
    }
    if (!best.length) throw fail();
    const pixels = new Uint8Array(w * h);
    for (const k of best) pixels[k] = 255;
    // 恢复核心附近仍有真实色差证据的边缘；不沿细线扩散，也不填满模型多边形。
    for (const k of best) {
      const x = k % w, y = Math.floor(k / w);
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > radius || x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
        const next = (y + dy) * w + x + dx;
        if (rawForeground[next] === foreground[k]) pixels[next] = 255;
      }
    }
    // 填充扣眼等内部孔洞；只填封闭轮廓，不把四边形内的布料一起贴回。
    const outside = new Uint8Array(w * h), queue: number[] = [];
    for (let k = 0; k < pixels.length; k++) if (!pixels[k] && (k % w === 0 || k % w === w - 1 || k < w || k >= w * (h - 1))) { outside[k] = 1; queue.push(k); }
    for (let n = 0; n < queue.length; n++) {
      const k = queue[n], x = k % w, y = Math.floor(k / w);
      for (const next of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1]) {
        if (next < 0 || pixels[next] || outside[next]) continue;
        outside[next] = 1; queue.push(next);
      }
    }
    for (let k = 0; k < pixels.length; k++) if (!outside[k]) pixels[k] = 255;
    return { left, top, width: w, height: h, pixels };
    };
    const xs = originalPolygon.map(p => p.x), ys = originalPolygon.map(p => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    let lastError: unknown, found = false;
    // 大模型轮廓偏紧时，只在同一中心附近有限扩展候选范围，再按真实像素找扣子。
    // 不移动到其他纽扣、不放宽像素证据、不把扩展后的多边形当复制蒙版。
    for (const scale of [1, 1.3, 1.6]) {
      const polygon = scale === 1 ? originalPolygon : originalPolygon.map(p => ({ x: cx + (p.x - cx) * scale, y: cy + (p.y - cy) * scale }));
      if (polygon.some(p => p.x < 0 || p.y < 0 || p.x > 1 || p.y > 1)) continue;
      try { mattes.push(candidateMatte(polygon)); found = true; break; }
      catch (error) { lastError = error; }
    }
    if (!found) {
      const matte = whiteButtonMatte(data, width, height, info.channels, originalPolygon);
      if (!matte) throw lastError || fail();
      mattes.push(matte);
    }
  }
  return mattes;
}

async function renderMattes(mattes: ButtonMatte[], width: number, height: number) {
  const layers = await Promise.all(mattes.map(async matte => ({
    left: matte.left, top: matte.top,
    input: await sharp(Buffer.from(matte.pixels), { raw: { width: matte.width, height: matte.height, channels: 1 } })
      .joinChannel(Buffer.from(matte.pixels), { raw: { width: matte.width, height: matte.height, channels: 1 } }).png().toBuffer(),
  })));
  return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(layers).png().toBuffer();
}

/** 透明区域允许编辑，只保护通过真实像素边缘验证的纽扣轮廓。 */
export async function buttonProtectionMask(source: Buffer, regions: ButtonRegions, width: number, height: number, alignedImage?: Buffer) {
  const originals = await buttonMattes(source, regions, width, height);
  if (alignedImage) {
    const results = await buttonMattes(alignedImage, regions, width, height);
    for (let i = 0; i < originals.length; i++) {
      const a = originals[i], b = results[i];
      let intersection = 0, aArea = 0, bArea = 0;
      for (const pixel of b.pixels) if (pixel) bArea++;
      for (let k = 0; k < a.pixels.length; k++) if (a.pixels[k]) {
        aArea++;
        const x = a.left + k % a.width - b.left, y = a.top + Math.floor(k / a.width) - b.top;
        if (x >= 0 && x < b.width && y >= 0 && y < b.height && b.pixels[y * b.width + x]) intersection++;
      }
      const union = aArea + bArea - intersection;
      if (!union || intersection / union < .8) throw new Error(`第 ${i + 1} 颗纽扣移位或轮廓改变，已停止应用原图纽扣蒙版；请使用原姿势底图重新复色`);
    }
  }
  return renderMattes(originals, width, height);
}

/** 只恢复底图的纽扣像素，面料及其余区域保留真实生成结果。QC仍核对移位/多画等错误。 */
export async function restoreOriginalButtons(source: Buffer, generated: Buffer, regions: ButtonRegions) {
  if (!regions.buttons.length) return generated;
  const [base, { width, height }] = await Promise.all([rotatedDimensions(source), rotatedDimensions(generated)]);
  if (Math.abs((base.width / base.height) / (width / height) - 1) > 0.005)
    throw new Error("结果构图比例改变，无法准确保护原始纽扣；请查看生成结果并重做");
  // 直接读取两张原始图片的轮廓，避免 JPEG 二次编码改变白扣边缘的亮度。
  const mask = await buttonProtectionMask(source, regions, width, height, generated);
  const protectedPixels = await image(source).rotate().resize(width, height).ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
  return image(generated).rotate().composite([{ input: protectedPixels, blend: "over" }]).png().toBuffer();
}
