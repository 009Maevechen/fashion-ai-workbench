import sharp from "sharp";
import { colorDistance } from "./color-palette";

/**
 * 抹除前后两张图的客观像素对比，不调用任何模型。
 *
 * 抹除只应该改衣服。把两张图逐像素比较：变化大的区域就是被换掉的衣服（inside），
 * 变化很小的区域是人物的脸、皮肤、头发、手、背景和配饰（outside）。
 *  - outside 应当几乎一样、细节不能被磨平；
 *  - inside 应当明显换了颜色或纹理，才算真的把原衣服抹掉了。
 * 这样校验不再拿“整张图的饱和度、清晰度”去比：棕色针织衫换成灰色平滑上衣，
 * 整图的饱和度和纹理细节必然下降，那是抹除成功，不是画质变差。
 */
export type EraseMeasure = {
  /** 被改动的像素占整张图的比例 */
  changedRatio: number;
  /** 未改动区域的平均像素差（0-255），越小越说明人物和背景没被动过 */
  outsideMeanDiff: number;
  /** 未改动区域的细节量：抹除后 ÷ 原图。低于 1 说明皮肤、头发、背景被磨平 */
  outsideDetailRatio: number;
  /** 被改动区域平均颜色的感知色差 */
  insideColorDelta: number;
  /** 被改动区域的纹理细节量：抹除后 ÷ 原图。接近 1 说明织纹/罗纹还在 */
  insideDetailRatio: number;
};

const WIDTH = 256;
const DIFF_BOX = 2; // 5×5 邻域
const CHANGED_THRESHOLD = 22;

async function loadPair(original: Buffer, erased: Buffer) {
  const a = await sharp(original, { failOn: "error" })
    .rotate()
    .resize({ width: WIDTH })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const b = await sharp(erased, { failOn: "error" })
    .rotate()
    .resize({ width: a.info.width, height: a.info.height, fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { a: a.data, b: b.data, width: a.info.width, height: a.info.height };
}

function toGray(rgb: Buffer, count: number) {
  const gray = new Float32Array(count);
  for (let i = 0; i < count; i++) gray[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
  return gray;
}

function hexOf(r: number, g: number, b: number) {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

export async function measureEraseChange(original: Buffer, erased: Buffer): Promise<EraseMeasure> {
  const { a, b, width, height } = await loadPair(original, erased);
  const count = width * height;
  const diff = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    diff[i] = Math.max(
      Math.abs(a[i * 3] - b[i * 3]),
      Math.abs(a[i * 3 + 1] - b[i * 3 + 1]),
      Math.abs(a[i * 3 + 2] - b[i * 3 + 2]),
    );
  }
  // 积分图求 5×5 邻域平均差：单个噪点不算“被改动”，要成片变化才算。
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += diff[y * width + x];
      integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + row;
    }
  }
  const changed = new Uint8Array(count);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - DIFF_BOX), y1 = Math.min(height - 1, y + DIFF_BOX);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - DIFF_BOX), x1 = Math.min(width - 1, x + DIFF_BOX);
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] - integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] + integral[y0 * stride + x0];
      const mean = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
      changed[y * width + x] = mean > CHANGED_THRESHOLD ? 1 : 0;
    }
  }

  const grayA = toGray(a, count);
  const grayB = toGray(b, count);
  let insideCount = 0, outsideCount = 0, outsideDiff = 0;
  let insideDetailA = 0, insideDetailB = 0, outsideDetailA = 0, outsideDetailB = 0;
  const meanA = [0, 0, 0], meanB = [0, 0, 0];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lapA = Math.abs(4 * grayA[i] - grayA[i - 1] - grayA[i + 1] - grayA[i - width] - grayA[i + width]);
      const lapB = Math.abs(4 * grayB[i] - grayB[i - 1] - grayB[i + 1] - grayB[i - width] - grayB[i + width]);
      if (changed[i]) {
        insideCount++;
        insideDetailA += lapA; insideDetailB += lapB;
        for (let c = 0; c < 3; c++) { meanA[c] += a[i * 3 + c]; meanB[c] += b[i * 3 + c]; }
      } else {
        outsideCount++;
        outsideDiff += diff[i];
        outsideDetailA += lapA; outsideDetailB += lapB;
      }
    }
  }
  const total = insideCount + outsideCount || 1;
  const insideColorDelta = insideCount
    ? colorDistance(
        hexOf(meanA[0] / insideCount, meanA[1] / insideCount, meanA[2] / insideCount),
        hexOf(meanB[0] / insideCount, meanB[1] / insideCount, meanB[2] / insideCount),
      )
    : 0;
  const ratio = (after: number, before: number) => (before > 0 ? after / before : 1);
  return {
    changedRatio: Number((insideCount / total).toFixed(3)),
    outsideMeanDiff: Number((outsideCount ? outsideDiff / outsideCount : 0).toFixed(2)),
    outsideDetailRatio: Number(ratio(outsideDetailB, outsideDetailA).toFixed(3)),
    insideColorDelta: Number(insideColorDelta.toFixed(1)),
    insideDetailRatio: Number(ratio(insideDetailB, insideDetailA).toFixed(3)),
  };
}
