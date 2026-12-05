import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import type { Job, Project } from "../src/lib/db";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pose-reference-crop-"));
process.env.AI_STUDIO_DATA_DIR = path.join(root, "data");
process.env.AI_STUDIO_PROCESS_DIR = path.join(root, "process");
process.env.AI_STUDIO_OUTPUTS_DIR = path.join(root, "outputs");
const hook = registerHooks({ resolve(specifier, context, next) {
  return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
} });
test.after(() => {
  hook.deregister();
  fs.rmSync(root, { recursive: true, force: true });
});

test("商品图裁剪只替换一个姿势参考并同步继承组，保留历史图片和其他槽位", async () => {
  const db = await import("../src/lib/db");
  const { saveOutput, localImage } = await import("../src/lib/ai/storage");
  const { POST } = await import("../src/app/api/projects/[id]/pose-references/crop/route");
  const project = await db.createProject({ sku: "POSE-CROP", productName: "测试裤装", productType: "裤装" });
  const { id, sku } = project;
  const at = "2026-12-04T00:00:00.000Z";
  const image = await sharp({ create: { width: 160, height: 240, channels: 3, background: "blue" } }).jpeg().toBuffer();
  const [main, front, model, first, second, third] = await Promise.all(
    ["main", "front", "model", "first", "second", "third"].map(name => saveOutput(sku, "source", `${name}.jpg`, image)),
  );
  const group: NonNullable<Project["sheinPoseReference"]> = {
    productUrl: "https://shein.example/product", productTitle: "示例", searchQuery: "裤装", salesText: "", observedAt: at,
    sourceImageUrls: ["one", "two", "three"], savedImagePaths: [first, second, third], poseDescriptions: ["一", "二", "三"],
    templateType: "production_4", groupId: "group", version: 4, confirmedAt: at,
    modelReferencePath: model, productionImagePaths: [model, first, second, third], productionSourceImageUrls: ["model", "one", "two", "three"],
    slotLocks: [true, true, true, false],
    slotSources: ["model", "one", "two", "three"].map(sourceUrl => ({ kind: "shein", sourceUrl, rightsNote: "来源说明" })),
  };
  await db.updateProject(id, {
    assets: { modelReferenceImage: model, garmentImage: main, productFrontImage: front, poseReferenceImages: [first, second, third] },
    settings: { pose: { mode: "standard", face: false, shotType: "全身", background: true, detailRequirements: "", sourceMode: "confirmed",
      referenceMode: "library", poseInstructions: ["一", "二", "三"], referenceAnalyses: [first, second, third].map(referenceImage => ({ referenceImage, instruction: "识别说明" }) as NonNullable<NonNullable<Project["settings"]["pose"]>["referenceAnalyses"]>[number]) } },
    selectedPoseTemplateGroupId: "old-library",
    poseReviewStates: { "1": "approved", "2": "approved", "3": "pending" },
    sheinPoseReference: group,
    confirmedPoseImages: ["confirmed-second"],
  });
  const prior = (jobId: string, slot: number): Job => ({ id: jobId, projectId: id, sku, workflow: "pose", slot, status: "success",
    startedAt: at, provider: "local-test", model: "local-test", mode: "standard", inputImages: [],
    outputImages: [jobId], promptVersion: "test" });
  await db.addJob(prior("confirmed-second", 2));
  await db.addJob(prior("old-second", 2));
  await db.addJob(prior("old-third", 3));

  const body = { poseIndex: 2, sourceAssetKey: "productFrontImage", sourceImage: front,
    region: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } };
  const crop = (patch = {}) => POST(new Request("http://localhost/api/projects/crop", {
    method: "POST", body: JSON.stringify({ ...body, ...patch }),
  }), { params: Promise.resolve({ id }) });
  assert.match((await (await crop({ sourceImage: main })).json()).error, /商品图已更换/);
  assert.equal((await crop({ region: { x: 0.5, y: 0, width: 0.7, height: 0.5 } })).status, 400);
  assert.match((await (await crop()).json()).error, /已锁定/);
  await db.updateProject(id, { sheinPoseReference: { ...group, slotLocks: [true, true, false, false] } });
  await db.addOperation({ id: "queued-pose", projectId: id, workflow: "pose", status: "queued", payload: {}, jobIds: [], createdAt: at, updatedAt: at });
  assert.match((await (await crop()).json()).error, /姿势任务在运行或排队/);
  await db.patchOperation("queued-pose", { status: "interrupted" });

  const response = await crop();
  assert.equal(response.status, 200);
  const { url } = await response.json() as { url: string };
  assert.match(url, /\/pose-references\/product-pose-crop-2_/);
  const { width, height } = await sharp(await localImage(url)).metadata();
  assert.deepEqual([width, height], [80, 120]);
  assert.deepEqual(await localImage(second), image);
  const current = await db.getProject(id);
  assert.deepEqual(current?.assets.poseReferenceImages, [first, url, third]);
  assert.equal(current?.assets.productFrontImage, front);
  assert.equal(current?.assets.garmentImage, main);
  assert.equal(current?.selectedPoseTemplateGroupId, undefined);
  assert.deepEqual(current?.poseReviewStates, { "1": "approved", "2": "pending", "3": "pending" });
  assert.equal(current?.settings.pose?.referenceMode, "upload");
  assert.deepEqual(current?.settings.pose?.poseInstructions, ["一", "", "三"]);
  assert.deepEqual(current?.settings.pose?.referenceAnalyses?.map(analysis => analysis.referenceImage), [first, third]);
  assert.deepEqual(current?.sheinPoseReference?.productionImagePaths, [model, first, url, third]);
  assert.deepEqual(current?.sheinPoseReference?.productionSourceImageUrls, ["model", "one", "", "three"]);
  assert.equal(current?.sheinPoseReference?.slotSources?.[2]?.kind, "manual");
  assert.deepEqual(current?.sheinPoseReference?.slotLocks, [true, true, false, false]);
  assert.equal(current?.sheinPoseReference?.version, 5);
  assert.equal(current?.sheinPoseReference?.confirmedAt, undefined);
  assert.deepEqual(current?.confirmedPoseImages, ["confirmed-second"]);
  assert.equal((await db.getJob("confirmed-second"))?.status, "success");
  assert.equal((await db.getJob("old-second"))?.status, "stale");
  assert.equal((await db.getJob("old-third"))?.status, "success");
});
