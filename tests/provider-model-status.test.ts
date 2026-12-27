import test from "node:test";
import assert from "node:assert/strict";
import {
  blocksImageGeneration,
  classifyProviderModelError,
  collectOverdueAlerts,
  isOverdueBalanceError,
  modelAccessLabel,
  normalizeStoredProviderStatus,
  providerEffectiveImageState,
  workflowModelBlockReason,
} from "../src/lib/ai/provider-model-status";

test("火山模型不存在或账号未开通会被识别并阻止重复提交", () => {
  const status = classifyProviderModelError(
    "HTTP 404: model or endpoint doubao does not exist or you do not have access",
  );
  assert.equal(status, "model_not_found");
  assert.equal(blocksImageGeneration(status), true);
  assert.equal(
    modelAccessLabel({ configured: true, usable: false, accessStatus: status }),
    "账号未开通此模型",
  );
});

test("图片额度不足会被识别并阻止重复请求", () => {
  const status = classifyProviderModelError("HTTP 429: no available image quota");
  assert.equal(status, "rate_limited");
  assert.equal(blocksImageGeneration(status), true);
});

test("HTTP 403 账户逾期余额应识别为额度问题而不是密钥失效", () => {
  const error =
    "Seedream 调用失败（HTTP 403）：The request failed because your account has an overdue balance.";
  assert.equal(classifyProviderModelError(error), "rate_limited");
  assert.equal(normalizeStoredProviderStatus("auth_failed", error), "rate_limited");
});

test("普通网络失败会保留真实失败状态但允许用户再次发起", () => {
  const status = classifyProviderModelError("fetch failed: socket hang up");
  assert.equal(status, "failed");
  assert.equal(blocksImageGeneration(status), false);
});

test("Request ID 内含 404 不得误判为模型不存在",()=>{
  const error="Seedream 调用失败（HTTP 400）：The input text may contain sensitive information. Request id: 021792404398166301882a34d7ebe490413419f66f1eeeeeb34de";
  assert.equal(classifyProviderModelError(error),"failed");
  assert.equal(normalizeStoredProviderStatus("model_not_found",error),"failed");
  assert.equal(blocksImageGeneration(normalizeStoredProviderStatus("model_not_found",error)),false);
});

test("真实 HTTP 404 仍会阻止不存在的模型",()=>{
  assert.equal(classifyProviderModelError("Seedream 调用失败（HTTP 404）：model does not exist"),"model_not_found");
});

test("本地图片文件缺失不会被当成模型不存在", () => {
  assert.equal(
    classifyProviderModelError(
      "图片文件不存在或保存位置已失效 生图请求尚未提交给服务商，本次不会产生生图调用费用。",
    ),
    "failed",
  );
  assert.equal(classifyProviderModelError("ENOENT: no such file or directory"), "failed");
  assert.equal(
    classifyProviderModelError("HTTP 404：model does not exist"),
    "model_not_found",
  );
});

test("欠费状态会在模型标签、工作流拦截文案与全局告警中明确提示", () => {
  const overdueError =
    "Seedream 调用失败（HTTP 403）：AccountOverdueError：The request failed because your account has an overdue balance.";
  assert.equal(isOverdueBalanceError(overdueError), true);
  assert.equal(
    modelAccessLabel({
      configured: true,
      usable: false,
      accessStatus: "rate_limited",
      accessError: overdueError,
    }),
    "账号欠费（余额不足）",
  );
  const blockReason = workflowModelBlockReason(
    {
      configured: true,
      usable: false,
      providerName: "火山方舟 API",
      model: "doubao-seedream-5-0-pro-260628",
      accessStatus: "rate_limited",
      accessError: overdueError,
    },
    "请先配置复色模型",
  );
  assert.match(blockReason, /账号已欠费/);
  assert.doesNotMatch(blockReason, /请先配置复色模型/);

  const effective = providerEffectiveImageState({
    enabled: true,
    lastTestStatus: "untested",
    lastImageTestStatus: "rate_limited",
    lastImageTestError: overdueError,
    lastVisionTestStatus: "untested",
  });
  assert.equal(effective.overdue, true);
  assert.equal(effective.status, "rate_limited");

  const alerts = collectOverdueAlerts(
    [
      {
        name: "火山方舟 API",
        enabled: true,
        lastTestStatus: "untested",
        lastImageTestStatus: "rate_limited",
        lastImageTestError: overdueError,
        lastVisionTestStatus: "untested",
      },
    ],
    {
      recolor: {
        primary: {
          slot: "primary",
          configured: true,
          usable: false,
          providerName: "火山方舟 API",
          providerType: "volcengine",
          model: "doubao-seedream-5-0-pro-260628",
          source: "stored",
          accessStatus: "rate_limited",
          accessError: overdueError,
        },
        fallback: {
          slot: "fallback",
          configured: false,
          providerName: "未配置",
          providerType: "",
          model: "",
          source: "none",
          accessStatus: "untested",
          usable: false,
        },
      },
    },
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].providerName, "火山方舟 API");
  assert.deepEqual(alerts[0].workflows, ["服装复色"]);
});
