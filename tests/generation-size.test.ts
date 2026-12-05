import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveSizeTier,
  computeTargetSize,
  checkOutputDimensions,
  MAX_GENERATION_EDGE,
  SIZE_ALIGNMENT,
} from "../src/lib/generation-size";

test("生成模式映射到 1K/2K/4K 档位", () => {
  assert.equal(resolveSizeTier("fast"), "1K");
  assert.equal(resolveSizeTier("standard"), "2K");
  assert.equal(resolveSizeTier("quality"), "4K");
});

test("按基准图比例计算目标尺寸并 16 像素对齐", () => {
  const size = computeTargetSize(564, 1180, "2K");
  assert.equal(size.width % SIZE_ALIGNMENT, 0);
  assert.equal(size.height % SIZE_ALIGNMENT, 0);
  assert.equal(size.height, 2048);
  assert.ok(size.width < size.height);
});

test("目标尺寸长边不超过 3840", () => {
  const size = computeTargetSize(1200, 1600, "4K");
  assert.ok(Math.max(size.width, size.height) <= MAX_GENERATION_EDGE);
  assert.equal(size.height, 3840);
});

test("极端宽高比被限制在 3:1 以内", () => {
  const size = computeTargetSize(4000, 1000, "2K");
  assert.equal(size.width, 2048);
  assert.ok(size.width / size.height <= 3.0001);
});

test("尺寸完全一致时验收通过", () => {
  const check = checkOutputDimensions(1024, 1536, { width: 1024, height: 1536 });
  assert.equal(check.decision, "accept");
  assert.equal(check.ratioError, 0);
});

test("宽高比一致但分辨率不同时等比归一化", () => {
  const check = checkOutputDimensions(512, 768, { width: 1024, height: 1536 });
  assert.equal(check.decision, "normalize");
});

test("宽高比不一致时判定失败", () => {
  const check = checkOutputDimensions(1536, 1024, { width: 1024, height: 1536 });
  assert.equal(check.decision, "fail");
  assert.match(check.reason || "", /宽高比/);
});

import sharp from "sharp";
import { padToRatio } from "../src/lib/image-limits";
import { MAX_PAD_RATIO_ERROR } from "../src/lib/generation-size";

test("接近 3:4 的基准图，目标直接定为标准 3:4，不带 16 像素对齐的 0.742/0.734 零头", () => {
  for (const [w, h] of [[1520, 2047], [1086, 1450], [752, 1024], [1500, 2000]]) {
    const size = computeTargetSize(w, h, "2K");
    assert.equal(size.width * 4, size.height * 3, `${w}x${h} -> ${size.width}x${size.height}`);
  }
  // 离 3:4 较远的基准图仍按自己的比例，不被强行改成 3:4。
  const wide = computeTargetSize(1000, 1000, "2K");
  assert.equal(wide.width, wide.height);
  assert.notEqual(computeTargetSize(1200, 1000, "2K").width * 4, computeTargetSize(1200, 1000, "2K").height * 3);
});

test("比例有小偏差时判为补边，而不是失败；偏差大到改了构图仍然失败", () => {
  assert.equal(checkOutputDimensions(1536, 2048, { width: 1504, height: 2048 }).decision, "pad");
  assert.equal(checkOutputDimensions(1086, 1448, { width: 1520, height: 2048 }).decision, "pad");
  assert.equal(checkOutputDimensions(1776, 2368, { width: 1520, height: 2048 }).decision, "pad");
  const edge = 1.0 + MAX_PAD_RATIO_ERROR + 0.02;
  assert.equal(checkOutputDimensions(Math.round(1024 * 0.75 * edge), 1024, { width: 768, height: 1024 }).decision, "fail");
  assert.equal(checkOutputDimensions(1536, 1024, { width: 1024, height: 1536 }).decision, "fail");
});

/** 灰底上放一块红色“人物”，用来观察补边之后这块红色的宽高比有没有被改变。 */
const figureOnGrey = (width: number, height: number, figureWidth: number, figureHeight: number) =>
  sharp({ create: { width, height, channels: 3, background: "#808080" } })
    .composite([{ input: { create: { width: figureWidth, height: figureHeight, channels: 3, background: "#ff0000" } }, left: Math.round((width - figureWidth) / 2), top: Math.round((height - figureHeight) / 2) }])
    .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    .toBuffer();

async function redBlock(buffer: Buffer) {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  let minX = info.width, maxX = 0, minY = info.height, maxY = 0;
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels;
      if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    }
  return { width: maxX - minX + 1, height: maxY - minY + 1, ratio: (maxX - minX + 1) / (maxY - minY + 1) };
}

test("比目标窄（0.70 → 0.75）：只补左右两侧，人物块不被拉伸、不被放大", async () => {
  // 1400x2000 的图，人物块 400x800（宽高比 0.5）；目标是 3:4 的 1500x2000。
  const out = await padToRatio(await figureOnGrey(1400, 2000, 400, 800), 1500, 2000);
  const meta = await sharp(out).metadata();
  assert.equal(meta.width! * 4, meta.height! * 3, `${meta.width}x${meta.height}`);
  const block = await redBlock(out);
  assert.ok(Math.abs(block.ratio - 0.5) < 0.02, `figure ratio must stay 0.5, got ${block.ratio.toFixed(3)}`);
  // 高度没变：没有为了凑画布放大人物。
  assert.ok(Math.abs(block.height - 800) <= 2, `figure height must stay 800, got ${block.height}`);
});

test("比目标矮（0.80 → 0.75）：只补上下两侧，人物块不被压扁", async () => {
  // 1600x2000 的图，人物块 400x800；目标 1500x2000。补上下后整体再缩小，人物块宽高比必须还是 0.5。
  const out = await padToRatio(await figureOnGrey(1600, 2000, 400, 800), 1500, 2000);
  const meta = await sharp(out).metadata();
  assert.equal(meta.width! * 4, meta.height! * 3, `${meta.width}x${meta.height}`);
  const block = await redBlock(out);
  assert.ok(Math.abs(block.ratio - 0.5) < 0.02, `figure ratio must stay 0.5, got ${block.ratio.toFixed(3)}`);
});

test("已经是目标比例时不增加任何边，人物块宽高比不变", async () => {
  const out = await padToRatio(await figureOnGrey(750, 1000, 200, 400), 750, 1000);
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 750);
  assert.equal(meta.height, 1000);
  assert.ok(Math.abs((await redBlock(out)).ratio - 0.5) < 0.02);
});

test("提示词统一说：画面不够只补背景，不拉长人物，也不再有‘不补边、不扩展’的冲突写法", async () => {
  const { CANVAS_EXTEND_NOT_STRETCH_RULE } = await import("../src/lib/ai/prompts/garment-one-to-one");
  assert.match(CANVAS_EXTEND_NOT_STRETCH_RULE, /只能把不够的那一边的背景自然延伸补上/);
  assert.match(CANVAS_EXTEND_NOT_STRETCH_RULE, /不得把模特拉长、压扁、变高变瘦或加长腿身/);
  const fs = await import("node:fs");
  for (const file of ["tryon.ts", "recolor.ts"]) {
    const source = fs.readFileSync(new URL(`../src/lib/ai/prompts/${file}`, import.meta.url), "utf8");
    assert.match(source, /CANVAS_EXTEND_NOT_STRETCH_RULE/, file);
    assert.doesNotMatch(source, /不缩放、不补边、不扩展/, file);
  }
  const { posePrompt } = await import("../src/lib/ai/prompts/pose");
  const pose = posePrompt("交叉迈步", "裤装", "全身", false, true, "");
  assert.match(pose, /优先调整外围留白和背景/);
  assert.match(pose, /保留参考图里的关节可见范围与自然身体比例，禁止拉长或压扁人物/);
  assert.doesNotMatch(pose, /按人物原来的大小|不缩放、不补边、不扩展/);
});
