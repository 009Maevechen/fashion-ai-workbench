import assert from "node:assert/strict";
import test from "node:test";
import { resolveConfirmedRecolorSources } from "../src/lib/recolor-sources";

const poses = ["/api/files/a.jpg", "/api/files/b.jpg", "/api/files/c.jpg"];

test("已确认姿势复色默认使用全部姿势图", () => {
  assert.deepEqual(resolveConfirmedRecolorSources({ confirmedPoseImages: poses }), poses);
});

test("取消选择的姿势图不参与复色，其余顺序不变", () => {
  assert.deepEqual(
    resolveConfirmedRecolorSources({ confirmedPoseImages: poses, excludedPoseImages: [poses[1]] }),
    [poses[0], poses[2]],
  );
});

test("商品模特图可单独取消，不影响姿势图", () => {
  const model = "/api/files/model.jpg";
  assert.deepEqual(
    resolveConfirmedRecolorSources({
      confirmedPoseImages: poses,
      confirmedTryonImage: model,
      withModelImage: true,
      excludedPoseImages: [model],
    }),
    poses,
  );
  assert.deepEqual(
    resolveConfirmedRecolorSources({ confirmedPoseImages: poses, confirmedTryonImage: model, withModelImage: true }),
    [...poses, model],
  );
});
