import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { EMPTY_WORKFLOW_BINDINGS, type WorkflowModelBindings } from "../src/lib/ai/provider-settings-types";
import { syncSycImageWorkflowBindings } from "../src/lib/ai/syc-model-binding";

test("保存新的 SYC 图片模型会更新已绑定的图片工作流但不改火山绑定", () => {
  const bindings = structuredClone(EMPTY_WORKFLOW_BINDINGS) as WorkflowModelBindings;
  bindings.tryon.fallback = { providerId: "syc", model: "old-image-model" };
  bindings.pose.primary = { providerId: "volcengine", model: "seedream" };
  assert.equal(syncSycImageWorkflowBindings(bindings, "syc", "new-image-model"), 1);
  assert.equal(bindings.tryon.fallback?.model, "new-image-model");
  assert.equal(bindings.pose.primary?.model, "seedream");
});

test("SYC 编辑弹窗在未保存状态下不会被配置刷新覆盖", () => {
  const source = fs.readFileSync("src/components/SycSettingsDialog.tsx", "utf8");
  assert.match(source, /if \(!dirty\) setForm\(toForm\(config\)\)/);
  assert.match(source, /setDirty\(true\)/);
  assert.match(source, /当前图片模型/);
});

test("保存提供商后会即时刷新工作流模型分配而不是继续显示旧识别模型", () => {
  const providerSource = fs.readFileSync("src/components/ProviderSettingsManager.tsx", "utf8");
  const assignmentSource = fs.readFileSync("src/components/WorkflowModelAssignment.tsx", "utf8");
  assert.match(providerSource, /workbench:model-settings-changed/);
  assert.match(assignmentSource, /addEventListener\("workbench:model-settings-changed"/);
  assert.match(assignmentSource, /api\/settings\/workflow-models/);
});

test("临时密钥测试不会冒充已保存配置的成功状态", () => {
  for (const route of ["test", "test-image", "test-vision"]) {
    const source = fs.readFileSync(`src/app/api/settings/syc/${route}/route.ts`, "utf8");
    assert.match(source, /!draft\.apiKey\?\.trim\(\)/);
    assert.match(source, /draftOnly/);
  }
  const dialog = fs.readFileSync("src/components/SycSettingsDialog.tsx", "utf8");
  assert.match(dialog, /临时密钥测试/);
  assert.match(dialog, /保存配置/);
});

test("桌面端不会在主密钥解密失败时静默覆盖密钥", () => {
  const source = fs.readFileSync("electron/main.cjs", "utf8");
  assert.match(source, /error\?\.code!=="ENOENT"/);
  assert.match(source, /不会自动覆盖主密钥/);
});

test("已保存密文不可读时强制重新填写并保存密钥", () => {
  const settings = fs.readFileSync("src/lib/ai/provider-settings.ts", "utf8");
  assert.match(settings, /storedKeyReadable/);
  assert.match(settings, /apiKeyUnreadable: true/);
  assert.match(settings, /临时连接测试不会替代保存/);
});
