import test from "node:test";
import assert from "node:assert/strict";
import { genericImageWorkflowRequirement, inferCapabilities } from "../src/lib/model-capability-utils";

test("严格换装默认要求专用能力，但保留已适配的多图编辑模型", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(
      new URL("../src/lib/ai/model-capabilities.ts", import.meta.url),
      "utf8",
    ),
  );
  assert.match(
    source,
    /tryon:\s*\["image-editing",\s*"multi-image",\s*"virtual-tryon"\]/,
  );
  assert.equal(
    inferCapabilities("syc-openai-compatible", "gpt-image-2").includes(
      "virtual-tryon",
    ),
    false,
  );
  assert.equal(
    inferCapabilities("fashn", "tryon-max").includes("virtual-tryon"),
    true,
  );
  // 通用图片服务商不再按模型名放行：源码里不能再出现写死的模型名白名单。
  assert.doesNotMatch(source, /=== "gpt-image-2"/);
  assert.doesNotMatch(source, /\/seedream\/i\.test\(model\)/);
  assert.match(source, /genericImageWorkflowRequirement\(providerType, model\)/);
});

test("通用图片服务商上换装/三姿势/复色不按模型名拦截，只拦明确的纯文字/识别模型", () => {
  const providers = ["syc-openai-compatible", "openai-compatible", "custom", "volcengine", "flux"] as const;
  for (const type of providers) {
    for (const model of ["gpt-image-2", "gpt-image-2.5-sunburst", "grok-imagine-image", "nana-banana-2_sync", "seedream-5-0", "某个没见过的新生图模型"])
      assert.deepEqual(genericImageWorkflowRequirement(type, model), [], `${type}/${model} 应放行`);
  }
  // 能靠模型名区分文字/识别模型的是 SYC、OpenAI 兼容、自定义三类。火山方舟和 FLUX 在工作台里
  // 本来就把整个服务商当作图片服务商，不看模型名（已有行为，不在这次范围内）。
  for (const type of ["syc-openai-compatible", "openai-compatible", "custom"] as const)
    for (const model of ["mix-gpt-5.4", "mix-claude-sonnet-5", "deepseek-chat", "text-embedding-3-small"])
      assert.deepEqual(genericImageWorkflowRequirement(type, model), ["image-editing"], `${type}/${model} 是文字或识别模型，应拦截`);
  // FASHN、BFL、DeepSeek 不适用这条规则，沿用工作流默认要求（换装必须有 Virtual Try-On）。
  for (const type of ["fashn", "bfl", "deepseek"] as const)
    assert.equal(genericImageWorkflowRequirement(type, "任意"), undefined);
});

test("换装生成使用唯一确认资料，不再叠加旧额外要求", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/lib/workflow.ts", import.meta.url), "utf8"),
  );
  assert.match(
    source,
    /buildConfirmedTryOnEditTask\(confirmedSpec, correctionActions\)/,
  );
  const tryon = source.slice(source.indexOf("export async function executeTryon"), source.indexOf("async function autoCheckPose"));
  assert.doesNotMatch(tryon, /optimizePrompt\(|composeTryonDetailRequirements\(|buildProductProtectionPrompt\(/);
});
