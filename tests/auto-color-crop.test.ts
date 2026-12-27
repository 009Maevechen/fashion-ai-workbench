import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { detectAutoColorCropRegion } from "../src/lib/auto-color-crop";
import { detectAutoStripeColorFromRegion } from "../src/lib/auto-stripe-color";

/** 生成一张 600x300 的多色挂拍测试图：从左到右依次为米白、藏蓝、酒红、纯黑 4 件衣服 */
async function createMultiColorRackBuffer(): Promise<Buffer> {
  const width = 600;
  const height = 300;
  const raw = Buffer.alloc(width * height * 3);
  const bands: Array<{ x1: number; x2: number; rgb: [number, number, number] }> = [
    { x1: 20, x2: 180, rgb: [232, 226, 212] }, // 米白色
    { x1: 195, x2: 315, rgb: [28, 42, 74] },   // 藏蓝色
    { x1: 330, x2: 450, rgb: [110, 34, 48] },  // 酒红色
    { x1: 465, x2: 580, rgb: [22, 24, 28] },   // 纯黑色
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 3;
      // 浅暖背景
      let r = 198, g = 178, b = 154;
      if (y >= 24 && y <= 278) {
        for (const band of bands) {
          if (x >= band.x1 && x <= band.x2) {
            [r, g, b] = band.rgb;
            break;
          }
        }
      }
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}

test("detectAutoColorCropRegion accurately locates each variant on a multi-color rack", async () => {
  const buf = await createMultiColorRackBuffer();
  const variants = [
    { id: "cream", name: "米白色", hex: "#E5DFD0" },
    { id: "navy", name: "藏蓝色", hex: "#1F2A44" },
    { id: "burgundy", name: "酒红色", hex: "#6B2432" },
    { id: "black", name: "纯黑色", hex: "#151618" },
  ];

  const cream = await detectAutoColorCropRegion(buf, variants[0], variants);
  const navy = await detectAutoColorCropRegion(buf, variants[1], variants);
  const burgundy = await detectAutoColorCropRegion(buf, variants[2], variants);
  const black = await detectAutoColorCropRegion(buf, variants[3], variants);

  // 各款水平中心应严格按从左到右排列
  const center = (r: { x: number; width: number }) => r.x + r.width / 2;
  assert.ok(center(cream.region) < center(navy.region), "米白色应在藏蓝色左侧");
  assert.ok(center(navy.region) < center(burgundy.region), "藏蓝色应在酒红色左侧");
  assert.ok(center(burgundy.region) < center(black.region), "酒红色应在纯黑色左侧");

  // 藏蓝色中心应在 ~0.425 附近 (195..315 / 600 = 0.325..0.525)
  assert.ok(Math.abs(center(navy.region) - 0.425) < 0.06, `藏蓝色中心偏差过大: ${center(navy.region)}`);
  // 酒红色中心应在 ~0.65 附近 (330..450 / 600 = 0.55..0.75)
  assert.ok(Math.abs(center(burgundy.region) - 0.65) < 0.06, `酒红色中心偏差过大: ${center(burgundy.region)}`);
  // 高度应完整覆盖整件服装
  assert.ok(navy.region.height >= 0.75, `框选高度偏小: ${navy.region.height}`);
});

test("detectAutoStripeColorFromRegion accurately detects black stripes on light body and white stripes on dark body", () => {
  const width = 200;
  const height = 240;
  const data = new Uint8Array(width * height * 4);

  // 左侧 (0..99)：浅杏色主体 (#C5B2A3) + 黑色横条纹 (#18191C)
  // 右侧 (100..199)：酒红色主体 (#6B2432) + 米白色横条纹 (#EFECE4)
  for (let y = 0; y < height; y++) {
    const isStripeRow =
      (y >= 70 && y <= 82) ||
      (y >= 96 && y <= 108) ||
      (y >= 122 && y <= 134) ||
      (y >= 210 && y <= 224);
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      let r: number, g: number, b: number;
      if (x < 100) {
        [r, g, b] = isStripeRow ? [24, 25, 28] : [197, 178, 163];
      } else {
        [r, g, b] = isStripeRow ? [239, 236, 228] : [107, 36, 50];
      }
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = 255;
    }
  }

  const leftStripe = detectAutoStripeColorFromRegion(
    { data, width, height, channels: 4 },
    { x: 0, y: 0, width: 0.5, height: 1 },
    "#C5B2A3",
  );
  const rightStripe = detectAutoStripeColorFromRegion(
    { data, width, height, channels: 4 },
    { x: 0.5, y: 0, width: 0.5, height: 1 },
    "#6B2432",
  );

  assert.ok(leftStripe, "浅杏色款应识别出黑色条纹");
  assert.equal(leftStripe.hex, "#18191C");
  assert.ok(rightStripe, "酒红色款应识别出米白色条纹");
  assert.equal(rightStripe.hex, "#EFECE4");
});

test("checkRecolorColorMatch with basePoseBuffer rejects black garment in front of a gray wall", async () => {
  const { checkRecolorColorMatch } = await import("../src/lib/recolor-color-check");
  const width = 120;
  const height = 160;
  const makeImg = async (garmentRgb: [number, number, number]) => {
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const off = (y * width + x) * 3;
        const inGarment = x >= 36 && x < 84 && y >= 24 && y < 140;
        // 灰墙背景 (#6C6C6C) 故意与目标色 #5A6356 接近
        const [r, g, b] = inGarment ? garmentRgb : [108, 108, 108];
        raw[off] = r;
        raw[off + 1] = g;
        raw[off + 2] = b;
      }
    }
    return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  };
  const baseBurgundy = await makeImg([107, 36, 50]);
  const outputOlive = await makeImg([90, 99, 86]);
  const outputBlack = await makeImg([24, 25, 27]);

  const oliveCheck = await checkRecolorColorMatch(baseBurgundy, outputOlive, "#5A6356", 10, baseBurgundy);
  assert.equal(oliveCheck.passed, true, `正确军绿款应通过验色: ${JSON.stringify(oliveCheck)}`);

  const blackCheck = await checkRecolorColorMatch(baseBurgundy, outputBlack, "#5A6356", 10, baseBurgundy);
  assert.equal(blackCheck.passed, false, `灰墙前的纯黑跑色成片必须被拦截: ${JSON.stringify(blackCheck)}`);
  assert.ok(blackCheck.distance > 20, `黑衣色差应远大于阈值: ${blackCheck.distance}`);
});
