import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { composeGarmentDetailReferenceBoard } from "../src/lib/ai/garment-detail-reference-board-compose";

test("六张服装细节图合并为单张不超过2048像素的编号参考板", async () => {
  const colors = ["#ff0000", "#00aa00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff"];
  const entries = await Promise.all(
    colors.map(async (background, index) => ({
      reference: {
        role: `detail-${index + 1}`,
        label: `细节${index + 1}`,
        image: `/api/files/detail-${index + 1}.jpg`,
        priority: 200 - index,
      },
      image: await sharp({
        create: { width: 640, height: 480, channels: 3, background },
      })
        .jpeg()
        .toBuffer(),
    })),
  );
  const board = await composeGarmentDetailReferenceBoard(entries);
  const metadata = await sharp(board).metadata();
  assert.equal(metadata.format, "jpeg");
  assert.ok(metadata.width! <= 2048);
  assert.ok(metadata.height! <= 2048);
  assert.ok(board.byteLength > 10_000);
  const { data, info } = await sharp(board).raw().toBuffer({ resolveWithObject: true });
  // 每张原图的主体颜色仍有足够面积，不能为了不超尺寸静默丢图或缩成小缩略图。
  for (const color of colors) {
    const rgb = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
    let pixels = 0;
    for (let at = 0; at < data.length; at += info.channels)
      if (rgb.every((value, channel) => Math.abs(data[at + channel] - value) < 12)) pixels++;
    assert.ok(pixels > 200_000, `${color} 细节没有得到足够像素`);
  }
});

test("两张竖向细节不再挤进横向414px格子，保留完整1800px高原始证据", async () => {
  const entries = await Promise.all(["#ff0000", "#0000ff"].map(async (background, index) => ({
    reference: { role: "front", label: `竖向细节${index}`, image: `/${index}.jpg`, priority: 100 },
    image: await sharp({ create: { width: 600, height: 1800, channels: 3, background } }).png().toBuffer(),
  })));
  const board = await composeGarmentDetailReferenceBoard(entries);
  const { data, info } = await sharp(board).raw().toBuffer({ resolveWithObject: true });
  assert.ok(info.width <= 2048 && info.height <= 2048);
  for (const channel of [0, 2]) {
    let pixels = 0;
    for (let at = 0; at < data.length; at += info.channels)
      if (data[at + channel] > 240 && data[at + 1] < 15 && data[at + (2 - channel)] < 15) pixels++;
    assert.ok(pixels > 1_000_000, `竖图通道${channel}被过度缩小或裁剪`);
  }
});

test("八张不同宽高的证据都能在最终送模上限内排版", async () => {
  const entries = await Promise.all(Array.from({ length: 8 }, async (_, index) => ({
    reference: { role: "detail", label: `部位${index}`, image: `/${index}.jpg`, priority: 100 },
    image: await sharp({ create: { width: index % 2 ? 300 : 1600, height: index % 2 ? 1800 : 300, channels: 3, background: "#6688aa" } }).png().toBuffer(),
  })));
  const meta = await sharp(await composeGarmentDetailReferenceBoard(entries)).metadata();
  assert.ok(meta.width! <= 2048 && meta.height! <= 2048);
});
