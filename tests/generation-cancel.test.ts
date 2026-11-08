import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {isJobRunning,isWorkflowGenerating,markOperationsCancelled,isOperationCancelled,releaseOperationCancellation} from "../src/lib/generation-cancel";
import type {Job} from "../src/lib/db";

function job(partial:Partial<Job>):Job{
  return {id:"j",projectId:"p",sku:"s",workflow:"tryon",provider:"",model:"",mode:"standard",inputImages:[],outputImages:[],promptVersion:"",status:"queued",startedAt:new Date().toISOString(),...partial};
}

test("识别运行中的生成任务",()=>{
  assert.equal(isJobRunning(job({phase:"waiting_provider"})),true);
  assert.equal(isJobRunning(job({status:"generating"})),true);
  assert.equal(isJobRunning(job({phase:"success",status:"success"})),false);
  assert.equal(isJobRunning(job({phase:"failed",status:"failed"})),false);
  assert.equal(isJobRunning(job({phase:"interrupted",status:"interrupted"})),false);
});

test("判断某个工作流是否正在生成",()=>{
  const jobs=[job({workflow:"tryon",phase:"downloading"}),job({workflow:"pose",phase:"success",status:"success"})];
  assert.equal(isWorkflowGenerating(jobs,"tryon"),true);
  assert.equal(isWorkflowGenerating(jobs,"pose"),false);
  assert.equal(isWorkflowGenerating(jobs,"recolor"),false);
});

test("取消按任务编号记录：只影响当时存在的任务，之后的新一批不受影响",()=>{
  assert.equal(isOperationCancelled("op-old-1"),false);
  markOperationsCancelled(["op-old-1","op-old-2"]);
  assert.equal(isOperationCancelled("op-old-1"),true);
  assert.equal(isOperationCancelled("op-old-2"),true);
  // 暂停之后重新开始的一批有新的编号，不会被旧的取消牵连。
  assert.equal(isOperationCancelled("op-new-1"),false);
  assert.equal(isOperationCancelled(undefined),false);
  releaseOperationCancellation("op-old-1");
  releaseOperationCancellation("op-old-2");
  assert.equal(isOperationCancelled("op-old-1"),false);
});

const read=(file:string)=>fs.readFileSync(new URL(`../${file}`,import.meta.url),"utf8");

test("重新开始不会清除旧任务的取消，暂停会取消该项目流程里全部排队和运行中的任务",()=>{
  const runner=read("src/lib/job-runner.ts");
  assert.doesNotMatch(runner,/clearGenerationCancellation/);
  assert.doesNotMatch(runner,/markGenerationCancelled/);
  assert.match(runner,/markOperationsCancelled\(\[\.\.\.queuedIds,\.\.\.storedIds\]\)/);
  assert.match(runner,/operation\.status==="queued"\|\|operation\.status==="running"/);
  // 排队期间被暂停的任务不再启动，结束后释放标记。
  assert.match(runner,/if \(isOperationCancelled\(operation\.id\)\) \{\s*await patchOperation\(operation\.id, \{ status: "interrupted"/);
  assert.match(runner,/releaseOperationCancellation\(operation\.id\)/);
});

test("正在生成的任务在每个检查点都会按自己的任务编号停下",()=>{
  const workflow=read("src/lib/workflow.ts");
  assert.doesNotMatch(workflow,/isGenerationCancelled/);
  // 开始前、提交服务商前、结果下载后各一次。
  assert.equal((workflow.match(/isOperationCancelled\(currentOperationId\(\)\)/g)||[]).length>=6,true);
  assert.match(workflow,/排队等服务商名额期间用户可能已暂停：提交前再确认一次/);
  // 生成结束后若已暂停，不再做质检也不回写项目状态。
  assert.match(workflow,/if \(isOperationCancelled\(currentOperationId\(\)\)\) return results;\s*await autoCheckPoseConsistency/);
  assert.match(workflow,/if \(isOperationCancelled\(currentOperationId\(\)\)\) return results;\s*await autoCheckRecolorConsistency/);
  assert.match(workflow,/if \(isOperationCancelled\(currentOperationId\(\)\)\) return firstPass;/);
});
