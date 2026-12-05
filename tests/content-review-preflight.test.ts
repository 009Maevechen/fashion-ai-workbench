import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { confirmGarmentForProject, confirmedGarmentSourceSignature } from "../src/lib/confirmed-garment";
import { inferContentReview } from "../src/lib/content-policy";

test("连体塑身衣审核状态真实保存；通过后可入队，拦截前不调用识别、抹除或生图", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "content-review-preflight-"));
  const environment = {
    AI_STUDIO_DATA_DIR: path.join(root, "data"), AI_STUDIO_PROCESS_DIR: path.join(root, "images"),
    AI_STUDIO_OUTPUTS_DIR: path.join(root, "images"), TRYON_PROVIDER: "bfl",
    BFL_API_BASE_URL: "https://example.invalid", BFL_API_KEY: "offline-only",
  };
  const before = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context);
  } });
  t.after(() => {
    hook.deregister();
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw new Error("本测试不得调用第三方服务"); });
  const [{ POST }, { GET, PATCH }, db, workflow, runner] = await Promise.all([
    import("../src/app/api/tryon/route"), import("../src/app/api/projects/[id]/route"),
    import("../src/lib/db"), import("../src/lib/workflow"), import("../src/lib/job-runner"),
  ]);
  const p = await db.createProject({ sku: "XF01866-REGRESSION", productName: "前拉链工字背塑身连体衣", productType: "上衣" });
  const assets = { garmentImage: "/api/files/XF01866-REGRESSION/source/product.jpg", modelReferenceImage: "/api/files/XF01866-REGRESSION/source/model.jpg" };
  const review = inferContentReview({ garmentType: "前拉链工字背塑身连体衣" });
  const spec = confirmGarmentForProject({ ...p, assets }, { spec: { productType: "上衣" }, revision: 0, sourceSignature: confirmedGarmentSourceSignature({ assets }, []) });
  await db.updateProject(p.id, { assets, confirmedGarmentSpec: spec, contentReview: review });
  const input = { projectId: p.id, productType: "上衣" as const, garmentImage: assets.garmentImage, modelImage: assets.modelReferenceImage,
    garmentDescription: "", detailRequirements: "按确认资料换装", face: false, eraseOriginalGarment: true, mode: "standard" as const, candidateCount: 1 };
  const submit = () => POST(new Request("http://localhost/api/tryon", { method: "POST", body: JSON.stringify(input) }));
  const blocked = await submit();
  assert.equal(blocked.status, 400);
  const blockedBody = await blocked.json();
  assert.match(blockedBody.error, /紧身衣.*尚待本地人工复核/);
  assert.match(blockedBody.error, /不会产生生图调用费用/);
  assert.doesNotMatch(blockedBody.error, /可能已扣费/);
  assert.deepEqual(await db.listOperations(p.id), []);
  await assert.rejects(workflow.executeTryon(input), /本地调用前审核/);
  assert.equal(calls, 0);

  const params = { params: Promise.resolve({ id: p.id }) };
  const approved = { ...review, localStatus: "approved" as const, source: "manual" as const, reason: "已核对本次连体服产品图与模特素材" };
  assert.equal((await PATCH(new Request("http://localhost/project", { method: "PATCH", body: JSON.stringify({ contentReview: approved }) }), params)).status, 200);
  const policyBlocked = await submit();
  assert.equal(policyBlocked.status, 400);
  assert.match((await policyBlocked.json()).error, /本地审核已通过.*人工政策确认/);
  assert.equal(calls, 0);
  const ready = { ...approved, providerPolicyAcknowledgements: { bfl: { confirmedAt: new Date().toISOString() } } };
  await PATCH(new Request("http://localhost/project", { method: "PATCH", body: JSON.stringify({ contentReview: ready }) }), params);
  const reloaded = await (await GET(new Request("http://localhost/project"), params)).json();
  assert.deepEqual(reloaded.contentReview, ready);
  await runner.initializeJobState();
  // 保持工作流在本地队列，验证入口可达而不提交任何真实/模拟生图结果。
  const runtime = globalThis as typeof globalThis & { __workbenchActiveOperations?: Map<string, "tryon">; __workbenchOperationQueue?: unknown[] };
  runtime.__workbenchActiveOperations = new Map([["offline-test-hold", "tryon"]]);
  t.after(() => { runtime.__workbenchActiveOperations?.clear(); runtime.__workbenchOperationQueue = []; });
  const accepted = await submit();
  assert.equal(accepted.status, 202, JSON.stringify(await accepted.clone().json()));
  const operation = await db.getOperation((await accepted.json()).jobId);
  assert.equal(operation?.status, "queued");
  assert.equal(operation?.workflow, "tryon");
  assert.equal(calls, 0);
});
