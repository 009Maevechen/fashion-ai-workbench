import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { confirmGarmentForProject, confirmedGarmentSourceSignature } from "../src/lib/confirmed-garment";

test("保存新产品图后只用新图识别，并用新资料自动提交实际换装队列", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "auto-tryon-upload-"));
  const settings = { AI_STUDIO_DATA_DIR: path.join(root, "data"), AI_STUDIO_PROCESS_DIR: path.join(root, "images"),
    AI_STUDIO_OUTPUTS_DIR: path.join(root, "images"), AI_STUDIO_LOG_DIR: root, TRYON_PROVIDER: "bfl",
    BFL_API_BASE_URL: "http://127.0.0.1:1", BFL_API_KEY: "offline-only",
    VISION_API_BASE_URL: "http://127.0.0.1:1/v1", VISION_API_KEY: "offline-only", VISION_MODEL: "offline-vision" };
  const before = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
  } });
  t.after(() => {
    hook.deregister();
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  });
  let visionCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /127\.0\.0\.1:1\/v1\/chat\/completions$/);
    const { messages } = JSON.parse(String(init.body));
    assert.equal(messages[1].content.filter((part: { type: string }) => part.type === "image_url").length, 1);
    assert.doesNotMatch(JSON.stringify(messages), /旧白色|旧纽扣特写/);
    const product = messages[1].content[0].text.includes("freshProduct");
    visionCalls++;
    const response = product ? {
      primaryView: "front", hasMultipleGarments: false, freshProduct: { productType: "套装", mainColor: "黑色", usable: true, buttonCountFullyVisible: true },
      fields: { buttonCount: { value: "6", confidence: 0.99, visibility: "visible" } },
    } : {
      garmentSide: "back", personIdentity: "测试", pose: "背面", bodyProportions: "测试", shotType: "全身", composition: "居中",
      cameraAngle: "平视", background: "墙", lighting: "自然光", skinTone: "测试", hairstyle: "测试", faceVisibility: "hidden",
    };
    return Response.json({ choices: [{ message: { content: JSON.stringify(response) } }] });
  });

  const [{ POST: upload }, { POST: autoTryon }, db, storage] = await Promise.all([
    import("../src/app/api/upload/route"), import("../src/app/api/projects/[id]/auto-tryon/route"),
    import("../src/lib/db"), import("../src/lib/ai/storage"),
  ]);
  const jpeg = await sharp({ create: { width: 420, height: 640, channels: 3, background: "#252934" } }).jpeg().toBuffer();
  const p = await db.createProject({ sku: "AUTO-TRYON-TEST", productName: "测试套装", productType: "裤装" });
  const model = await storage.saveOutput(p.sku, "source", "model.jpg", jpeg);
  const oldPhoto = await storage.saveOutput(p.sku, "source", "white.jpg", jpeg);
  const oldDetail = await storage.saveOutput(p.sku, "source", "buttons.jpg", jpeg);
  const oldResult = await storage.saveOutput(p.sku, "tryon", "white-result.jpg", jpeg);
  await db.updateProjectWith(p.id, current => {
    const assets = { ...current.assets, garmentImage: oldPhoto, buttonCloseupImage: oldDetail, modelReferenceImage: model };
    const detailKeys = ["buttonCloseupImage"];
    const confirmedGarmentSpec = confirmGarmentForProject({ ...current, assets }, {
      spec: { productType: "裤装", mainColor: "旧白色", buttonCount: 5, detailKeys },
      revision: 0, sourceSignature: confirmedGarmentSourceSignature({ assets }, detailKeys),
    });
    return { assets, confirmedGarmentSpec, confirmedTryonImage: oldResult,
      assetEvidence: { buttonCloseupImage: { source: "manual", note: "旧纽扣特写", sourceImage: oldDetail,
        confidence: 1, needsReview: false, confirmed: true, reason: "测试", createdAt: current.createdAt } },
      settings: { tryon: { mode: "standard", candidateCount: 1, garmentDescription: "", detailRequirements: "", protectedItems: [] } },
    };
  });
  const form = new FormData();
  form.set("file", new File([new Uint8Array(jpeg)], "new.jpg", { type: "image/jpeg" }));
  form.set("sku", p.sku); form.set("assetKey", "garmentImage"); form.set("projectId", p.id);
  const saved = await upload(new Request("http://localhost/api/upload", { method: "POST", body: form }));
  const photo = await saved.json();
  assert.equal(saved.status, 200, photo.error);
  const newProject = await db.getProject(p.id);
  assert.equal(newProject?.confirmedGarmentSpec, undefined);
  assert.equal(newProject?.assets.buttonCloseupImage, undefined);
  assert.equal(newProject?.assets.modelReferenceImage, model);
  assert.equal(await storage.storedOutputExists(oldResult), true);
  const submit = await autoTryon(new Request("http://localhost/auto-tryon", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sourceImage: photo.enhancedUrl }),
  }), { params: Promise.resolve({ id: p.id }) });
  const accepted = await submit.json();
  assert.equal(submit.status, 202, accepted.error);
  const latest = await db.getProject(p.id);
  assert.equal(latest?.confirmedGarmentSpec?.mainColor, "黑色");
  assert.equal(latest?.confirmedGarmentSpec?.buttonCount, 6);
  assert.deepEqual(latest?.confirmedGarmentSpec?.detailKeys, []);
  let operation = await db.getOperation(accepted.jobId);
  assert.equal(operation?.workflow, "tryon");
  assert.deepEqual(operation?.payload && {
    garmentImage: (operation.payload as Record<string, unknown>).garmentImage,
    modelImage: (operation.payload as Record<string, unknown>).modelImage,
    candidateCount: (operation.payload as Record<string, unknown>).candidateCount,
  }, { garmentImage: photo.enhancedUrl, modelImage: model, candidateCount: 1 });
  // The simulated model asks for a back view with no back photo. Real preflight
  // should stop there without calling image generation or showing a fake result.
  for (let i = 0; i < 100 && operation?.status !== "failed"; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    operation = await db.getOperation(accepted.jobId);
  }
  assert.equal(operation?.status, "failed", operation?.error);
  assert.match(operation?.error || "", /背面/);
  assert.equal(visionCalls, 2);
  // Wait for the runner's final project reconciliation and queued writes.
  const runner = globalThis as typeof globalThis & { __workbenchActiveOperations?: Map<string, string> };
  for (let i = 0; i < 100 && runner.__workbenchActiveOperations?.has(accepted.jobId); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(runner.__workbenchActiveOperations?.has(accepted.jobId), false);
});
