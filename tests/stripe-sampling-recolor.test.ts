import test from "node:test";
import assert from "node:assert/strict";
import { sampleStripeColor } from "../src/lib/stripe-color-sample";
import { resolveAutoStripeColor } from "../src/lib/auto-stripe-color";
import { colorwaySwatchHex, sampledStripeColorPatch } from "../src/lib/color-shared-base";
import { recolorColorName, userSelectedMainColorPatch } from "../src/lib/color-sets";
import { refreshRecolorPayload } from "../src/lib/recolor-task";
import { currentRecolorEditInstruction, currentRecolorPrompt, currentRecolorQcPrompt } from "../src/lib/ai/prompts/recolor-task";
import type { Job, Project, TargetColor } from "../src/lib/db";

test("原图框中心在条纹内，细条纹或整框同色均可准确取色", () => {
  const width = 21, height = 13;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.set(x === 10 ? [47, 90, 158, 255] : [218, 214, 204, 255], (y * width + x) * 4);
    }
  }
  assert.deepEqual(sampleStripeColor(pixels, width, height), { hex: "#2F5A9E", count: 13 });
  for (let offset = 0; offset < pixels.length; offset += 4) pixels.set([47, 90, 158, 255], offset);
  pixels.set([255, 255, 255, 255], 0);
  assert.deepEqual(sampleStripeColor(pixels, width, height), { hex: "#2F5A9E", count: width * height - 1 });
  pixels[(6 * width + 10) * 4 + 3] = 0;
  assert.equal(sampleStripeColor(pixels, width, height), undefined);
});

test("整图自动取样分别验证五款的条纹色，排除底布、跨款及重复取样", () => {
  const width = 500, height = 200;
  const data = new Uint8Array(width * height * 4);
  const variants = ["#141F26", "#294B46", "#725750", "#782335", "#304783"];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const stripe = (y >= 36 && y < 48) || (y >= 102 && y < 114);
    const color = stripe ? variants[Math.floor(x / 100)] : "#DDD9CF";
    data.set([1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16)).concat(255), (y * width + x) * 4);
  }
  for (const [index, hex] of variants.entries()) {
    const x = index / 5;
    const first = { x: x + .05, y: .185, width: .06, height: .04 };
    const second = { ...first, y: .515 };
    const item = {
      hex: "#DDD9CF", trimPart: "条纹", trimHex: hex,
      colorRegions: [{ part: "袖子条纹", hex, colorName: "条纹色", confidence: .9 }],
      boundingBox: { x, y: 0, width: .2, height: 1 },
      stripeSampleBoxes: [first, second],
    };
    const image = { data, width, height };
    assert.equal(resolveAutoStripeColor(image, item)?.hex, hex);
    assert.equal(resolveAutoStripeColor(image, { ...item, stripeSampleBoxes: [first, first] }), undefined);
    assert.equal(resolveAutoStripeColor(image, { ...item, stripeSampleBoxes: [first, { ...second, y: .34 }] }), undefined);
    assert.equal(resolveAutoStripeColor(image, { ...item, stripeSampleBoxes: [first, { ...second, x: x + .18 }] }), undefined);
  }
});

test("吸取色锁定当前条纹，色卡、生成和质检使用同一个 HEX", () => {
  const color: TargetColor = {
    id: "stripe", name: "米白色", hex: "#D3D3CF", userConfirmedHex: "#D3D3CF", status: "ready",
    trimColorName: "黑色", trimHex: "#101010", trimPart: "条纹", outputName: "米白色黑色条纹黑色袖子条纹1",
    cropImage: "/api/files/garment.jpg", poseResults: ["/api/files/last.jpg"],
    buttonColorChange: { enabled: true, hex: "#C8A06A" },
    colorRegions: [
      { part: "胸部条纹", colorName: "黑色", hex: "#101010", confidence: .95 },
      { part: "袖子条纹", colorName: "黑色", hex: "#121212", confidence: .9 },
      { part: "领口条纹", colorName: "酒红色", hex: "#8B2E3C", confidence: .9 },
      { part: "领口包边", colorName: "黑色", hex: "#101010", confidence: .9 },
    ],
  };
  const selected = { ...color, ...sampledStripeColorPatch(color, { name: "宝蓝色", hex: "#2f5a9e" }) };
  assert.equal(colorwaySwatchHex(selected), "#2F5A9E");
  assert.equal(recolorColorName(selected), "宝蓝色条纹");
  assert.equal(selected.hex, color.hex);
  assert.equal(selected.userConfirmedHex, color.userConfirmedHex);
  assert.equal(selected.status, "stale");
  assert.deepEqual(selected.colorRegions?.map(({ hex }) => hex), ["#2F5A9E", "#2F5A9E", "#8B2E3C", "#101010"]);
  const payload = refreshRecolorPayload(
    { targetColorId: color.id, garmentArea: "上衣", extraRequirements: "同时修改衣身颜色" },
    { targetColors: [selected] } as Project,
  );
  const task = payload.recolorTask;
  assert.equal(task.partOnly, true);
  assert.deepEqual(task.parts.map(({ location }) => location), ["胸部条纹", "袖子条纹"]);
  assert.deepEqual(task.referenceImages, []);
  assert.deepEqual(task.buttons, { mode: "preserve" });
  for (const prompt of [currentRecolorPrompt(task, undefined, 2), currentRecolorEditInstruction(task), currentRecolorQcPrompt({ recolorTask: task } as Job)]) {
    assert.match(prompt, /#2F5A9E/);
    assert.doesNotMatch(prompt, /#D3D3CF|#C8A06A|同时修改衣身颜色/);
  }
  assert.match(currentRecolorQcPrompt({ recolorTask: task } as Job), /未选条纹、底布或边饰被染色时 regionIsolation 为 false/);
  const burgundy = sampledStripeColorPatch(color, { name: "酒红色", hex: "#8B2F3E" }, true);
  assert.deepEqual(burgundy.sampledStripe?.regions, ["领口条纹"]);
  assert.equal(burgundy.trimHex, undefined);
  assert.equal(burgundy.colorRegions?.[0].hex, "#101010");
  assert.throws(
    () => sampledStripeColorPatch(color, { name: "米白色", hex: "#D3D3CF" }, true),
    /无法确定框选颜色对应哪一组/,
  );
  assert.equal(userSelectedMainColorPatch(selected, { name: "红色", hex: "#A00000" }).sampledStripe, undefined);
});
