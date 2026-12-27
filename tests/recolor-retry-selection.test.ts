import assert from "node:assert/strict";
import test from "node:test";
import type { Job, TargetColor } from "../src/lib/db";
import {
  orderedRetryPlans,
  pickSiblingAnchorForRetry,
  toggleRetrySlotSelection,
  totalRetrySlotCount,
} from "../src/lib/recolor-retry-selection";

test("跨色款勾选重试保持各自槽位并严格按色款顺序输出计划", () => {
  let sel = toggleRetrySlotSelection({}, "wine", 3);
  sel = toggleRetrySlotSelection(sel, "black", 3);
  sel = toggleRetrySlotSelection(sel, "wine", 1);
  assert.equal(totalRetrySlotCount(sel), 3);

  const colors = [
    { id: "black", name: "纯黑色" },
    { id: "oat", name: "燕麦色" },
    { id: "wine", name: "酒红色" },
  ] as TargetColor[];

  const plans = orderedRetryPlans(colors, sel);
  assert.deepEqual(
    plans.map((p) => ({ id: p.color.id, slots: p.slots })),
    [
      { id: "black", slots: [3] },
      { id: "wine", slots: [1, 3] },
    ],
  );

  // 取消勾选后自动移除空色款
  sel = toggleRetrySlotSelection(sel, "black", 3);
  assert.equal(sel.black, undefined);
  assert.equal(totalRetrySlotCount(sel), 2);
});

test("重试时自动选取同一色款未被勾选重做的最佳成片作为设计/颜色锚定参考", () => {
  const color = {
    id: "black",
    name: "纯黑色",
    status: "success",
    poseResults: ["/api/files/SKU/black_p1.jpg", "/api/files/SKU/black_p2.jpg", "/api/files/SKU/black_p3.jpg"],
    confirmedPoseResults: ["", "/api/files/SKU/black_p2.jpg", ""],
  } as TargetColor;

  const jobs = [
    { id: "j1", workflow: "recolor", targetColorId: "black", slot: 1, status: "success", qcStatus: "PASS", outputImages: ["/api/files/SKU/black_p1.jpg"] },
    { id: "j2", workflow: "recolor", targetColorId: "black", slot: 2, status: "confirmed", qcStatus: "PASS", outputImages: ["/api/files/SKU/black_p2.jpg"] },
    { id: "j3", workflow: "recolor", targetColorId: "black", slot: 3, status: "needs_redo", qcStatus: "FAIL", outputImages: ["/api/files/SKU/black_p3.jpg"] },
  ] as Job[];

  // 勾选姿势 3 重试 → 优先采用未勾选且已确认的姿势 2
  assert.equal(pickSiblingAnchorForRetry(color, [3], jobs, 3), "/api/files/SKU/black_p2.jpg");
  // 若姿势 2、3 都勾选重试 → 自动采用未勾选且质检通过的姿势 1
  assert.equal(pickSiblingAnchorForRetry(color, [2, 3], jobs, 3), "/api/files/SKU/black_p1.jpg");
  // 若全部 3 张都勾选重试 → 没有未重做的同款成片，返回 undefined
  assert.equal(pickSiblingAnchorForRetry(color, [1, 2, 3], jobs, 3), undefined);
});
