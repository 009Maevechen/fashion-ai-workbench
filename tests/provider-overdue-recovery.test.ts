import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { collectOverdueAlerts } from "../src/lib/ai/provider-model-status";

test("同账号任意生图模型在欠费后取得新成功，会自动解除同账号旧欠费提醒并恢复所有模型可用性", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "provider-overdue-"));
  const dataDir = path.join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const oldDataDir = process.env.AI_STUDIO_DATA_DIR;
  const oldSecret = process.env.PROVIDER_SETTINGS_SECRET;
  process.env.AI_STUDIO_DATA_DIR = dataDir;
  process.env.PROVIDER_SETTINGS_SECRET = "0123456789abcdef0123456789abcdef";

  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(
        specifier === "server-only"
          ? "next/dist/compiled/server-only/empty.js"
          : specifier,
        context,
      );
    },
  });

  t.after(async () => {
    hook.deregister();
    if (oldDataDir === undefined) delete process.env.AI_STUDIO_DATA_DIR;
    else process.env.AI_STUDIO_DATA_DIR = oldDataDir;
    if (oldSecret === undefined) delete process.env.PROVIDER_SETTINGS_SECRET;
    else process.env.PROVIDER_SETTINGS_SECRET = oldSecret;
    await rm(root, { recursive: true, force: true });
  });

  const { encryptProviderSecret } = await import("../src/lib/ai/provider-key-crypto");
  const encryptedApiKey = encryptProviderSecret(
    "sk-test-volcengine",
    crypto.createHash("sha256").update(process.env.PROVIDER_SETTINGS_SECRET!).digest(),
  );

  const overdueError =
    "Seedream 调用失败（HTTP 403）：AccountOverdueError：The request failed because your account has an overdue balance.";
  const providerId = "provider-volc-test";
  await writeFile(
    path.join(dataDir, "model-settings.json"),
    JSON.stringify(
      {
        version: 1,
        apiProviders: [
          {
            id: providerId,
            name: "火山方舟 API",
            type: "volcengine",
            baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
            encryptedApiKey,
            apiKeyMasked: "sk-••••••test",
            defaultModel: "doubao-seedream-5-0-flash-260915",
            enabled: true,
            lastTestStatus: "untested",
            lastImageTestStatus: "untested",
            createdAt: "2026-12-10T00:00:00.000Z",
            updatedAt: "2026-12-27T07:25:33.408Z",
            modelStatuses: {
              "doubao-seedream-5-0-pro-260628": {
                status: "rate_limited",
                checkedAt: "2026-12-18T09:02:08.392Z",
                error: overdueError,
                source: "history",
              },
              "doubao-seedream-5-0-flash-260915": {
                status: "success",
                checkedAt: "2026-12-27T07:25:33.408Z",
                source: "image_test",
              },
            },
          },
        ],
        workflowModelBindings: {
          tryon: {
            primary: {
              providerId,
              model: "doubao-seedream-5-0-flash-260915",
            },
          },
          pose: {
            primary: {
              providerId,
              model: "doubao-seedream-5-0-flash-260915",
            },
          },
          recolor: {
            primary: {
              providerId,
              model: "doubao-seedream-5-0-pro-260628",
            },
          },
          product: {},
          qc: {},
          research: {},
          assistant: {},
          correction: {},
          "prompt-optimize": {},
        },
      },
      null,
      2,
    ),
  );

  const settings = await import("../src/lib/ai/provider-settings");
  const [providers, runtime] = await Promise.all([
    settings.listApiProviders(),
    settings.getWorkflowRuntimeSummary(),
  ]);

  assert.equal(runtime.recolor.primary.configured, true);
  assert.equal(runtime.recolor.primary.usable, true);
  assert.equal(collectOverdueAlerts(providers, runtime).length, 0);

  // 如果再次发生欠费，会重新拦截并提示；随后成功测试会清除欠费状态
  await settings.updateProviderTestResult(
    providerId,
    "image",
    "rate_limited",
    overdueError,
    undefined,
    "doubao-seedream-5-0-pro-260628",
  );
  const blockedRuntime = await settings.getWorkflowRuntimeSummary();
  const blockedProviders = await settings.listApiProviders();
  assert.equal(blockedRuntime.recolor.primary.usable, false);
  assert.equal(blockedRuntime.tryon.primary.usable, false);
  assert.equal(collectOverdueAlerts(blockedProviders, blockedRuntime).length, 1);

  await settings.updateProviderTestResult(
    providerId,
    "image",
    "success",
    undefined,
    undefined,
    "doubao-seedream-5-0-flash-260915",
  );
  const clearedRuntime = await settings.getWorkflowRuntimeSummary();
  const clearedProviders = await settings.listApiProviders();
  assert.equal(clearedRuntime.recolor.primary.usable, true);
  assert.equal(clearedRuntime.tryon.primary.usable, true);
  assert.equal(collectOverdueAlerts(clearedProviders, clearedRuntime).length, 0);
});
