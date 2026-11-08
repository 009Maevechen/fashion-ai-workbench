import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";

// 全部写入指向临时目录，绝不碰真实的 Application Support 数据。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "db-mutate-isolation-"));
process.env.AI_STUDIO_DATA_DIR = path.join(root, "data");
process.env.AI_STUDIO_OUTPUTS_DIR = path.join(root, "outputs");
process.env.AI_STUDIO_PROCESS_DIR = path.join(root, "process");

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") return nextResolve("next/dist/compiled/server-only/empty.js", context);
  return nextResolve(specifier, context);
} });

let dbModule: Promise<typeof import("../src/lib/db")> | undefined;
const loadDb = () => (dbModule ??= import("../src/lib/db"));

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const job = (id: string) => ({
  id, projectId: "p1", sku: "SKU-1", workflow: "recolor", provider: "x", model: "m", mode: "standard",
  inputImages: [], outputImages: [], promptVersion: "v", status: "queued", startedAt: new Date().toISOString(),
}) as unknown as import("../src/lib/db").Job;

test("一次存档失败只影响它自己，之后的存档照常执行", async () => {
  const db = await loadDb();
  await db.addJob(job("j1"));
  await assert.rejects(
    () => db.updateProject("no-such-project", { status: "x" } as never),
    /商品项目不存在/,
  );
  // 修复前：上面那次失败会让共享队列永久失败，下面每一次写入都会重复抛同一个错误。
  await db.addJob(job("j2"));
  await db.patchJob("j2", { status: "success" });
  const ids = (await db.listJobs()).map((item) => item.id).sort();
  assert.deepEqual(ids, ["j1", "j2"]);
  assert.equal((await db.getJob("j2"))?.status, "success");
});

test("失败的修改不会落盘：数据文件内容保持不变", async () => {
  const db = await loadDb();
  const file = path.join(process.env.AI_STUDIO_DATA_DIR!, "store.json");
  await db.addJob(job("j-keep"));
  const before = fs.readFileSync(file, "utf8");
  await assert.rejects(() => db.updateProject("no-such-project", { status: "x" } as never), /商品项目不存在/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("多个写入同时排队时，中间一个失败不影响前后的写入", async () => {
  const db = await loadDb();
  const results = await Promise.allSettled([
    db.addJob(job("j3")),
    db.updateProject("no-such-project", { status: "x" } as never),
    db.addJob(job("j4")),
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.equal(results[2].status, "fulfilled");
  const ids = (await db.listJobs()).map((item) => item.id);
  assert.ok(ids.includes("j3") && ids.includes("j4"));
});

test("更新一个已经不存在的任务或操作：忽略，不抛错，也不卡住后面的存档", async () => {
  const db = await loadDb();
  assert.equal(await db.patchJob("job-was-cleared", { phase: "downloading" }), undefined);
  assert.equal(await db.patchOperation("op-was-cleared", { status: "running" }), undefined);
  await db.addJob(job("j5"));
  assert.ok((await db.listJobs()).some((item) => item.id === "j5"));
});
