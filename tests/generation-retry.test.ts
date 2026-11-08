import test from "node:test";
import assert from "node:assert/strict";
import {
  explainGenerationError,
  explainPreSubmissionError,
  explainWorkflowFailure,
  generationCostDisclosure,
  isRetryableGenerationError,
  isSensitiveInputGenerationError,
  normalizeStoredGenerationError,
  providerContentSafetyStage,
} from "../src/lib/generation-retry";

test("明确的客户端或网关中止不会重复生图", () => {
    assert.equal(
      isRetryableGenerationError(
        "SYC 中转站返回的不是有效 JSON（HTTP 499，未知类型）",
      ),
      false,
    );
    assert.equal(isRetryableGenerationError("SYC 请求失败（HTTP 400）"), false);
});

test("网络、超时、限流和服务端错误也不会自动重复生图", () => {
    assert.equal(isRetryableGenerationError("fetch failed"), false);
    assert.equal(isRetryableGenerationError("[Errno 54] Connection reset by peer"), false);
    assert.equal(isRetryableGenerationError("RemoteDisconnected: Remote end closed connection without response"), false);
    assert.equal(isRetryableGenerationError("请求超时"), false);
    assert.equal(isRetryableGenerationError("HTTP 408"), false);
    assert.equal(isRetryableGenerationError("HTTP 429"), false);
    assert.equal(isRetryableGenerationError("HTTP 503"), false);
});

test("失败提示按提交阶段明确披露可能计费且不自动重试", () => {
  assert.match(generationCostDisclosure("not_submitted"), /不会产生生图调用费用/);
  assert.match(generationCostDisclosure("submitted"), /是否已经受理或计费/);
  assert.match(generationCostDisclosure("submitted"), /没有自动重试/);
  assert.match(generationCostDisclosure("result_received"), /很可能已经产生费用/);
  assert.match(
    explainGenerationError("请求超时", "tryon", "submitted"),
    /只能以服务商调用记录和账单为准/,
  );
  assert.match(explainPreSubmissionError("素材缺失"), /不会产生生图调用费用/);
  assert.match(explainWorkflowFailure("商品审核未通过"), /任务中心没有出现对应单张生成任务，不代表没有调用过生图服务/);
  assert.match(explainWorkflowFailure("商品审核未通过"), /可能已扣费的调用/);
});

test("火山敏感输入错误会给出可执行说明并保留 Request ID", () => {
  const raw =
    "Seedream 调用失败（HTTP 400）：The request failed because the input image may contain sensitive information. Request id: 0217909529314668e05db81a26ab4b44637eb56f02aba94c74c86";
  assert.equal(isSensitiveInputGenerationError(raw), true);
  assert.equal(isRetryableGenerationError(raw), false);
  const explained = explainGenerationError(raw, "tryon");
  assert.match(explained, /不是 API Key、网络或模型配置故障/);
  assert.match(explained, /模特参考图和服装产品图/);
  assert.match(explained, /不会修改输入、切换模型、制作替代素材/);
  assert.doesNotMatch(explained, /白底纯服装参考图/);
  assert.match(explained, /0217909529314668e05db81a26ab4b44637eb56f02aba94c74c86/);
});

test("历史任务中的自动白底重提旧说明按当前真实规则展示", () => {
  const old = "换装流程会尝试生成一次合规的白底纯服装参考图后重新提交；若仍失败会停止并保留真实原因，不会绕过平台审核。 火山 Request ID：old-request";
  const normalized = normalizeStoredGenerationError(old);
  assert.match(normalized, /不会修改输入、切换模型、制作替代素材/);
  assert.doesNotMatch(normalized, /会尝试生成/);
  assert.match(normalized, /old-request/);
});

test("姿势内容安全拒绝不会误报自动白底重试", () => {
  const raw =
    "Seedream 调用失败（HTTP 400）：The input image may contain sensitive information. Request id: pose-request";
  const explained = explainGenerationError(raw, "pose");
  assert.match(explained, /内容安全拒绝自动重复提交/);
  assert.doesNotMatch(explained, /换装流程可使用/);
});

test("区分输入图片、输出候选和文字指令的服务商审核阶段", () => {
  assert.equal(providerContentSafetyStage("InputImageRiskDetection"), "input_image");
  assert.equal(providerContentSafetyStage("output image may contain sensitive information"), "output_image");
  assert.equal(providerContentSafetyStage("InputTextRiskDetection"), "input_text");
  assert.match(
    explainGenerationError("output image may contain sensitive information", "pose"),
    /生成候选图/,
  );
});

test("非内容安全错误保留供应商原始原因并补充费用说明", () => {
  const raw = "Seedream 调用失败（HTTP 401）：invalid api key";
  const explained = explainGenerationError(raw, "recolor");
  assert.match(explained, /invalid api key/);
  assert.match(explained, /没有自动重试/);
});
