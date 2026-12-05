import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import sharp from "sharp";
import { assessPoseAnatomy } from "../src/lib/pose-anatomy";

const same = { reference: "动作位置相同", result: "动作位置相同", verdict: "matched" };
const hidden = { reference: "在画外", result: "在画外", verdict: "out_of_frame" };
const similar = {
  legStance: { reference: "crossed", result: "crossed" },
  footHeight: { reference: "screen_left_lower", result: "screen_left_lower" },
  head: hidden, torso: same, arms: same, legs: same, feet: same,
};

test("姿势参考交叉迈步、结果并脚，即便手部和总判断相同也必须驳回", () => {
  const check = assessPoseAnatomy({ ...similar,
    legStance: { reference: "crossed", result: "parallel" },
    footHeight: { reference: "screen_left_lower", result: "roughly_level" },
  });
  assert.equal(check.status, "failed");
  assert.match(check.issues[0], /参考图双腿交叉，结果双腿并排站立/);
});

test("双腿看得见时保留交叉、前后脚落点以及明确的膝盖动作差异", () => {
  assert.equal(assessPoseAnatomy(similar).status, "passed");
  assert.equal(assessPoseAnatomy({ ...similar, footHeight: { ...similar.footHeight, result: "screen_right_lower" } }).status, "failed");
  assert.equal(assessPoseAnatomy({ ...similar, legs: { ...same, verdict: "different" } }).status, "failed");
});

test("上半身取景仅验收可见动作，关键分项缺失或模糊必须待复核", () => {
  const upper = { ...similar, legStance: { reference: "out_of_frame", result: "out_of_frame" },
    footHeight: { reference: "not_comparable", result: "not_comparable" }, legs: hidden, feet: hidden };
  assert.equal(assessPoseAnatomy(upper).status, "passed");
  assert.equal(assessPoseAnatomy({ ...upper, arms: undefined }).status, "needs_review");
  assert.equal(assessPoseAnatomy({ ...similar, legs: { ...same, verdict: "unclear" } }).status, "needs_review");
});

test("姿势验收按参考、结果顺序提交原构图和下部放大，旋转后仍保留左右边和脚部", async () => {
  const hook = registerHooks({ resolve(specifier, context, next) {
    return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
  } });
  try {
    const { preparePoseAnatomyImages } = await import("../src/lib/ai/pose-anatomy-check");
    const reference = await sharp({ create: { width: 80, height: 40, channels: 3, background: "green" } })
      .composite([{ input: { create: { width: 20, height: 40, channels: 3, background: "red" } }, left: 0, top: 0 }])
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const result = await sharp({ create: { width: 48, height: 100, channels: 3, background: "blue" } }).png().toBuffer();
    const images = await preparePoseAnatomyImages(reference, result);
    const dimensions = await Promise.all(images.map(async image => {
      const { width, height, orientation } = await sharp(image).metadata();
      assert.equal(orientation, undefined);
      return [width, height];
    }));
    assert.deepEqual(dimensions, [[40, 80], [48, 100], [40, 60], [48, 75]]);
    const pixel = (image: Buffer, left: number, top: number) =>
      sharp(image).extract({ left, top, width: 1, height: 1 }).raw().toBuffer();
    const [fullRed] = await pixel(images[0], 18, 8);
    const [cropRed, cropGreen] = await pixel(images[2], 18, 8);
    assert.ok(fullRed > 200);
    assert.ok(cropGreen > 100 && cropRed < 25);
  } finally {
    hook.deregister();
  }
});
