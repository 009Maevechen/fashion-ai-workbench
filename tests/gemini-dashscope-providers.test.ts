import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDashScopeImageRequest,
  buildGeminiInteractionRequest,
  dashscopeGenerationEndpoint,
  dashscopeModelsEndpoint,
  geminiInteractionsEndpoint,
  geminiModelsEndpoint,
  parseDashScopeImage,
  parseGeminiInteractionImage,
} from "../src/lib/ai/gemini-dashscope-contracts";
import {
  genericImageWorkflowRequirement,
  inferCapabilities,
} from "../src/lib/model-capability-utils";
import { providerPoseControlCapabilities } from "../src/lib/pose-skeleton";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2X9xQAAAAASUVORK5CYII=";

test("Gemini Nano Banana 2.1 endpoint and request builder", () => {
  assert.equal(
    geminiInteractionsEndpoint("https://generativelanguage.googleapis.com/v1beta"),
    "https://generativelanguage.googleapis.com/v1beta/interactions",
  );
  assert.equal(
    geminiInteractionsEndpoint("https://generativelanguage.googleapis.com"),
    "https://generativelanguage.googleapis.com/v1beta/interactions",
  );
  assert.equal(
    geminiModelsEndpoint("https://generativelanguage.googleapis.com/v1beta/interactions"),
    "https://generativelanguage.googleapis.com/v1beta/models",
  );

  const req = buildGeminiInteractionRequest(
    {
      workflow: "tryon",
      images: [SAMPLE_PNG_DATA_URL],
      prompt: "换装测试",
      options: { mode: "standard", sku: "SKU-1", size: { width: 900, height: 1200 } },
    },
    "gemini-nano-banana-2.1",
  );
  assert.equal(req.model, "gemini-nano-banana-2.1");
  assert.equal(req.input.length, 2);
  assert.deepEqual(req.response_format, {
    type: "image",
    aspect_ratio: "3:4",
    image_size: "1K",
  });

  const parsed = parseGeminiInteractionImage({
    output_image: { type: "image", mime_type: "image/jpeg", data: "QUJD" },
  });
  assert.deepEqual(parsed, { imageBase64: "QUJD", mimeType: "image/jpeg" });
});

test("DashScope Qwen 2.1 Turbo endpoint and request builder", () => {
  assert.equal(
    dashscopeGenerationEndpoint("https://dashscope.aliyuncs.com/api/v1"),
    "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
  );
  assert.equal(
    dashscopeModelsEndpoint("https://dashscope.aliyuncs.com/api/v1"),
    "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
  );

  const req = buildDashScopeImageRequest(
    {
      workflow: "recolor",
      images: [SAMPLE_PNG_DATA_URL],
      prompt: "批量复色测试",
      options: { mode: "standard", sku: "SKU-2", seed: 42, size: { width: 1024, height: 1024 } },
    },
    "qwen-image-2.1-turbo",
  );
  assert.equal(req.model, "qwen-image-2.1-turbo");
  assert.equal(req.input.messages[0].content.length, 2);
  assert.equal(req.parameters.watermark, false);
  assert.equal(req.parameters.size, "1024*1024");
  assert.equal(req.parameters.seed, 42);

  const parsed = parseDashScopeImage({
    output: {
      choices: [
        {
          message: {
            content: [{ image: "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/out.png" }],
          },
        },
      ],
    },
  });
  assert.equal(
    parsed.temporaryImageUrl,
    "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/out.png",
  );
});

test("Capabilities and pose support for gemini and dashscope", () => {
  for (const [type, model] of [
    ["gemini", "gemini-nano-banana-2.1"],
    ["dashscope", "qwen-image-2.1-turbo"],
  ] as const) {
    const caps = inferCapabilities(type, model);
    assert.ok(caps.includes("image-generation"));
    assert.ok(caps.includes("image-editing"));
    assert.ok(caps.includes("multi-image"));
    assert.deepEqual(genericImageWorkflowRequirement(type, model), []);
    assert.equal(providerPoseControlCapabilities(type).multiImageReference, true);
  }
});
