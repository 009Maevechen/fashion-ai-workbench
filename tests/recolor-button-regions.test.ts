import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { buttonProtectionMask, restoreOriginalButtons, validateButtonRegions } from "../src/lib/recolor-button-regions";
const regions = { complete: true as const, confidence: 0.99, buttons: [{ polygon: [{ x: 0.46, y: 0.2 }, { x: 0.54, y: 0.2 }, { x: 0.54, y: 0.28 }, { x: 0.46, y: 0.28 }] }] };
const rgb = async (image: Buffer, x: number, y: number) => [...await sharp(image).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
const buttonImage = async (background: string, button: string, x = 50, radius = 3) => sharp(Buffer.from(`<svg width="100" height="100"><rect width="100" height="100" fill="${background}"/><circle cx="${x}" cy="24" r="${radius}" fill="${button}"/></svg>`)).png().toBuffer();

test("蒙版只保护纽扣，透明区域可编辑", async () => {
  const source = await buttonImage("#604020", "#eeeeee");
  const mask = await buttonProtectionMask(source, regions, 100, 100);
  const alpha = await sharp(mask).extractChannel(3).raw().toBuffer();
  assert.equal(alpha[24 * 100 + 50], 255);
  assert.equal(alpha[70 * 100 + 50], 0);
  // 识别矩形的角落仍是布料，绝不能包含在保护蒙版里。
  assert.equal(alpha[20 * 100 + 46], 0);
});

test("保留原始纽扣像素，面料用真实生成图，不能拿整张原图兜底", async () => {
  const source = await buttonImage("#30251F", "#C8A06A");
  const generated = await buttonImage("#4E3B45", "#EEEEEE");
  const output = await restoreOriginalButtons(source, generated, regions);
  assert.deepEqual(await rgb(output, 50, 24), [200, 160, 106]);
  assert.deepEqual(await rgb(output, 50, 70), [78, 59, 69]);
  assert.deepEqual(await rgb(output, 46, 20), [78, 59, 69]);
  assert.notDeepEqual(output, source);
  assert.notDeepEqual(output, generated);
});

test("等比例分辨率变化后选区仍对齐；构图比例变化时不能错贴纽扣", async () => {
  const source = await buttonImage("#604020", "white");
  const generated = await sharp(await buttonImage("black", "white")).resize(200, 200).png().toBuffer();
  const output = await restoreOriginalButtons(source, generated, regions);
  assert.deepEqual(await rgb(output, 100, 48), [255, 255, 255]);
  assert.deepEqual(await rgb(output, 100, 150), [0, 0, 0]);
  const wrongRatio = await sharp(generated).resize(200, 100).png().toBuffer();
  await assert.rejects(() => restoreOriginalButtons(source, wrongRatio, regions), /比例改变/);
});

test("不可靠定位或过大的选区必须拦截，禁止覆盖整图", () => {
  assert.throws(() => validateButtonRegions({ ...regions, complete: false }));
  assert.throws(() => validateButtonRegions({ ...regions, confidence: 0.6 }));
  assert.throws(() => validateButtonRegions({ ...regions, buttons: [{ polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }] }));
  assert.deepEqual(validateButtonRegions({ ...regions, buttons: [] }).buttons, []);
});

test("模型即使自报高置信度，落在纯色面料或皮肤上的选区也不能复制", async () => {
  for (const background of ["#C8A06A", "#D9B1A2"]) {
    const source = await sharp({ create: { width: 100, height: 100, channels: 3, background } }).png().toBuffer();
    await assert.rejects(buttonProtectionMask(source, regions, 100, 100), /无法与周围面料可靠分离/);
    await assert.rejects(restoreOriginalButtons(source, await buttonImage("#444634", "white"), regions), /无法与周围面料可靠分离/);
  }
});

test("生成结果缺扣或移位时不在旧位置贴回任何像素", async () => {
  const source = await buttonImage("#604020", "white");
  const missing = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#444634" } }).png().toBuffer();
  await assert.rejects(restoreOriginalButtons(source, missing, regions), /无法与周围面料可靠分离/);
  await assert.rejects(restoreOriginalButtons(source, await buttonImage("#444634", "white", 51), regions), /移位或轮廓改变/);
});

test("深色纽扣也按真实轮廓保护，不限于白色纽扣", async () => {
  const source = await buttonImage("#C8A06A", "#181818");
  const generated = await buttonImage("#AEA0BE", "#181818");
  const output = await restoreOriginalButtons(source, generated, regions);
  assert.deepEqual(await rgb(output, 50, 24), [24, 24, 24]);
  assert.deepEqual(await rgb(output, 46, 20), [174, 160, 190]);
});

test("浅色面料上的白扣按闭合边缘保护，直线、缺失和移位仍不能贴回", async () => {
  const width = 600, height = 800, buttonY = 265;
  const makeImage = (buttonX?: number) => sharp(Buffer.from(
    `<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#ececea"/>
      <path d="M300 150V350" stroke="#dadad8" stroke-width="2"/>
      ${buttonX === undefined ? "" : `<circle cx="${buttonX}" cy="${buttonY}" r="12" fill="#f1f1ef" stroke="#d8d8d6" stroke-width="2"/>
        <circle cx="${buttonX - 3}" cy="${buttonY - 2}" r="1.6" fill="#d8d8d6"/>
        <circle cx="${buttonX + 3}" cy="${buttonY + 2}" r="1.6" fill="#d8d8d6"/>`}
    </svg>`,
  )).png().toBuffer();
  const selection = (x: number) => ({
    ...regions,
    buttons: [{ polygon: [[-13, -13], [13, -13], [13, 13], [-13, 13]].map(([dx, dy]) => ({
      x: (x + dx) / width, y: (buttonY + dy) / height,
    })) }],
  });
  const source = await makeImage(270);
  const mask = await buttonProtectionMask(source, selection(270), width, height);
  const alpha = await sharp(mask).extractChannel(3).raw().toBuffer();
  assert.equal(alpha[buttonY * width + 270], 255);
  assert.equal(alpha[(buttonY + 10) * width + 280], 0);
  assert.equal(alpha[buttonY * width + 300], 0);
  await assert.rejects(buttonProtectionMask(source, selection(300), width, height), /无法与周围面料可靠分离/);
  await assert.rejects(restoreOriginalButtons(source, await makeImage(), selection(270)), /无法与周围面料可靠分离/);
  await assert.rejects(restoreOriginalButtons(source, await makeImage(273), selection(270)), /移位或轮廓改变/);
});

test("HZS70153 实际出错坐标被拒绝，真实纽扣轮廓可以通过", async () => {
  // 原始姿势图缩放至 768×1024 后，裁取 (330,110,120,210) 的服装局部。
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  for (let i = 0; i < 7; i++) {
    const dy = i * .023;
    const bad = { ...regions, confidence: .92, buttons: [{ polygon: [
      { x: (.485 * 768 - 330) / 120, y: ((.145 + dy) * 1024 - 110) / 210 },
      { x: (.495 * 768 - 330) / 120, y: ((.144 + dy) * 1024 - 110) / 210 },
      { x: (.497 * 768 - 330) / 120, y: ((.152 + dy) * 1024 - 110) / 210 },
      { x: (.488 * 768 - 330) / 120, y: ((.153 + dy) * 1024 - 110) / 210 },
    ] }] };
    await assert.rejects(buttonProtectionMask(source, bad, 120, 210), /无法与周围面料可靠分离/);
  }
  for (const y of [47, 68, 91, 114, 138]) {
    const correct = { ...regions, buttons: [{ polygon: [
      { x: 61 / 120, y: (y - 7) / 210 }, { x: 75 / 120, y: (y - 7) / 210 },
      { x: 75 / 120, y: (y + 7) / 210 }, { x: 61 / 120, y: (y + 7) / 210 },
    ] }] };
    const alpha = await sharp(await buttonProtectionMask(source, correct, 120, 210)).extractChannel(3).raw().toBuffer();
    assert.equal(alpha[y * 120 + 68], 255);
    assert.equal(alpha[(y - 7) * 120 + 61], 0);
  }
});

// FF12367 实际底图裁取 (730,180,180,600)，只保留针织门襟与五颗金属纽扣。
const ffCenters = [[.533, .1294], [.524, .1776], [.521, .2253], [.518, .2692], [.512, .3158]];
const ffRegions = (radius: number) => ({ complete: true as const, confidence: .99,
  buttons: ffCenters.map(([x, y]) => ({ polygon: [
    { x: ((x - radius) * 1529 - 730) / 180, y: ((y - radius) * 2048 - 180) / 600 },
    { x: ((x + radius) * 1529 - 730) / 180, y: ((y - radius) * 2048 - 180) / 600 },
    { x: ((x + radius) * 1529 - 730) / 180, y: ((y + radius) * 2048 - 180) / 600 },
    { x: ((x - radius) * 1529 - 730) / 180, y: ((y + radius) * 2048 - 180) / 600 },
  ] })) });

test("FF12367 针织纹与细缝线不能让清晰金属纽扣的偏紧选区误报，搜索外圈面料仍透明", async () => {
  const source = await readFile(new URL("./fixtures/recolor-button-ff12367.png", import.meta.url));
  for (const radius of [.005, .006, .007, .008, .01]) {
    const mask = await buttonProtectionMask(source, ffRegions(radius), 180, 600);
    const alpha = await sharp(mask).extractChannel(3).raw().toBuffer();
    for (const [x, y] of ffCenters) {
      const px = Math.round(x * 1529 - 730), py = Math.round(y * 2048 - 180);
      assert.equal(alpha[py * 180 + px], 255);
      assert.equal(alpha[(py + 20) * 180 + px + 20], 0, "扩大搜索范围不能扩大面料复制蒙版");
    }
  }
});

test("自适应搜索在相同底图上对齐；第一个纽扣缺失时仍拒绝像素贴回", async () => {
  const source = await readFile(new URL("./fixtures/recolor-button-ff12367.png", import.meta.url));
  const output = await restoreOriginalButtons(source, source, ffRegions(.005));
  assert.deepEqual(await rgb(output, 85, 85), await rgb(source, 85, 85));
  const erased = await sharp(source).composite([{ left: 61, top: 63,
    input: await sharp({ create: { width: 50, height: 50, channels: 3, background: "#E9E6D5" } }).png().toBuffer(),
  }]).png().toBuffer();
  await assert.rejects(restoreOriginalButtons(source, erased, ffRegions(.005)), /无法与周围面料可靠分离|移位或轮廓改变/);
});
