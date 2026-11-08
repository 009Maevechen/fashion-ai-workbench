import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {findRecoverableOutput} from "../src/lib/output-trash-recovery";

test("可从单文件和批量回收目录中找到最新的素材副本",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"output-trash-recovery-"));
  const parts=["SKU-1","source","color.jpg"];
  const oldFile=path.join(root,".trash","project-old","source","color.jpg");
  const newFile=path.join(root,".trash","project-new",...parts);
  await fs.mkdir(path.dirname(oldFile),{recursive:true});
  await fs.writeFile(oldFile,"old");
  await new Promise(resolve=>setTimeout(resolve,10));
  await fs.mkdir(path.dirname(newFile),{recursive:true});
  await fs.writeFile(newFile,"new");
  assert.equal(await findRecoverableOutput([root],parts),newFile);
  await fs.rm(root,{recursive:true,force:true});
});

test("不存在回收副本时返回空",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"output-trash-recovery-empty-"));
  assert.equal(await findRecoverableOutput([root],["SKU-1","source","missing.jpg"]),undefined);
  await fs.rm(root,{recursive:true,force:true});
});

test("用户主动清空的文件不会被自动恢复回工作台",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"output-trash-intentional-"));
  const parts=["SKU-1","recolor","result.jpg"],batch=path.join(root,".trash","clear-result");
  await fs.mkdir(path.join(batch,"SKU-1","recolor"),{recursive:true});
  await fs.writeFile(path.join(batch,"SKU-1","recolor","result.jpg"),"result");
  await fs.writeFile(path.join(batch,".intentional-delete"),"now");
  assert.equal(await findRecoverableOutput([root],parts),undefined);
  await fs.rm(root,{recursive:true,force:true});
});
