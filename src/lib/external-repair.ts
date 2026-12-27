import sharp from "sharp";
import { MAX_INPUT_PIXELS } from "./image-limits";
import type {
  ExternalRepairAlignmentReport,
  ExternalRepairDimensionStatus,
  ExternalRepairPixelVerification,
} from "./external-repair-types";

export {
  EXTERNAL_REPAIR_TOOLS,
  buildExternalRepairInstruction,
  collectProjectProductCloseups,
  type ExternalRepairAlignmentReport,
  type ExternalRepairDimensionStatus,
  type ExternalRepairMaterialAsset,
  type ExternalRepairPixelVerification,
  type ExternalRepairTask,
  type ExternalRepairTaskStatus,
  type ExternalRepairTool,
} from "./external-repair-types";

const ALLOWED_IMPORT_FORMATS = new Set(["png", "jpeg", "webp"]);
const SAME_ASPECT_TOLERANCE = 0.015;

export type DecodedRgbaImage = {
  data: Buffer;
  width: number;
  height: number;
  format: string;
};

/**
 * 统一图片方向与色彩空间：所有底图、外部修复图及保存后的回读校验
 * 均经过完全相同的 .rotate().toColourspace("srgb").ensureAlpha() 管线。
 */
export async function normalizeImageToRgba(
  buffer: Buffer,
  label = "图片",
  options?: { allowedFormats?: Set<string> },
): Promise<DecodedRgbaImage> {
  if (!buffer || buffer.length < 16) {
    throw new Error(`${label}文件为空或已损坏，无法解码`);
  }
  let meta: sharp.Metadata;
  try {
    meta = await sharp(buffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    }).metadata();
  } catch {
    throw new Error(`${label}无法解码或文件已损坏，请检查图片完整性`);
  }
  const format = (meta.format || "").toLowerCase();
  if (!format || !meta.width || !meta.height) {
    throw new Error(`${label}缺少有效尺寸信息，无法解码`);
  }
  if (options?.allowedFormats && !options.allowedFormats.has(format)) {
    throw new Error(
      `${label}格式不支持（当前为 ${format.toUpperCase()}），仅支持 PNG、JPG、WebP`,
    );
  }
  try {
    const { data, info } = await sharp(buffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .rotate()
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height || info.channels !== 4) {
      throw new Error(`${label}像素通道异常`);
    }
    return {
      data,
      width: info.width,
      height: info.height,
      format,
    };
  } catch (error) {
    if (error instanceof Error && error.message.includes("像素通道异常")) {
      throw error;
    }
    throw new Error(`${label}解码失败或文件已损坏，请重新导出后再试`);
  }
}

export async function encodeLosslessRgbaPng(
  rgba: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  return sharp(rgba, {
    raw: { width, height, channels: 4 },
  })
    .toColourspace("srgb")
    .png({
      compressionLevel: 9,
      palette: false,
      adaptiveFiltering: true,
    })
    .toBuffer();
}

export async function normalizeCleanBasePng(baseBuffer: Buffer): Promise<{
  pngBuffer: Buffer;
  width: number;
  height: number;
  rgba: Buffer;
}> {
  const decoded = await normalizeImageToRgba(baseBuffer, "底图");
  const pngBuffer = await encodeLosslessRgbaPng(
    decoded.data,
    decoded.width,
    decoded.height,
  );
  return {
    pngBuffer,
    width: decoded.width,
    height: decoded.height,
    rgba: decoded.data,
  };
}

/**
 * 校验并规范化用户蒙版 PNG：
 * - 必须是有效 PNG
 * - 尺寸必须与规范化方向后的底图完全一致（禁止静默拉伸）
 * - 必须包含至少 1 个选中像素（alpha > 0）
 */
export async function normalizeAndValidateMask(
  maskBuffer: Buffer,
  expectedWidth: number,
  expectedHeight: number,
): Promise<{
  maskPngBuffer: Buffer;
  binaryMask: Uint8Array;
  editedPixelCount: number;
  width: number;
  height: number;
}> {
  const decoded = await normalizeImageToRgba(maskBuffer, "选区蒙版", {
    allowedFormats: new Set(["png"]),
  });
  if (decoded.width !== expectedWidth || decoded.height !== expectedHeight) {
    throw new Error(
      `蒙版尺寸（${decoded.width}×${decoded.height}）与底图尺寸（${expectedWidth}×${expectedHeight}）不一致，请重新在画板上圈选`,
    );
  }
  const pixelCount = expectedWidth * expectedHeight;
  const binaryMask = new Uint8Array(pixelCount);
  const cleanRgba = Buffer.alloc(pixelCount * 4);
  let editedPixelCount = 0;
  for (let i = 0; i < pixelCount; i++) {
    const alpha = decoded.data[i * 4 + 3];
    if (alpha > 0) {
      binaryMask[i] = 1;
      editedPixelCount++;
      cleanRgba[i * 4] = 255;
      cleanRgba[i * 4 + 1] = 255;
      cleanRgba[i * 4 + 2] = 255;
      cleanRgba[i * 4 + 3] = 255;
    }
  }
  if (editedPixelCount === 0) {
    throw new Error("选区蒙版为空，请先在图片上圈选需要修改的区域");
  }
  const maskPngBuffer = await encodeLosslessRgbaPng(
    cleanRgba,
    expectedWidth,
    expectedHeight,
  );
  return {
    maskPngBuffer,
    binaryMask,
    editedPixelCount,
    width: expectedWidth,
    height: expectedHeight,
  };
}

/**
 * 生成与干净底图分离的标注预览 PNG：
 * 蒙版内叠加半透明红色填充 + 清晰红色边界轮廓，便于外部 AI 明确识别修改区域。
 */
export async function generateAnnotatedPreview(
  baseBuffer: Buffer,
  maskBuffer: Buffer,
): Promise<Buffer> {
  const base = await normalizeImageToRgba(baseBuffer, "底图");
  const { binaryMask } = await normalizeAndValidateMask(
    maskBuffer,
    base.width,
    base.height,
  );
  const { width, height } = base;
  const out = Buffer.from(base.data);
  const borderThickness = Math.max(2, Math.round(Math.min(width, height) / 360));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!binaryMask[idx]) continue;

      let isBorder = false;
      for (let dy = -borderThickness; dy <= borderThickness && !isBorder; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) {
          isBorder = true;
          break;
        }
        for (let dx = -borderThickness; dx <= borderThickness; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || !binaryMask[ny * width + nx]) {
            isBorder = true;
            break;
          }
        }
      }

      const offset = idx * 4;
      if (isBorder) {
        // 醒目红色边框
        out[offset] = 232;
        out[offset + 1] = 44;
        out[offset + 2] = 44;
        out[offset + 3] = 255;
      } else {
        // 柔和半透明红底，保留原图纹理可见
        const alpha = 0.28;
        out[offset] = Math.round(out[offset] * (1 - alpha) + 232 * alpha);
        out[offset + 1] = Math.round(out[offset + 1] * (1 - alpha) + 52 * alpha);
        out[offset + 2] = Math.round(out[offset + 2] * (1 - alpha) + 52 * alpha);
        out[offset + 3] = 255;
      }
    }
  }

  return encodeLosslessRgbaPng(out, width, height);
}

function computeSobelMagnitude(
  rgba: Buffer,
  width: number,
  height: number,
): Float32Array {
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    gray[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
  }
  const mag = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const tl = gray[(y - 1) * width + (x - 1)];
      const t = gray[(y - 1) * width + x];
      const tr = gray[(y - 1) * width + (x + 1)];
      const l = gray[y * width + (x - 1)];
      const r = gray[y * width + (x + 1)];
      const bl = gray[(y + 1) * width + (x - 1)];
      const b = gray[(y + 1) * width + x];
      const br = gray[(y + 1) * width + (x + 1)];
      const gx = -tl + tr - 2 * l + 2 * r - bl + br;
      const gy = -tl - 2 * t - tr + bl + 2 * b + br;
      mag[y * width + x] = Math.hypot(gx, gy);
    }
  }
  return mag;
}

function edgeCorrelationAtShift(
  baseEdge: Float32Array,
  extEdge: Float32Array,
  mask: Uint8Array,
  width: number,
  height: number,
  dx: number,
  dy: number,
): number {
  let sumA = 0;
  let sumB = 0;
  let count = 0;
  const startY = Math.max(1, 1 - dy);
  const endY = Math.min(height - 1, height - 1 - dy);
  const startX = Math.max(1, 1 - dx);
  const endX = Math.min(width - 1, width - 1 - dx);

  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const idx = y * width + x;
      if (mask[idx]) continue;
      sumA += baseEdge[idx];
      sumB += extEdge[(y + dy) * width + (x + dx)];
      count++;
    }
  }
  if (count < 32) return 1;
  const meanA = sumA / count;
  const meanB = sumB / count;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const idx = y * width + x;
      if (mask[idx]) continue;
      const a = baseEdge[idx] - meanA;
      const b = extEdge[(y + dy) * width + (x + dx)] - meanB;
      num += a * b;
      denA += a * a;
      denB += b * b;
    }
  }
  if (denA < 1e-6 || denB < 1e-6) return 1;
  return num / Math.sqrt(denA * denB);
}

/**
 * 导回外部修复图前的完整性、尺寸、宽高比与位置对齐检查。
 */
export async function inspectExternalRepairImport(input: {
  baseBuffer: Buffer;
  maskBuffer: Buffer;
  externalBuffer: Buffer;
}): Promise<ExternalRepairAlignmentReport> {
  const base = await normalizeImageToRgba(input.baseBuffer, "底图");
  await normalizeAndValidateMask(input.maskBuffer, base.width, base.height);
  const external = await normalizeImageToRgba(
    input.externalBuffer,
    "导入的外部修复图",
    { allowedFormats: ALLOWED_IMPORT_FORMATS },
  );

  const baseAspectRatio = base.width / base.height;
  const externalAspectRatio = external.width / external.height;
  const aspectRatioDiff =
    Math.abs(externalAspectRatio - baseAspectRatio) / baseAspectRatio;

  let dimensionStatus: ExternalRepairDimensionStatus;
  if (external.width === base.width && external.height === base.height) {
    dimensionStatus = "exact";
  } else if (aspectRatioDiff <= SAME_ASPECT_TOLERANCE) {
    dimensionStatus = "same_aspect_scaled";
  } else {
    dimensionStatus = "aspect_mismatch";
  }

  const warnings: string[] = [];
  let blockingReason: string | undefined;

  if (dimensionStatus === "aspect_mismatch") {
    blockingReason = `导入图宽高比与原图不一致（原图 ${base.width}×${base.height}，导入图 ${external.width}×${external.height}，比例偏差 ${(aspectRatioDiff * 100).toFixed(1)}%）。系统禁止静默拉伸或裁切，请在外部工具重新导出与原图同画幅的图片。`;
    warnings.push(blockingReason);
  } else if (dimensionStatus === "same_aspect_scaled") {
    warnings.push(
      `导入图与原图同画幅但分辨率不同（原图 ${base.width}×${base.height}，导入图 ${external.width}×${external.height}）。请先在叠加预览中核对对齐，确认后再按原图尺寸等比缩放合成。`,
    );
  }

  // 在降采样诊断网格上检查蒙版外位置对齐与裁切偏移
  const diagMax = 256;
  const scale = Math.min(1, diagMax / Math.max(base.width, base.height));
  const diagW = Math.max(32, Math.round(base.width * scale));
  const diagH = Math.max(32, Math.round(base.height * scale));

  const [baseDiag, extDiag, maskDiag] = await Promise.all([
    sharp(base.data, {
      raw: { width: base.width, height: base.height, channels: 4 },
    })
      .resize({ width: diagW, height: diagH, fit: "fill" })
      .raw()
      .toBuffer(),
    sharp(external.data, {
      raw: { width: external.width, height: external.height, channels: 4 },
    })
      .resize({ width: diagW, height: diagH, fit: "fill" })
      .raw()
      .toBuffer(),
    sharp(input.maskBuffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .resize({ width: diagW, height: diagH, fit: "fill", kernel: "nearest" })
      .ensureAlpha()
      .raw()
      .toBuffer(),
  ]);

  const diagMask = new Uint8Array(diagW * diagH);
  let outsideCount = 0;
  let totalDelta = 0;
  let changedCount = 0;
  for (let i = 0; i < diagW * diagH; i++) {
    if (maskDiag[i * 4 + 3] > 0) {
      diagMask[i] = 1;
      continue;
    }
    outsideCount++;
    const o = i * 4;
    const d =
      (Math.abs(baseDiag[o] - extDiag[o]) +
        Math.abs(baseDiag[o + 1] - extDiag[o + 1]) +
        Math.abs(baseDiag[o + 2] - extDiag[o + 2])) /
      3;
    totalDelta += d;
    if (d > 18) changedCount++;
  }
  const outsideMeanDelta = outsideCount ? totalDelta / outsideCount : 0;
  const outsideChangedRatio = outsideCount ? changedCount / outsideCount : 0;

  const baseEdge = computeSobelMagnitude(baseDiag, diagW, diagH);
  const extEdge = computeSobelMagnitude(extDiag, diagW, diagH);
  const zeroCorr = edgeCorrelationAtShift(
    baseEdge,
    extEdge,
    diagMask,
    diagW,
    diagH,
    0,
    0,
  );

  let bestCorr = zeroCorr;
  let bestShiftX = 0;
  let bestShiftY = 0;
  const offsets = [-8, -4, 0, 4, 8];
  for (const dy of offsets) {
    for (const dx of offsets) {
      if (dx === 0 && dy === 0) continue;
      const corr = edgeCorrelationAtShift(
        baseEdge,
        extEdge,
        diagMask,
        diagW,
        diagH,
        dx,
        dy,
      );
      if (corr > bestCorr) {
        bestCorr = corr;
        bestShiftX = dx;
        bestShiftY = dy;
      }
    }
  }

  const shiftedMuchBetter =
    (bestShiftX !== 0 || bestShiftY !== 0) && bestCorr - zeroCorr > 0.14;
  const lowStructureMatch = zeroCorr < 0.55;
  const cropShiftDetected =
    dimensionStatus === "aspect_mismatch" ||
    shiftedMuchBetter ||
    lowStructureMatch;

  if (dimensionStatus !== "aspect_mismatch") {
    if (shiftedMuchBetter) {
      warnings.push(
        `检测到画面可能存在平移或裁切偏移（偏移约 ${Math.round(bestShiftX / scale)}px, ${Math.round(bestShiftY / scale)}px 时边缘更贴合）。请在下方叠加预览中仔细核对商品边缘与缝线；如构图已变化，请重新导出。`,
      );
    } else if (lowStructureMatch) {
      warnings.push(
        `蒙版外区域与底图的边缘结构重合度偏低（${Math.round(zeroCorr * 100)}%），可能发生了裁切、缩放或大范围重绘。请在叠加预览中确认圈选区域内的位置对齐后再合成。`,
      );
    } else if (outsideMeanDelta > 8 || outsideChangedRatio > 0.08) {
      warnings.push(
        `检测到外部修复图在蒙版外也有变动（平均色差 ${outsideMeanDelta.toFixed(1)}，变动像素 ${(outsideChangedRatio * 100).toFixed(1)}%）。合成时将自动丢弃蒙版外改动，严格保留原图像素；仍请在叠加预览中确认圈选区位置对齐。`,
      );
    }
  }

  return {
    baseWidth: base.width,
    baseHeight: base.height,
    externalWidth: external.width,
    externalHeight: external.height,
    externalFormat: external.format as "png" | "jpeg" | "webp",
    baseAspectRatio,
    externalAspectRatio,
    aspectRatioDiff,
    dimensionStatus,
    requiresResizeConfirm: dimensionStatus === "same_aspect_scaled",
    canComposite: dimensionStatus !== "aspect_mismatch",
    outsideMeanDelta,
    outsideChangedRatio,
    outsideEdgeCorrelation: zeroCorr,
    bestShiftX: Math.round(bestShiftX / scale),
    bestShiftY: Math.round(bestShiftY / scale),
    cropShiftDetected,
    warnings,
    blockingReason,
  };
}

/**
 * 计算蒙版内部每个像素到蒙版边界的向内距离（仅用于蒙版内过渡）。
 * 蒙版外像素距离始终为 0，确保蒙版外绝不发生任何像素混合。
 */
function computeInwardDistance(
  binaryMask: Uint8Array,
  width: number,
  height: number,
  maxRadius: number,
): Uint8Array {
  const dist = new Uint8Array(width * height);
  if (maxRadius <= 0) {
    for (let i = 0; i < binaryMask.length; i++) {
      if (binaryMask[i]) dist[i] = 1;
    }
    return dist;
  }

  // BFS 从所有“紧邻蒙版外”的蒙版内像素开始向内扩散至 maxRadius
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!binaryMask[idx]) continue;
      const touchesOutside =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        !binaryMask[idx - 1] ||
        !binaryMask[idx + 1] ||
        !binaryMask[idx - width] ||
        !binaryMask[idx + width];
      if (touchesOutside) {
        dist[idx] = 1;
        queue[tail++] = idx;
      }
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    if (d >= maxRadius) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const nextD = d + 1;

    if (x > 0) {
      const n = idx - 1;
      if (binaryMask[n] && dist[n] === 0) {
        dist[n] = nextD;
        queue[tail++] = n;
      }
    }
    if (x < width - 1) {
      const n = idx + 1;
      if (binaryMask[n] && dist[n] === 0) {
        dist[n] = nextD;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - width;
      if (binaryMask[n] && dist[n] === 0) {
        dist[n] = nextD;
        queue[tail++] = n;
      }
    }
    if (y < height - 1) {
      const n = idx + width;
      if (binaryMask[n] && dist[n] === 0) {
        dist[n] = nextD;
        queue[tail++] = n;
      }
    }
  }

  // 未被 BFS 访问到的更深内部像素都 >= maxRadius + 1
  const deep = Math.min(255, maxRadius + 1);
  for (let i = 0; i < binaryMask.length; i++) {
    if (binaryMask[i] && dist[i] === 0) {
      dist[i] = deep;
    }
  }
  return dist;
}

/**
 * 严格蒙版内合成：
 * - 以规范化后的原图为底，所有蒙版外像素逐字节复制底图像素
 * - 边缘过渡仅在蒙版内部（inward-only feather），绝不越出蒙版半个像素
 * - 禁止对不同画幅图片静默拉伸或裁剪；同画幅分辨率变化需显式 allowUniformScale=true
 * - 以原图尺寸无损保存 PNG
 */
export async function compositeExternalRepair(input: {
  baseBuffer: Buffer;
  maskBuffer: Buffer;
  externalBuffer: Buffer;
  allowUniformScale?: boolean;
  featherRadius?: number;
}): Promise<{
  pngBuffer: Buffer;
  width: number;
  height: number;
  insidePixelCount: number;
  outsidePixelCount: number;
  insideChangedPixels: number;
  alignment: ExternalRepairAlignmentReport;
}> {
  const alignment = await inspectExternalRepairImport({
    baseBuffer: input.baseBuffer,
    maskBuffer: input.maskBuffer,
    externalBuffer: input.externalBuffer,
  });

  if (alignment.dimensionStatus === "aspect_mismatch") {
    throw new Error(
      alignment.blockingReason ||
        "导入图画幅与原图不一致，禁止静默拉伸或裁剪，请重新导出",
    );
  }
  if (
    alignment.dimensionStatus === "same_aspect_scaled" &&
    !input.allowUniformScale
  ) {
    throw new Error(
      `导入图分辨率（${alignment.externalWidth}×${alignment.externalHeight}）与原图（${alignment.baseWidth}×${alignment.baseHeight}）不同，请先确认按原图尺寸等比缩放后再合成`,
    );
  }

  const base = await normalizeImageToRgba(input.baseBuffer, "底图");
  const { binaryMask, editedPixelCount } = await normalizeAndValidateMask(
    input.maskBuffer,
    base.width,
    base.height,
  );
  const externalDecoded = await normalizeImageToRgba(
    input.externalBuffer,
    "导入的外部修复图",
    { allowedFormats: ALLOWED_IMPORT_FORMATS },
  );

  let extRgba = externalDecoded.data;
  if (
    externalDecoded.width !== base.width ||
    externalDecoded.height !== base.height
  ) {
    extRgba = await sharp(externalDecoded.data, {
      raw: {
        width: externalDecoded.width,
        height: externalDecoded.height,
        channels: 4,
      },
    })
      .resize({
        width: base.width,
        height: base.height,
        fit: "fill",
        kernel: "lanczos3",
      })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer();
  }

  const feather = Math.max(0, Math.min(8, Math.round(input.featherRadius ?? 2)));
  const inwardDist =
    feather > 0
      ? computeInwardDistance(binaryMask, base.width, base.height, feather)
      : null;

  const pixelCount = base.width * base.height;
  // 先完整拷贝原图，保证蒙版外 100% 逐字节与原图一致
  const out = Buffer.from(base.data);
  let insideChangedPixels = 0;

  for (let i = 0; i < pixelCount; i++) {
    if (!binaryMask[i]) continue;
    const o = i * 4;
    let weight = 1;
    if (inwardDist && feather > 0) {
      const d = inwardDist[i];
      if (d <= feather) {
        weight = d / (feather + 1);
      }
    }

    let r: number;
    let g: number;
    let b: number;
    let a: number;
    if (weight >= 1) {
      r = extRgba[o];
      g = extRgba[o + 1];
      b = extRgba[o + 2];
      a = extRgba[o + 3];
    } else {
      const inv = 1 - weight;
      r = Math.round(base.data[o] * inv + extRgba[o] * weight);
      g = Math.round(base.data[o + 1] * inv + extRgba[o + 1] * weight);
      b = Math.round(base.data[o + 2] * inv + extRgba[o + 2] * weight);
      a = Math.round(base.data[o + 3] * inv + extRgba[o + 3] * weight);
    }

    if (
      r !== base.data[o] ||
      g !== base.data[o + 1] ||
      b !== base.data[o + 2] ||
      a !== base.data[o + 3]
    ) {
      insideChangedPixels++;
    }
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = a;
  }

  const pngBuffer = await encodeLosslessRgbaPng(out, base.width, base.height);
  return {
    pngBuffer,
    width: base.width,
    height: base.height,
    insidePixelCount: editedPixelCount,
    outsidePixelCount: pixelCount - editedPixelCount,
    insideChangedPixels,
    alignment,
  };
}

/**
 * 保存后重新解码无损 PNG，逐像素验证蒙版外与底图完全一致（0 像素差异）。
 */
export async function verifyExternalRepairLosslessPng(input: {
  baseBuffer: Buffer;
  maskBuffer: Buffer;
  savedPngBuffer: Buffer;
}): Promise<ExternalRepairPixelVerification> {
  const verifiedAt = new Date().toISOString();
  const base = await normalizeImageToRgba(input.baseBuffer, "底图");
  const { binaryMask, editedPixelCount } = await normalizeAndValidateMask(
    input.maskBuffer,
    base.width,
    base.height,
  );
  const saved = await normalizeImageToRgba(input.savedPngBuffer, "保存后的合成成片", {
    allowedFormats: new Set(["png"]),
  });

  const totalPixels = base.width * base.height;
  const outsidePixelCount = totalPixels - editedPixelCount;

  if (saved.width !== base.width || saved.height !== base.height) {
    return {
      passed: false,
      width: saved.width,
      height: saved.height,
      insidePixelCount: editedPixelCount,
      outsidePixelCount,
      insideChangedPixels: 0,
      outsideDiffPixels: outsidePixelCount,
      outsideMaxDelta: 255,
      verifiedAt,
      reason: `保存后的 PNG 尺寸（${saved.width}×${saved.height}）与底图尺寸（${base.width}×${base.height}）不一致`,
    };
  }

  let outsideDiffPixels = 0;
  let outsideMaxDelta = 0;
  let insideChangedPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const o = i * 4;
    const dr = Math.abs(saved.data[o] - base.data[o]);
    const dg = Math.abs(saved.data[o + 1] - base.data[o + 1]);
    const db = Math.abs(saved.data[o + 2] - base.data[o + 2]);
    const da = Math.abs(saved.data[o + 3] - base.data[o + 3]);
    const maxC = Math.max(dr, dg, db, da);

    if (!binaryMask[i]) {
      if (maxC > 0) {
        outsideDiffPixels++;
        if (maxC > outsideMaxDelta) outsideMaxDelta = maxC;
      }
    } else if (maxC > 0) {
      insideChangedPixels++;
    }
  }

  if (outsideDiffPixels > 0) {
    return {
      passed: false,
      width: saved.width,
      height: saved.height,
      insidePixelCount: editedPixelCount,
      outsidePixelCount,
      insideChangedPixels,
      outsideDiffPixels,
      outsideMaxDelta,
      verifiedAt,
      reason: `蒙版外逐像素校验失败：共有 ${outsideDiffPixels} 个蒙版外像素与底图不一致（最大通道差值 ${outsideMaxDelta}），结果未标记为成功`,
    };
  }

  return {
    passed: true,
    width: saved.width,
    height: saved.height,
    insidePixelCount: editedPixelCount,
    outsidePixelCount,
    insideChangedPixels,
    outsideDiffPixels: 0,
    outsideMaxDelta: 0,
    verifiedAt,
  };
}
