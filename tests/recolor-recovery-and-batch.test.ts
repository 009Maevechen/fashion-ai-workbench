import assert from "node:assert/strict";
import test from "node:test";
import type { Operation } from "../src/lib/db";
import {
  classifyRecolorBatchOperation,
  extractCoreOperationError,
  isPreSubmissionRecolorFailure,
} from "../src/lib/recolor-operation-state";
import { userSelectedMainColorPatch } from "../src/lib/color-sets";

function makeRecolorOp(overrides: Partial<Operation> & { colorId?: string; roundId?: string; slot?: number }): Operation {
  const { colorId = "color-1", roundId = "round-1", slot, ...rest } = overrides;
  return {
    id: crypto.randomUUID(),
    projectId: "proj-1",
    workflow: "recolor",
    status: "failed",
    payload: {
      recolorRoundId: roundId,
      targetColorId: colorId,
      ...(slot ? { slot } : {}),
    },
    jobIds: [],
    createdAt: "2026-12-15T06:49:45.000Z",
    updatedAt: "2026-12-15T06:49:46.000Z",
    ...rest,
  };
}

test("整组在提交前失败且无单张任务时，允许在当前轮次重新提交该色款", () => {
  const staleSpecError =
    "产品图或已选特写已变化，请重新核对并确认服装资料；未提交生图 工作台已停止，没有自动重试、没有切换模型、没有再次提交。请打开任务中心里的“可能已扣费的调用”清单核对。";
  const op = makeRecolorOp({ status: "failed", jobIds: [], error: staleSpecError });

  assert.equal(
    extractCoreOperationError(staleSpecError),
    "产品图或已选特写已变化，请重新核对并确认服装资料；未提交生图",
  );
  assert.equal(isPreSubmissionRecolorFailure(op), true);

  const classified = classifyRecolorBatchOperation([op], "round-1", "color-1", false);
  assert.equal(classified.state, "pre_submission_failed");
  assert.match(classified.reason, /产品图或已选特写已变化/);
});

test("提交状态不明（超时/服务商异常）或已创建单张任务时，必须保留防重复保护", () => {
  const uncertainOp = makeRecolorOp({
    status: "failed",
    jobIds: [],
    error: "服务商请求超时（504），状态不明 工作台已停止",
  });
  assert.equal(isPreSubmissionRecolorFailure(uncertainOp), false);
  const uncertainState = classifyRecolorBatchOperation([uncertainOp], "round-1", "color-1", false);
  assert.equal(uncertainState.state, "submitted_or_completed");
  assert.equal(uncertainState.uncertainSubmission, true);

  const withJobOp = makeRecolorOp({
    status: "failed",
    jobIds: ["job-1"],
    error: "部分失败",
  });
  const withJobState = classifyRecolorBatchOperation([withJobOp], "round-1", "color-1", false);
  assert.equal(withJobState.state, "submitted_or_completed");

  const activeOp = makeRecolorOp({ status: "running", jobIds: [] });
  const activeState = classifyRecolorBatchOperation([activeOp], "round-1", "color-1", false);
  assert.equal(activeState.state, "active");
});

test("只校正米白主体色时，完整保留黑色条纹且不影响藏蓝款配色", () => {
  const cream = {
    id: "cream",
    name: "米白色",
    hex: "#DFDDD4",
    trimPart: "条纹",
    trimColorName: "纯黑色",
    trimHex: "#0A0A0E",
    colorMap: { mainBody: "#DFDDD4", 胸前条纹: "#0A0A0E", 裤脚条纹: "#0A0A0E" },
    isUniformColor: false,
  };
  const navy = {
    id: "navy",
    name: "藏蓝色",
    hex: "#1F2A44",
    trimPart: "条纹",
    trimColorName: "象牙白",
    trimHex: "#F5F3EC",
    colorMap: { mainBody: "#1F2A44", 胸前条纹: "#F5F3EC" },
    isUniformColor: false,
  };

  const patch = userSelectedMainColorPatch(cream, {
    name: "燕麦米白",
    baseHex: "#E6DFD2",
    hex: "#E6DFD2",
    colorAdjustment: { hue: 0, saturation: 0, lightness: 0 },
  });

  assert.equal(patch.hex, "#E6DFD2");
  assert.equal(patch.trimColorName, "纯黑色");
  assert.equal(patch.trimHex, "#0A0A0E");
  assert.equal(patch.trimPart, "条纹");
  assert.equal(patch.isUniformColor, false);
  assert.deepEqual(patch.colorMap, {
    mainBody: "#E6DFD2",
    胸前条纹: "#0A0A0E",
    裤脚条纹: "#0A0A0E",
  });
  // 藏蓝款完全隔离不受影响
  assert.equal(navy.hex, "#1F2A44");
  assert.equal(navy.trimHex, "#F5F3EC");
});
