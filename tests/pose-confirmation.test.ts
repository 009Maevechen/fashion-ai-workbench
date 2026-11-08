import test from "node:test";
import assert from "node:assert/strict";
import {mergeConfirmedPoseImages} from "../src/lib/pose-confirmation";

test("重做单个姿势时按槽位替换并保留另外两个已确认姿势", () => {
  const jobs = [
    { slot: 1, outputImages: ["/old-1.jpg"] },
    { slot: 2, outputImages: ["/old-2.jpg"] },
    { slot: 3, outputImages: ["/old-3.jpg"] },
    { slot: 2, outputImages: ["/new-2.jpg"] },
  ];
  assert.deepEqual(
    mergeConfirmedPoseImages(
      ["/old-1.jpg", "/old-2.jpg", "/old-3.jpg"],
      jobs,
      [{ slot: 2, url: "/new-2.jpg" }],
    ),
    ["/old-1.jpg", "/new-2.jpg", "/old-3.jpg"],
  );
});

test("旧记录找不到任务时仍按原确认顺序保留槽位", () => {
  assert.deepEqual(
    mergeConfirmedPoseImages(
      ["/old-1.jpg", "/old-2.jpg"],
      [],
      [{ slot: 1, url: "/new-1.jpg" }],
    ),
    ["/new-1.jpg", "/old-2.jpg"],
  );
});
