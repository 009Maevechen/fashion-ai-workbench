import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { buildVolcengineRequest } from "../src/lib/ai/provider-contracts";
import { assessImageQuality } from "../src/lib/image-quality-check";
import { checkCorrectionQuality } from "../src/lib/correction-quality";
import { checkOutputDimensions } from "../src/lib/generation-size";

test("复色1K请求与原生返回尺寸一致保存，其他工作流维持现有尺寸", () => {
  const input = { workflow: "recolor" as const, images: ["base"], prompt: "下装改灰", options: { mode: "fast" as const, sku: "test" } };
  assert.equal(buildVolcengineRequest(input, "doubao-seedream-5-0-flash-260915").size, "1K");
  assert.equal(buildVolcengineRequest({ ...input, workflow: "pose" }, "doubao-seedream-5-0-flash-260915").size, "2K");
  assert.equal(checkOutputDimensions(864, 1152, { width: 768, height: 1024 }, true).decision, "accept");
  assert.equal(checkOutputDimensions(1744, 2336, { width: 768, height: 1024 }, true).decision, "accept");
  assert.equal(checkOutputDimensions(1744, 2336, { width: 768, height: 1024 }).decision, "normalize");
});

test("1K按1K尺寸且同尺寸比较清晰度，不把2K到底图尺寸差当失败；低清输出仍拦截", async () => {
  const svg = Buffer.from('<svg width="1536" height="2048"><defs><pattern id="p" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="20" height="20" fill="#888"/><rect width="10" height="10" fill="#ddd"/></pattern></defs><rect width="100%" height="100%" fill="url(#p)"/></svg>');
  const baseline = await sharp(svg).png().toBuffer();
  const output = await sharp(baseline).resize(768, 1024).png().toBuffer();
  const minimum = { width: 729, height: 972 };
  assert.equal((await assessImageQuality(output)).lowResolution, true);
  assert.equal((await assessImageQuality(output, minimum)).lowResolution, false);
  const result = await checkCorrectionQuality(baseline, output, minimum);
  assert.equal(result.passed, true, result.issues.join("；"));
  const small = await sharp(output).resize(384, 512).png().toBuffer();
  assert.equal((await checkCorrectionQuality(baseline, small, minimum)).passed, false);
  const blurred = await sharp(output).blur(15).png().toBuffer();
  assert.equal((await checkCorrectionQuality(baseline, blurred, minimum)).passed, false);
});
