import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { registerHooks } from "node:module";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { buttonLocationJsonSchema, buttonProtectionMask, validateButtonRegions } from "../src/lib/recolor-button-regions";
import type { ProviderRuntimeConfig } from "../src/lib/ai/provider-settings-types";

registerHooks({ resolve(specifier, context, next) {
  return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
} });

const normalized = { complete: true, confidence: .98, reason: "可见五颗服装纽扣", buttons: [47, 68, 91, 114, 138].map(y => ({ polygon: [
  { x: 61 / 120, y: (y - 7) / 210 }, { x: 75 / 120, y: (y - 7) / 210 },
  { x: 75 / 120, y: (y + 7) / 210 }, { x: 61 / 120, y: (y + 7) / 210 },
] })) };
const scaled = (xScale: number, yScale = xScale) => ({ ...normalized, buttons: normalized.buttons.map(b => ({
  polygon: b.polygon.map(p => ({ x: p.x * xScale, y: p.y * yScale })),
})) });

test("五颗纽扣明确使用千分、百分比或实际输入图像素时准确归一化", () => {
  for (const [unit, xs, ys] of [["normalized_1000", 1000, 1000], ["percent", 100, 100], ["pixels", 120, 210]] as const) {
    const result = validateButtonRegions({ ...scaled(xs, ys), coordinateUnit: unit }, { imageSize: { width: 120, height: 210 } });
    assert.equal(result.buttons.length, 5);
    result.buttons.forEach((b, i) => b.polygon.forEach((p, k) => {
      assert.ok(Math.abs(p.x - normalized.buttons[i].polygon[k].x) < 1e-10);
      assert.ok(Math.abs(p.y - normalized.buttons[i].polygon[k].y) < 1e-10);
    }));
  }
  assert.deepEqual(validateButtonRegions(normalized).buttons, normalized.buttons);
});

test("未标单位的越界值不能猜测，明确请求的单位才可补齐协议", () => {
  assert.throws(() => validateButtonRegions(scaled(1000)), /第 1、2、3、4、5 颗纽扣的轮廓坐标无效/);
  assert.equal(validateButtonRegions(scaled(1000), { coordinateUnit: "normalized_1000" }).buttons.length, 5);
  assert.throws(() => validateButtonRegions({ ...scaled(120, 210), coordinateUnit: "pixels", imageWidth: 120, imageHeight: 210 }), /缺少实际输入图片尺寸/);
  assert.throws(() => validateButtonRegions({ ...normalized, coordinateUnit: "unknown" }), /无法识别的坐标单位/);
});

test("错误单位、越界、不完整和低把握不能被归一化为成功或空纽扣", () => {
  assert.throws(() => validateButtonRegions({ ...scaled(1000), coordinateUnit: "normalized" }), /轮廓坐标无效/);
  assert.throws(() => validateButtonRegions({ ...scaled(100000), coordinateUnit: "normalized_1000" }), /轮廓坐标无效/);
  assert.throws(() => validateButtonRegions({ ...scaled(1000), coordinateUnit: "normalized_1000", complete: false }), /尚未全部可靠定位/);
  assert.throws(() => validateButtonRegions({ ...scaled(1000), coordinateUnit: "normalized_1000", confidence: .6 }), /定位把握不足/);
  assert.throws(() => validateButtonRegions({ ...normalized, buttons: [normalized.buttons[0], normalized.buttons[0]] }), /纽扣选区重复/);
  assert.deepEqual(validateButtonRegions({ complete: true, confidence: .98, coordinateUnit: "normalized_1000", buttons: [] }).buttons, []);
});

test("千分坐标通过真实纽扣像素检查，蒙版仍排除矩形角落的面料", async () => {
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  const regions = validateButtonRegions({ ...scaled(1000), coordinateUnit: "normalized_1000" });
  const alpha = await sharp(await buttonProtectionMask(source, regions, 120, 210)).extractChannel(3).raw().toBuffer();
  for (const y of [47, 68, 91, 114, 138]) {
    assert.equal(alpha[y * 120 + 68], 255);
    assert.equal(alpha[(y - 7) * 120 + 61], 0);
  }
});

async function probe(payload: unknown, run: (runtime: ProviderRuntimeConfig, requests: Record<string, unknown>[]) => Promise<void>, detailPayload?: unknown) {
  const requests: Record<string, unknown>[] = [];
  const previous = process.env.AI_STUDIO_LOG_DIR;
  process.env.AI_STUDIO_LOG_DIR = await mkdtemp(path.join(os.tmpdir(), "button-coordinate-offline-"));
  const server = http.createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "application/json" });
    const response = requests.length === 2 && detailPayload !== undefined ? detailPayload : payload;
    res.end(JSON.stringify({ choices: [{ message: { content: typeof response === "string" ? response : JSON.stringify(response) } }] }));
  });
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    await run({ id: "offline", name: "本机定位测试", type: "volcengine", model: "doubao-seed-2-1-pro-260915",
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v3`, apiKey: "offline-key", source: "stored" }, requests);
  } finally {
    if (previous === undefined) delete process.env.AI_STUDIO_LOG_DIR; else process.env.AI_STUDIO_LOG_DIR = previous;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test("实际定位请求携带严格结构和坐标单位，五扣识别一次请求后完成像素验证", async () => {
  const { analyzeRecolorButtons } = await import("../src/lib/ai/recolor-button-protection");
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  await probe({ ...scaled(1000), coordinateUnit: "normalized_1000" }, async (runtime, requests) => {
    const result = await analyzeRecolorButtons(source, runtime);
    assert.equal(result.buttons.length, 5);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].response_format, { type: "json_schema", json_schema: { ...buttonLocationJsonSchema, strict: true } });
    assert.deepEqual(requests[0].thinking, { type: "disabled" });
    assert.match(JSON.stringify(requests[0].messages), /normalized_1000/);
  });
});

test("定位格式异常只发一次，错误用中文解释并保留模型可见依据", async () => {
  const { analyzeRecolorButtons } = await import("../src/lib/ai/recolor-button-protection");
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  await probe({ ...scaled(100000), coordinateUnit: "normalized_1000" }, async (runtime, requests) => {
    await assert.rejects(analyzeRecolorButtons(source, runtime), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /可见五颗服装纽扣/);
      assert.match(error.message, /坐标无效或超出图片范围/);
      assert.match(error.message, /图片生成尚未提交/);
      assert.doesNotMatch(error.message, /too_big|maximum|置信度=|完整性=|\[\s*\{/);
      assert.ok(error.message.length < 300);
      return true;
    });
    assert.equal(requests.length, 1);
  });
  await probe("截断的JSON {", async (runtime, requests) => {
    await assert.rejects(analyzeRecolorButtons(source, runtime), /不是有效 JSON/);
    assert.equal(requests.length, 1);
  });
});

test("其他提供商不收到方舟专用结构化参数", async () => {
  const { requestVisionJson } = await import("../src/lib/ai/vision-chat");
  await probe({ ok: true }, async (runtime, requests) => {
    await requestVisionJson({ ...runtime, type: "openai-compatible" }, "offline-image", "system", "prompt", buttonLocationJsonSchema);
    assert.equal(requests[0].response_format, undefined);
  });
});

test("全图坐标偏移时，局部真实像素复核可修正位置，不能放过漏扣", async () => {
  const { analyzeRecolorButtons } = await import("../src/lib/ai/recolor-button-protection");
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  const coarse = { ...scaled(1000), coordinateUnit: "normalized_1000", buttons: scaled(1000).buttons.map(({ polygon }) => ({
    polygon: polygon.map(({ x, y }) => ({ x: x + 116, y })),
  })) };
  const crop = { left: 58, top: 6, width: 48, height: 169 };
  const detail = { ...normalized, coordinateUnit: "normalized_1000", buttons: normalized.buttons.map(({ polygon }) => ({
    polygon: polygon.map(({ x, y }) => ({ x: (x * 120 - crop.left) / crop.width * 1000, y: (y * 210 - crop.top) / crop.height * 1000 })),
  })) };
  await probe(coarse, async (runtime, requests) => {
    const result = await analyzeRecolorButtons(source, runtime);
    assert.equal(requests.length, 2);
    const messages = requests[1].messages as Array<{ content: Array<{ image_url?: { url: string } }> }>;
    const bytes = Buffer.from(messages[1].content[1].image_url!.url.split(",")[1], "base64");
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width, crop.width);
    assert.equal(meta.height, crop.height);
    const first = result.buttons[0].polygon[0];
    assert.ok(Math.abs(first.x - 61 / 120) < 1e-9 && Math.abs(first.y - 40 / 210) < 1e-9);
  }, detail);
  await probe(coarse, async (runtime, requests) => {
    await assert.rejects(analyzeRecolorButtons(source, runtime), /少于全图识别/);
    assert.equal(requests.length, 2);
  }, { ...detail, buttons: detail.buttons.slice(1) });
});

test("显式纽扣定位模型按模型和轮次隔离缓存，不复用旧识别坐标", async () => {
  const { locateRecolorButtons } = await import("../src/lib/ai/recolor-button-protection");
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  await probe({ ...scaled(1000), coordinateUnit: "normalized_1000" }, async (runtime, requests) => {
    const roundId = crypto.randomUUID();
    const first = await locateRecolorButtons(source, { runtime, roundId });
    assert.equal(first.buttons.length, 5);
    await locateRecolorButtons(source, { runtime, roundId });
    assert.equal(requests.length, 1);
    await locateRecolorButtons(source, { runtime: { ...runtime, model: "another-vision-model" }, roundId });
    assert.equal(requests.length, 2, "换定位模型必须重新识别");
    await locateRecolorButtons(source, { runtime, roundId: crypto.randomUUID() });
    assert.equal(requests.length, 3, "新轮次必须重新识别");
  });
});

test("门襟局部放大复核仅因画幅边缘切断门襟而标 complete=false 但已逐颗定位全部可见纽扣时允许放行", async () => {
  const { analyzeRecolorButtons } = await import("../src/lib/ai/recolor-button-protection");
  const source = await readFile(new URL("./fixtures/recolor-button-location.png", import.meta.url));
  const coarse = { ...scaled(1000), coordinateUnit: "normalized_1000", buttons: scaled(1000).buttons.map(({ polygon }) => ({
    polygon: polygon.map(({ x, y }) => ({ x: x + 116, y })),
  })) };
  const crop = { left: 58, top: 6, width: 48, height: 169 };
  const edgeClippedDetail = {
    ...normalized,
    coordinateUnit: "normalized_1000",
    complete: false,
    confidence: 0.9,
    reason: "门襟局部图清晰可见5颗圆形纽扣，图片底部边缘切断了门襟，因此complete=false，已逐颗独立定位其可见轮廓。",
    buttons: normalized.buttons.map(({ polygon }) => ({
      polygon: polygon.map(({ x, y }) => ({ x: (x * 120 - crop.left) / crop.width * 1000, y: (y * 210 - crop.top) / crop.height * 1000 })),
    })),
  };
  await probe(coarse, async (runtime, requests) => {
    const result = await analyzeRecolorButtons(source, runtime);
    assert.equal(requests.length, 2);
    assert.equal(result.buttons.length, 5);
    assert.equal(result.complete, true);
  }, edgeClippedDetail);
});
