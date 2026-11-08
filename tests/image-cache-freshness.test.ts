import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {mkdtempSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {registerHooks} from "node:module";
import sharp from "sharp";
import {originalImageUrl,previewUrl,thumbnailUrl} from "../src/lib/image-url";
import {imageSourceVersions} from "../src/lib/image-sources";

const directory=mkdtempSync(path.join(os.tmpdir(),"image-cache-freshness-"));
process.env.AI_STUDIO_DATA_DIR=path.join(directory,"data");
process.env.AI_STUDIO_PROCESS_DIR=path.join(directory,"outputs");
process.env.AI_STUDIO_OUTPUTS_DIR=path.join(directory,"outputs");
registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==="server-only")return nextResolve("next/dist/compiled/server-only/empty.js",context);
  return nextResolve(specifier,context);
}});
let storage:typeof import("../src/lib/ai/storage");
test.before(async()=>{storage=await import("../src/lib/ai/storage")});
const root=path.join(directory,"outputs");
const parts=["SKU-1","recolor","white","result.jpg"];
const source=path.join(root,...parts);
const picture=(background:string)=>sharp({create:{width:32,height:48,channels:3,background}}).png().toBuffer();
test.after(()=>fs.rm(directory,{recursive:true,force:true}));

test("清空旧结果后再次生成同名图片，仍使用全新 URL",async()=>{
  const first=await storage.saveOutput("SKU-1","recolor/white","result.jpg",await picture("red"));
  const firstPath=path.join(root,...first.slice("/api/files/".length).split("/").map(decodeURIComponent));
  await fs.unlink(firstPath);
  const bytes=await picture("blue");
  const second=await storage.saveOutput("SKU-1","recolor/white","result.jpg",bytes);
  assert.notEqual(first,second);
  assert.match(first,/_v/);
  assert.deepEqual(await storage.localImage(second),bytes);
  const longName=await storage.saveOutput("SKU-1","recolor/white",`${"x".repeat(76)}.jpg`,bytes);
  assert.ok(decodeURIComponent(longName.split("/").at(-1)!).length<=80);
  assert.deepEqual(await storage.localImage(longName),bytes);
});

test("旧路径缓存不能覆盖新原图，同路径替换也更新缩略图和大图",async()=>{
  await fs.mkdir(path.dirname(source),{recursive:true});
  await fs.writeFile(source,await picture("red"));
  const cache=path.join(root,".cache","derivatives");
  await fs.mkdir(cache,{recursive:true});
  const legacyHash=crypto.createHash("sha256").update(parts.join("/")).digest("hex");
  await fs.writeFile(path.join(cache,`${legacyHash}-thumbnail-600.jpg`),"stale thumbnail");
  for(const kind of ["thumbnail","preview"] as const){
    await fs.writeFile(source,await picture("red"));
    const before=await storage.readImageDerivative(parts,kind,600);
    const oldColor=(await sharp(before).stats()).dominant;
    assert.ok(oldColor.r>200&&oldColor.b<30);
    await fs.writeFile(source,await picture("blue"));
    const after=await storage.readImageDerivative(parts,kind,600);
    const newColor=(await sharp(after).stats()).dominant;
    assert.ok(newColor.b>200&&newColor.r<30);
    assert.notDeepEqual(before,after);
    assert.deepEqual(await storage.readImageDerivative(parts,kind,600),after);
  }
  await fs.unlink(source);
  await assert.rejects(()=>storage.readImageDerivative(parts,"thumbnail",600),/不存在/);
  await assert.rejects(()=>storage.readImageDerivative(["..","outside.jpg"],"thumbnail",600),/非法/);
});

test("所有显示地址绕过旧浏览器缓存，复制时仍使用正式原图",()=>{
  const original="/api/files/SKU-1/recolor/result.jpg";
  const versions=imageSourceVersions(original);
  for(const url of [thumbnailUrl(original),previewUrl(original),versions.thumbnailSource,versions.previewSource]){
    assert.equal(new URL(url,"http://localhost").searchParams.get("imageVersion"),"2");
    assert.equal(originalImageUrl(url),original);
  }
  assert.equal(versions.masterSource,original);
});

test("文件接口原图和显示图都禁止浏览器缓存，原图丢失时不返回旧缓存",async()=>{
  const {GET}=await import("../src/app/api/files/[...path]/route");
  await fs.writeFile(source,await picture("green"));
  for(const query of ["","?thumbnail=600&imageVersion=2","?preview=960&imageVersion=2"]){
    const response=await GET(new Request(`http://localhost/api/files/${parts.join("/")}${query}`),{params:Promise.resolve({path:parts})});
    assert.equal(response.status,200);
    assert.match(response.headers.get("cache-control")||"",/no-store/);
    const color=(await sharp(Buffer.from(await response.arrayBuffer())).stats()).dominant;
    assert.ok(color.g>100&&color.r<30&&color.b<30);
  }
  await fs.unlink(source);
  const response=await GET(new Request(`http://localhost/api/files/${parts.join("/")}?thumbnail=600`),{params:Promise.resolve({path:parts})});
  assert.equal(response.status,404);
});
