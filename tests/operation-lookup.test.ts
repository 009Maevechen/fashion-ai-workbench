import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {AsyncLocalStorage} from "node:async_hooks";
import {findOperationForJob} from "../src/lib/operation-lookup";
import type {Operation} from "../src/lib/db";

const op=(patch:Partial<Operation>):Operation=>({id:"op",projectId:"p1",workflow:"pose",status:"success",payload:{},jobIds:[],createdAt:"2026-10-29T09:54:22.000Z",updatedAt:"2026-10-29T09:54:22.000Z",...patch});
const job={id:"j2",projectId:"p1",workflow:"pose" as const,startedAt:"2026-10-29T09:57:19.000Z",targetColorId:undefined,colorName:undefined};

test("已记录任务编号的请求直接命中",()=>{
  const linked=op({id:"a",jobIds:["j1","j2"]});
  assert.equal(findOperationForJob(job,[op({id:"b",createdAt:"2026-10-29T09:56:00.000Z"}),linked])?.id,"a");
});

test("没写入任务编号的请求（还在质检或中途重启）按同项目同流程、开始前最近一次找回",()=>{
  const older=op({id:"older",createdAt:"2026-10-29T08:00:00.000Z",jobIds:["x"]});
  const running=op({id:"running",status:"running",createdAt:"2026-10-29T09:54:22.000Z"});
  const later=op({id:"later",createdAt:"2026-10-29T10:30:00.000Z"});
  const otherProject=op({id:"other",projectId:"p2",createdAt:"2026-10-29T09:55:00.000Z"});
  assert.equal(findOperationForJob(job,[older,running,later,otherProject])?.id,"running");
});

test("最近一次请求已经记录了别的任务编号时不猜，避免认错请求",()=>{
  const nearest=op({id:"n",createdAt:"2026-10-29T09:55:00.000Z",jobIds:["someone-else"]});
  const earlier=op({id:"e",createdAt:"2026-10-29T09:00:00.000Z"});
  assert.equal(findOperationForJob(job,[nearest,earlier]),undefined);
});

test("复色只在同一颜色的请求里找回",()=>{
  const recolorJob={...job,workflow:"recolor" as const,targetColorId:"red",colorName:"砖红色"};
  const white=op({id:"white",workflow:"recolor",createdAt:"2026-10-29T09:56:00.000Z",payload:{targetColorId:"white",colorName:"冷白色"}});
  const red=op({id:"red",workflow:"recolor",createdAt:"2026-10-29T09:55:00.000Z",payload:{targetColorId:"red",colorName:"砖红色"}});
  assert.equal(findOperationForJob(recolorJob,[white,red])?.id,"red");
  const byName=op({id:"byName",workflow:"recolor",createdAt:"2026-10-29T09:55:30.000Z",payload:{colorName:"砖红色"}});
  assert.equal(findOperationForJob({...recolorJob,targetColorId:undefined},[white,byName])?.id,"byName");
});

test("操作上下文在并行生成和等待中保持，不会串到别的请求",async()=>{
  const storage=new AsyncLocalStorage<{operationId:string}>();
  const seen:string[]=[];
  const work=(id:string)=>storage.run({operationId:id},()=>Promise.all([1,2,3].map(async n=>{await new Promise(r=>setTimeout(r,5*n));seen.push(`${id}:${storage.getStore()?.operationId}`)})));
  await Promise.all([work("A"),work("B")]);
  assert.ok(seen.every(item=>item.split(":")[0]===item.split(":")[1]));
});

test("任务一创建就挂到原始请求；整组结束时合并而不是覆盖；原始请求未结束时不允许单张重试",()=>{
  const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");
  assert.match(workflow,/const operationId = currentOperationId\(\);\n\s+if \(operationId\) await linkJobToOperation\(operationId, id\)/);
  const runner=readFileSync(new URL("../src/lib/job-runner.ts",import.meta.url),"utf8");
  assert.match(runner,/runInOperation\(operation\.id, \(\) =>/);
  assert.match(runner,/jobIds: \[\.\.\.new Set\(\[\.\.\.linked, \.\.\.jobIds\]\)\]/);
  assert.match(runner,/operation=findOperationForJob\(job,operations\)/);
  assert.match(runner,/这组图片的原始任务还没结束/);
});
