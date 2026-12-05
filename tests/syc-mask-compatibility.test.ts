import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import sharp from "sharp";
import type { ProviderRuntimeConfig } from "../src/lib/ai/provider-settings-types";
import { recolorProviderMask } from "../src/lib/ai/image-mask";
import { restoreOriginalButtons } from "../src/lib/recolor-button-regions";

registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
} });

const runtime: ProviderRuntimeConfig = {
  id: "offline-syc", name: "本机测试", type: "syc-openai-compatible", source: "stored",
  model: "gpt-image-2.5-sunburst", baseUrl: "https://example.invalid/v1", apiKey: "offline-only",
};
const regions = { complete: true as const, confidence: .99, buttons: [{ polygon: [
  { x: .46, y: .2 }, { x: .54, y: .2 }, { x: .54, y: .28 }, { x: .46, y: .28 },
] }] };
const buttonImage = async (background: string, button: string) => sharp(Buffer.from(`<svg width="100" height="100"><rect width="100" height="100" fill="${background}"/><circle cx="50" cy="24" r="3" fill="${button}"/></svg>`)).png().toBuffer();

test("SYC 复色请求不上传不支持的纽扣蒙版，仍在真实生成结果上恢复原始纽扣", async t => {
  const source = await buttonImage("#30251F", "#C8A06A");
  const generated = await buttonImage("#4E3B45", "#EEEEEE");
  const mask = await recolorProviderMask(runtime, regions, 100, 100, source);
  assert.equal(mask, undefined);
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests++;
    assert.equal(url, "https://example.invalid/v1/images/edits");
    const form = init.body as FormData;
    assert.equal(form.has("mask"), false);
    assert.equal(form.getAll("image[]").length, 1);
    assert.equal(form.get("model"), runtime.model);
    return new Response(`event: image_edit.completed\ndata: ${JSON.stringify({ b64_json: generated.toString("base64") })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const { SycImageProvider } = await import("../src/lib/ai/providers/syc/image-provider");
  const result = await new SycImageProvider(runtime).generate({
    workflow: "recolor", images: [`data:image/png;base64,${source.toString("base64")}`], mask,
    prompt: "offline recolor", options: { mode: "standard", sku: "offline" },
  }, runtime.model);
  assert.equal(requests, 1);
  const output = await restoreOriginalButtons(source, Buffer.from(result.imageBase64!, "base64"), regions);
  const pixel = async (x: number, y: number) => [...await sharp(output).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
  assert.deepEqual(await pixel(50, 24), [200, 160, 106]);
  assert.deepEqual(await pixel(50, 70), [78, 59, 69]);
});

test("用户主动的局部蒙版不被静默丢弃，不支持时在提交前拦截", async t => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; throw new Error("不应调用"); });
  await assert.rejects(recolorProviderMask(runtime, regions, 100, 100, Buffer.alloc(0), "explicit-mask"), /不支持蒙版.*尚未提交/);
  const { SycImageProvider } = await import("../src/lib/ai/providers/syc/image-provider");
  await assert.rejects(new SycImageProvider(runtime).generate({
    workflow: "inpaint", images: ["source"], mask: "explicit-mask", prompt: "edit", options: { mode: "standard", sku: "offline" },
  }, runtime.model), /不支持蒙版/);
  assert.equal(requests, 0);
});

test("其他模型保持现有蒙版能力，火山复色不额外上传自动蒙版", async () => {
  const source = await buttonImage("#604020", "white");
  assert.match((await recolorProviderMask({ ...runtime, model: "gpt-image-2" }, regions, 100, 100, source))!, /^data:image\/png;base64,/);
  assert.equal(await recolorProviderMask({ ...runtime, type: "volcengine" }, regions, 100, 100, source), undefined);
  assert.equal(await recolorProviderMask({ ...runtime, model: "gpt-image-2" }, undefined, 100, 100, source, "explicit-mask"), "explicit-mask");
});

test("支持蒙版的模型也不得把错误选区或旧底图移位蒙版提交给生图服务", async () => {
  const provider = { ...runtime, model: "gpt-image-2" };
  const cloth = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#C8A06A" } }).png().toBuffer();
  await assert.rejects(recolorProviderMask(provider, regions, 100, 100, cloth), /无法与周围面料可靠分离/);
  const source = await buttonImage("#604020", "white");
  const moved = await sharp(source).affine([[1, 0], [0, 1]], { idx: 1, background: "#604020" }).png().toBuffer();
  await assert.rejects(recolorProviderMask(provider, regions, 100, 100, source, undefined, moved), /移位或轮廓改变/);
});

test("SYC 上游拒绝保留真实原因与请求编号，只提交一次", async t => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response('event: error\ndata: {"message":"蒙版最多 0 张，请减少后重试。","status_code":400}\n\n', {
      headers: { "content-type": "text/event-stream", "x-oneapi-request-id": "offline-400" },
    });
  });
  const { SycImageProvider } = await import("../src/lib/ai/providers/syc/image-provider");
  await assert.rejects(new SycImageProvider(runtime).generate({
    workflow: "recolor", images: ["data:image/png;base64,b2ZmbGluZQ=="],
    prompt: "offline", options: { mode: "standard", sku: "offline" },
  }, runtime.model), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /HTTP 400.*蒙版最多 0 张/);
    assert.match(error.message, /蒙版 0 张/);
    assert.match(error.message, /offline-400/);
    return true;
  });
  assert.equal(requests, 1);
});
