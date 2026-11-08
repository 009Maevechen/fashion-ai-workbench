import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {z} from "zod";
import {isTransientQcFailure,lenientList} from "../src/lib/qc-parse";

const issues=lenientList(z.string().min(1).max(1000).transform(value=>value.trim().slice(0,200)),12);

test("质检模型列出超过 12 条问题时只保留前 12 条，不再整份丢弃",()=>{
  const fifteen=Array.from({length:15},(_,i)=>`问题${i+1}`);
  const parsed=z.object({issues}).parse({issues:fifteen});
  assert.equal(parsed.issues.length,12);
  assert.equal(parsed.issues[0],"问题1");
  assert.equal(parsed.issues[11],"问题12");
});

test("夹杂空字符串、非字符串或缺失的条目被跳过，缺失时为空列表",()=>{
  assert.deepEqual(z.object({issues}).parse({issues:["口袋缺失","",42,null,"  袋盖错误 "]}).issues,["口袋缺失","袋盖错误"]);
  assert.deepEqual(z.object({issues}).parse({}).issues,[]);
  assert.deepEqual(z.object({issues}).parse({issues:"不是数组"}).issues,[]);
});

test("对象列表里格式不对的条目被跳过，其余保留",()=>{
  const targets=lenientList(z.object({type:z.enum(["pockets","other"]),description:z.string().min(1),confidence:z.coerce.number().min(0).max(1)}),8);
  const parsed=z.object({targets}).parse({targets:[
    {type:"pockets",description:"后袋缺袋盖",confidence:0.9},
    {type:"未知类型",description:"x",confidence:0.5},
    {type:"other",description:"",confidence:0.5},
    ...Array.from({length:10},()=>({type:"other",description:"车线",confidence:"0.6"})),
  ]});
  assert.equal(parsed.targets.length,8);
  assert.equal(parsed.targets[0].description,"后袋缺袋盖");
  assert.equal(parsed.targets[1].confidence,0.6);
});

test("网关中断与超时可以重试一次，内容和格式问题不重试",()=>{
  for(const message of ["HTTP 499","HTTP 502","HTTP 503","HTTP 504","无法连接模型服务（mix-claude-sonnet-5）：模型服务响应超过 180 秒。仅对确认尚未提交的连接故障重试","fetch failed: terminated","socket hang up"])
    assert.equal(isTransientQcFailure(new Error(message)),true,message);
  for(const message of ["识别模型没有返回有效 JSON","SYC 认证失败：API Key 无效（HTTP 401）","HTTP 400","找不到原产品服装基准图"])
    assert.equal(isTransientQcFailure(new Error(message)),false,message);
});

test("两项质检都改用宽松列表、要求简短回答，并在网关中断时缩小图片再试一次",()=>{
  for(const file of ["../src/lib/ai/garment-consistency.ts","../src/lib/ai/tryon-subject-fidelity.ts"]){
    const source=readFileSync(new URL(file,import.meta.url),"utf8");
    assert.match(source,/issues: lenientList\(/);
    assert.doesNotMatch(source,/\.max\(12\)\n\s+\.default\(\[\]\)/);
    if(file.includes("garment-consistency")){
      assert.match(source,/parsed = await ask\(job\.workflow === "tryon" \? 2048 : 1024\);/);
      assert.match(source,/parsed = await ask\(job\.workflow === "tryon" \? 1400 : 768\);/);
    }else{
      assert.match(source,/parsed = await ask\(1024\);/);
      assert.match(source,/parsed = await ask\(768\);/);
    }
    assert.match(source,/if \(!isTransientQcFailure\(error\)\) throw error;/);
    assert.match(source,/issues 最多 8 条/);
  }
});
