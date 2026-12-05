import test from "node:test";
import assert from "node:assert/strict";
import {canConfirmTryonSelection,canManuallyConfirmJob,isSameTryonConfirmation,tryonCompletionPatch,tryonSubjectFidelityFailurePatch} from "../src/lib/tryon-confirmation";
import type {GarmentConsistencyCheck,Job,Project} from "../src/lib/db";

const image="/api/files/SKU-1/tryon/SKU-1_tryon_02.jpg";
const job=(status:Job["status"],overrides:Partial<Job>={}):Job=>({
  id:"job-2",
  projectId:"project-1",
  sku:"SKU-1",
  workflow:"tryon",
  provider:"provider",
  model:"model",
  mode:"standard",
  inputImages:[],
  outputImages:[image],
  promptVersion:"tryon-v1",
  status,
  startedAt:"2026-01-01T00:00:00.000Z",
  slot:2,
  ...overrides,
});

test("复制产品图模特或残留原服装特征时保留 AI 风险提示但允许人工复核",()=>{
  assert.deepEqual(tryonSubjectFidelityFailurePatch(),{
    status:"failed",
    requestStatus:"failed",
    errorMessage:"AI 换装质检未通过：结果可能残留参考模特原服装特征、复制/更接近服装产品图中的模特，或皮肤质感画质明显低于参考模特图。建议重新生成；图片仍保留，可由用户人工审核后确认",
  });
});
const project=(confirmedTryonImage?:string):Project=>({
  id:"project-1",
  sku:"SKU-1",
  productName:"测试商品",
  productType:"上衣",
  currentStep:2,
  status:"生成中",
  createdAt:"2026-01-01T00:00:00.000Z",
  updatedAt:"2026-01-01T00:00:00.000Z",
  assets:{},
  settings:{},
  stepStatuses:{"1":"confirmed","2":"generating","3":"not_started","4":"not_started","5":"not_started"},
  confirmedTryonImage,
});

test("已选成功候选可在另一候选仍生成时确认",()=>{
  const jobs=[job("success"),job("generating",{id:"job-1",slot:1,outputImages:[]})];
  assert.equal(canConfirmTryonSelection(image,jobs),true);
});

test("有真实输出的 AI 待重做或失败候选允许人工确认",()=>{
  assert.equal(canConfirmTryonSelection(image,[job("needs_redo")]),true);
  assert.equal(canConfirmTryonSelection(image,[job("failed")]),true);
});

test("未完成、无输出、中断或过期的候选不能确认",()=>{
  assert.equal(canConfirmTryonSelection(image,[job("generating")]),false);
  assert.equal(canConfirmTryonSelection(image,[job("failed",{outputImages:[]})]),false);
  assert.equal(canConfirmTryonSelection(image,[job("interrupted")]),false);
  assert.equal(canConfirmTryonSelection(image,[job("success",{dependencyStatus:"stale"})]),false);
});

test("后台候选完成后不会覆盖已经确认的换装步骤",()=>{
  const patch=tryonCompletionPatch(project(image),"awaiting_confirmation");
  assert.equal(patch.stepStatuses?.["2"],"confirmed");
  assert.equal(patch.status,undefined);
});

test("重复确认同一张换装图不会触发下游失效",()=>{
  assert.equal(isSameTryonConfirmation(image,image),true);
  assert.equal(isSameTryonConfirmation(image,"/api/files/SKU-1/tryon/other.jpg"),false);
  assert.equal(isSameTryonConfirmation(undefined,image),false);
});

test("尚未确认时按候选完成情况更新换装步骤",()=>{
  const patch=tryonCompletionPatch(project(),"partial_success");
  assert.equal(patch.stepStatuses?.["2"],"partial_success");
  assert.equal(patch.status,"等待人工确认");
});

test("没有明确姿势不符的已保存结果仍允许人工确认，未完成和过期结果受保护",()=>{
  for(const workflow of ["tryon","pose","recolor","inpaint"] as const){
    for(const status of ["success","needs_review","needs_redo","failed","confirmed"] as const){
      assert.equal(canManuallyConfirmJob(job(status,{workflow}),image),true);
      assert.equal(canManuallyConfirmJob(job(status,{workflow,outputImages:[]}),image),false);
      assert.equal(canManuallyConfirmJob(job(status,{workflow,dependencyStatus:"stale"}),image),false);
    }
    assert.equal(canManuallyConfirmJob(job("generating",{workflow}),image),false);
    assert.equal(canManuallyConfirmJob(job("success",{workflow}),"/api/files/unrelated.png"),false);
  }
});

test("AI 判断姿势不符时，已保存的当前候选仍可人工确认",()=>{
  const check={
    status:"failed",summary:"结果没有跟随参考姿势",issues:[],checkedAt:"2026-12-04T00:00:00Z",
    poseAnatomy:{status:"failed",issues:["参考图双腿交叉，结果双腿并排站立"]},
  } satisfies GarmentConsistencyCheck;
  const failedPose=job("needs_redo",{workflow:"pose",consistencyCheck:check});
  assert.equal(canManuallyConfirmJob(failedPose,image),true);
  assert.equal(canManuallyConfirmJob({...failedPose,status:"success"},image),true);
  assert.equal(canManuallyConfirmJob({...failedPose,dependencyStatus:"stale"},image),false);
  assert.equal(canManuallyConfirmJob({...failedPose,workflow:"tryon"},image),true);
  assert.equal(canManuallyConfirmJob({...failedPose,workflow:"recolor"},image),true);

  const unclear={...check,status:"needs_review",poseAnatomy:{status:"needs_review",issues:["脚部证据不足"]}} satisfies GarmentConsistencyCheck;
  assert.equal(canManuallyConfirmJob({...failedPose,status:"needs_review",consistencyCheck:unclear},image),true);
});

test("同组三姿势返回的重复成片无法作为不同动作确认", () => {
  assert.equal(canManuallyConfirmJob(job("needs_redo", { workflow: "pose", poseDuplicateOfSlot: 1 }), image), false);
  assert.equal(canManuallyConfirmJob(job("needs_redo", { workflow: "tryon", poseDuplicateOfSlot: 1 }), image), true);
});
