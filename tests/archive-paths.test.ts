import test from "node:test";
import assert from "node:assert/strict";
import {archiveImagePath,uniqueArchivePath} from "../src/lib/archive-paths";

test("ZIP 图片扩展名与保存内容一致",()=>{
  assert.equal(archiveImagePath("pose/01.jpg",Buffer.from("89504e470d0a1a0a","hex")),"pose/01.png");
  assert.equal(archiveImagePath("pose/02.jpg",Buffer.from("ffd8ff00","hex")),"pose/02.jpg");
  assert.equal(archiveImagePath("pose/03.jpg",Buffer.from("524946460000000057454250","hex")),"pose/03.webp");
  assert.throws(()=>archiveImagePath("pose/04.jpg",Buffer.from("invalid")),/不是受支持/);
});

test("ZIP路径首次使用时保持标准文件名",()=>{
  const used=new Set<string>();
  assert.equal(uniqueArchivePath("recolor/黑色/SKU_黑色_pose01.jpg",used),"recolor/黑色/SKU_黑色_pose01.jpg");
});

test("ZIP同名文件按_v2和_v3追加版本",()=>{
  const used=new Set<string>();
  assert.equal(uniqueArchivePath("pose/SKU_original_pose01.jpg",used),"pose/SKU_original_pose01.jpg");
  assert.equal(uniqueArchivePath("pose/SKU_original_pose01.jpg",used),"pose/SKU_original_pose01_v2.jpg");
  assert.equal(uniqueArchivePath("pose/SKU_original_pose01.jpg",used),"pose/SKU_original_pose01_v3.jpg");
});
