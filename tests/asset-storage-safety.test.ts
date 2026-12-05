import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("删除单项素材时先清除项目引用，再把文件归档到回收目录",async()=>{
  const source=await readFile(new URL("../src/app/api/projects/[id]/assets/route.ts",import.meta.url),"utf8");
  assert.ok(source.indexOf("await updateProject")<source.indexOf("await moveFileToTrash(url,id)"));
  assert.match(source,/assetImageVersions/);
});

test("清空素材时先持久化项目状态，再批量归档文件",async()=>{
  const source=await readFile(new URL("../src/app/api/projects/[id]/assets/clear/route.ts",import.meta.url),"utf8");
  assert.ok(source.indexOf("await updateProject")<source.indexOf("await moveFilesToTrashStrict"));
  assert.match(source,/assetImageVersions:\{\}/);
});

test("更换产品主图先重置项目引用，再归档旧主图和派生图片",async()=>{
  const source=await readFile(new URL("../src/app/api/upload/route.ts",import.meta.url),"utf8");
  assert.match(source,/assetKey==="garmentImage"\?resetProductPhotoEvidence\(project\)/);
  assert.ok(source.indexOf("await updateProjectWith")<source.lastIndexOf("await moveFileToTrash"));
});

test("重新框选服装主体会让旧 AI 裁图失效并进入可恢复回收目录",async()=>{
  const source=await readFile(new URL("../src/app/api/projects/[id]/tryon-garment-crop/route.ts",import.meta.url),"utf8");
  assert.match(source,/assetEvidence\[assetKey\]\?\.source !== "ai_crop"/);
  assert.match(source,/productVisualAnalysis: undefined/);
  assert.ok(source.indexOf("await updateProject")<source.indexOf("await moveFileToTrash"));
});
