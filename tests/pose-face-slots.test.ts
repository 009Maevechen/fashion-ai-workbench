import assert from "node:assert/strict";
import test from "node:test";
import { normalizePoseFaceSlots, updatePoseFaceSlot } from "../src/lib/pose-face-slots";

test("单独设置任一姿势露脸时仍发送完整三个槽位", () => {
  for (const slot of [1, 2, 3]) {
    const faces = updatePoseFaceSlot([], false, slot, true);
    assert.deepEqual(faces, [1, 2, 3].map((current) => current === slot));
  }
});

test("旧页面发来的短数组或空位按总露脸设置补齐", () => {
  assert.deepEqual(normalizePoseFaceSlots([true], false), [true, false, false]);
  assert.deepEqual(normalizePoseFaceSlots([null, true], false), [false, true, false]);
  assert.deepEqual(normalizePoseFaceSlots(undefined, true), [true, true, true]);
});
