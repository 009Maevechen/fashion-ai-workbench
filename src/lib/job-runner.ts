import "server-only";
import crypto from "node:crypto";
import {addOperation,cancelWorkflowGeneration,getJob,getOperation,getProject,listOperations,markInterruptedJobs,markInterruptedOperations,patchOperation,reconcileGeneratingProjects,type Operation} from "./db";
import type {ModelSlot} from "./ai/provider-settings-types";
import {executePose,executeRecolor,executeTryon} from "./workflow";
import {refineCorrectionRequest} from "./ai/correction-refine";
import type {CorrectionCommandPlan} from "./correction-command";
import {normalizeCorrectionCommandPlan} from "./correction-command";
import type {WorkflowType} from "./ai/types";
import {isOperationCancelled,markOperationsCancelled,releaseOperationCancellation} from "./generation-cancel";
import {usesCurrentWorkflowRuntime,withCurrentWorkflowRuntime} from "./workflow-runtime-version";
import {explainWorkflowFailure} from "./generation-retry";
import {refreshPoseReferencePayload} from "./pose-reference-refresh";
import {refreshRecolorPayload} from "./recolor-task";
import {assertRecolorRound} from "./recolor-round";
import {runInOperation} from "./operation-context";
import {findOperationForJob} from "./operation-lookup";

type JobRuntimeGlobal=typeof globalThis&{
  __workbenchJobStateInitialization?:Promise<void>;
  __workbenchOperationQueue?:Operation[];
  __workbenchActiveOperationCount?:number;
  __workbenchActiveOperations?:Map<string,WorkflowType>;
  __workbenchConsecutiveTryonPriority?:number;
  __workbenchEnqueueTail?:Promise<void>;
};
const MAX_CONSECUTIVE_TRYON_PRIORITY=2;
const jobRuntime=globalThis as JobRuntimeGlobal;
// 一次只展开一个完整工作流。单个工作流本身可能包含 2 至 4 张大图，
// Windows 上再并行多个工作流会让 Node、Sharp 和 Electron 同时争抢内存。
// 复色按色款顺序逐款推进（同款内姿势 1 锚定后，姿势 2/3 并行出图），避免多款同时乱序插队。
const MAX_CONCURRENT_RECOLOR_OPERATIONS=1;
function activeOperationScope(workflow:WorkflowType,payload:Record<string,unknown>){
  if(workflow==="recolor")return `${workflow}:${String(payload.recolorRoundId||"legacy")}:${String(payload.targetColorId||payload.colorName||"unscoped").trim().toLocaleLowerCase("zh-CN")}:slot-${String(payload.slot||"batch")}`;
  if(workflow==="inpaint")return `${workflow}:${String(payload.sourceImageId||payload.sourceImage||payload.maskImage||"unscoped")}`;
  // 换装和三姿势一次操作就是当前项目的一整组生成。跨标签页重复点击时
  // 必须复用正在运行的操作，不能再排一组相同的上游 API 调用。
  return workflow;
}
export async function initializeJobState(){
  if(!jobRuntime.__workbenchJobStateInitialization){
    jobRuntime.__workbenchJobStateInitialization=(async()=>{await markInterruptedJobs();await markInterruptedOperations();await reconcileGeneratingProjects()})().catch(error=>{delete jobRuntime.__workbenchJobStateInitialization;throw error});
  }
  await jobRuntime.__workbenchJobStateInitialization;
}
async function execute(workflow:WorkflowType,payload:unknown){if(workflow==="tryon")return executeTryon(payload as Parameters<typeof executeTryon>[0]);if(workflow==="pose")return executePose(payload as Parameters<typeof executePose>[0]);if(workflow==="inpaint")throw new Error("内部局部重绘已停用，请使用外部局部返修");return executeRecolor(payload as Parameters<typeof executeRecolor>[0])}
async function run(operation: Operation) {
  const createdMs = Date.parse(operation.createdAt);
  const runStartMs = Date.now();
  const queuedMs = Number.isFinite(createdMs) ? Math.max(0, runStartMs - createdMs) : 0;
  try {
    // 排队期间被暂停的任务不再启动，也不会把“已中断”改回“运行中”。
    if (isOperationCancelled(operation.id)) {
      await patchOperation(operation.id, { status: "interrupted", error: "任务已被用户取消" });
      return;
    }
    await patchOperation(operation.id, { status: "running", timing: { queuedMs } });
    const results = await runInOperation(operation.id, () =>
      execute(operation.workflow, operation.payload),
    );
    if (isOperationCancelled(operation.id)) {
      await patchOperation(operation.id, {
        status: "interrupted",
        error: "任务已被用户取消",
      });
      return;
    }
    const jobIds = results.flatMap((result) =>
        "id" in result && typeof result.id === "string" ? [result.id] : [],
      ),
      errors = results.flatMap((result) =>
        "error" in result && result.error ? [String(result.error)] : [],
      ),
      uniqueErrors = [...new Set(errors)],
      errorSummary = uniqueErrors.length
        ? uniqueErrors.length === 1 && errors.length > 1
          ? `共 ${errors.length} 张均失败：${uniqueErrors[0]}`
          : uniqueErrors.join("；")
        : undefined;
    // 任务创建时已逐个挂上；这里合并而不是覆盖，防止丢掉中途已挂上的编号。
    const latestOp = await getOperation(operation.id);
    const linked = latestOp?.jobIds || [];
    const batchTotalMs = Date.now() - runStartMs;
    const savedJobs = await Promise.all([...new Set([...linked, ...jobIds])].map((jobId) => getJob(jobId).catch(() => undefined)));
    const visibleOffsets = savedJobs
      .filter((job): job is NonNullable<typeof job> => Boolean(job?.outputImages?.length && job.finishedAt))
      .map((job) => Math.max(0, Date.parse(job.finishedAt!) - runStartMs))
      .filter((ms) => Number.isFinite(ms));
    const firstVisibleMs = visibleOffsets.length ? Math.min(...visibleOffsets) : undefined;
    await patchOperation(operation.id, {
      status: errors.length === results.length ? "failed" : "success",
      jobIds: [...new Set([...linked, ...jobIds])],
      error: errorSummary,
      timing: {
        queuedMs,
        ...(firstVisibleMs !== undefined ? { firstVisibleMs } : {}),
        batchTotalMs,
        completedCount: visibleOffsets.length,
      },
    });
  } catch (error) {
    if (isOperationCancelled(operation.id)) {
      await patchOperation(operation.id, {
        status: "interrupted",
        error: "任务已被用户取消",
      });
      return;
    }
    await patchOperation(operation.id, {
      status: "failed",
      error: explainWorkflowFailure(
        error instanceof Error ? error.message : "后台任务执行失败",
      ),
    });
  } finally {
    releaseOperationCancellation(operation.id);
    // 后台预检失败时可能还没有单张 Job；仍需把客户端先写入的“生成中”
    // 对账为失败，避免页面永久停在生成状态。
    await reconcileGeneratingProjects();
  }
}
function drainOperationQueue(){
  const queue=jobRuntime.__workbenchOperationQueue??=[];
  jobRuntime.__workbenchOperationQueue=queue;
  const active=jobRuntime.__workbenchActiveOperations??new Map<string,WorkflowType>();
  jobRuntime.__workbenchActiveOperations=active;
  jobRuntime.__workbenchActiveOperationCount=active.size;
  while(queue.length){
    const activeWorkflows=[...active.values()];
    const eligibleIndices:number[]=[];
    for(let i=0;i<queue.length;i+=1){
      const operation=queue[i];
      if(
        active.size===0||(
          operation.workflow==="recolor"&&
          activeWorkflows.every(workflow=>workflow==="recolor")&&
          active.size<MAX_CONCURRENT_RECOLOR_OPERATIONS
        )
      )eligibleIndices.push(i);
    }
    if(!eligibleIndices.length)break;
    // 换装优先获得下一个可用名额，但连续优先达到上限后放行等待最久的非换装任务，防止饥饿。
    const tryonIdx=eligibleIndices.find(i=>queue[i].workflow==="tryon");
    const nonTryonIdx=eligibleIndices.find(i=>queue[i].workflow!=="tryon");
    const consecutive=jobRuntime.__workbenchConsecutiveTryonPriority??0;
    let index=eligibleIndices[0];
    if(tryonIdx!==undefined){
      if(nonTryonIdx!==undefined&&consecutive>=MAX_CONSECUTIVE_TRYON_PRIORITY){
        index=nonTryonIdx;
        jobRuntime.__workbenchConsecutiveTryonPriority=0;
      }else{
        index=tryonIdx;
        jobRuntime.__workbenchConsecutiveTryonPriority=consecutive+1;
      }
    }else{
      jobRuntime.__workbenchConsecutiveTryonPriority=0;
    }
    const [operation]=queue.splice(index,1);
    active.set(operation.id,operation.workflow);
    jobRuntime.__workbenchActiveOperationCount=active.size;
    void run(operation).finally(()=>{
      active.delete(operation.id);
      jobRuntime.__workbenchActiveOperationCount=active.size;
      drainOperationQueue();
    });
  }
}
function schedule(operation:Operation){
  const queue=jobRuntime.__workbenchOperationQueue??=[];
  jobRuntime.__workbenchOperationQueue=queue;
  queue.push(operation);
  drainOperationQueue();
}
async function serializeEnqueue<T>(work:()=>Promise<T>){const previous=jobRuntime.__workbenchEnqueueTail||Promise.resolve();let release!:()=>void;jobRuntime.__workbenchEnqueueTail=new Promise<void>(resolve=>{release=resolve});await previous.catch(()=>{});try{return await work()}finally{release()}}
export async function enqueueWorkflow(workflow:WorkflowType,payload:{projectId:string},idempotencyKey?:string){await initializeJobState();return serializeEnqueue(async()=>{const now=new Date().toISOString();
    const project=workflow==="recolor"?await getProject(payload.projectId):undefined;
    if(workflow==="recolor"&&!project)throw new Error("项目不存在");
    const currentPayload:Record<string,unknown>=withCurrentWorkflowRuntime(project?refreshRecolorPayload(payload as Record<string,unknown>,project):payload);
    const existing=await listOperations(payload.projectId);
    // 第一层：显式幂等键可安全复用已成功请求。
    if(idempotencyKey){const dup=existing.find(item=>item.workflow===workflow&&usesCurrentWorkflowRuntime(item.payload)&&item.payload&&(item.payload as Record<string,unknown>).idempotencyKey===idempotencyKey&&["queued","running","success"].includes(item.status));if(dup)return dup}
    // 第二层：浏览器多标签页、双击或网络重发没有共享前端 busy 状态，服务端仍要
    // 按项目+业务范围拦住重复活动操作。不同复色款仍保留各自独立范围。
    const scope=activeOperationScope(workflow,currentPayload),active=existing.find(item=>item.workflow===workflow&&usesCurrentWorkflowRuntime(item.payload)&&["queued","running"].includes(item.status)&&activeOperationScope(workflow,(item.payload||{}) as Record<string,unknown>)===scope);
    if(active)return active;
    if(workflow==="recolor"&&existing.some(item=>{
      const previous=(item.payload||{}) as Record<string,unknown>;
      return item.workflow==="recolor"&&["queued","running"].includes(item.status)&&
        previous.recolorRoundId===currentPayload.recolorRoundId&&
        previous.targetColorId===currentPayload.targetColorId&&
        (!previous.slot||!currentPayload.slot);
    }))throw new Error("本轮这个色款还有任务在执行，请等它完成后再提交整组或单张，避免重复生成");
    const operation:Operation={id:crypto.randomUUID(),projectId:payload.projectId,workflow,status:"queued",payload:{...currentPayload,idempotencyKey:idempotencyKey||crypto.randomUUID()},jobIds:[],createdAt:now,updatedAt:now};await addOperation(operation);schedule(operation);return operation
  })}
// 暂停某个项目工作流的生图：标记取消、中断未完成任务、从内存队列移除排队操作并对账项目状态。
// 暂停：这个项目、这个流程当前所有排队和正在运行的任务一起取消。正在跑的任务会在下一个检查点
// （每张图开始前、提交服务商前、结果下载后、质检前）停下；已经交给服务商的请求无法收回。
// 取消编号只记当时存在的任务，之后点“开始”会得到全新的一批，旧任务不会恢复。
export async function cancelGeneration(projectId:string,workflow:WorkflowType){
  await initializeJobState();
  const queue=jobRuntime.__workbenchOperationQueue;
  const queuedIds=(queue||[]).filter(operation=>operation.projectId===projectId&&operation.workflow===workflow).map(operation=>operation.id);
  const storedIds=(await listOperations(projectId)).filter(operation=>operation.workflow===workflow&&(operation.status==="queued"||operation.status==="running")).map(operation=>operation.id);
  markOperationsCancelled([...queuedIds,...storedIds]);
  await cancelWorkflowGeneration(projectId,workflow);
  const remaining=jobRuntime.__workbenchOperationQueue;
  if(remaining)jobRuntime.__workbenchOperationQueue=remaining.filter(operation=>!(operation.projectId===projectId&&operation.workflow===workflow));
  // 已从队列移除、永远不会 run 的任务在这里释放标记。
  for(const id of queuedIds)releaseOperationCancellation(id);
  return {cancelled:true}
}
export async function retryOperation(id:string){const operation=await getOperation(id);if(!operation)throw new Error("本地任务不存在");if(operation.status==="queued"||operation.status==="running")throw new Error("任务仍在执行中");if(operation.workflow==="recolor"){const project=await getProject(operation.projectId);if(!project)throw new Error("项目不存在");assertRecolorRound(project,(operation.payload as Record<string,unknown>).recolorRoundId)}return enqueueWorkflow(operation.workflow,operation.payload as {projectId:string})}
export async function retryJob(id:string,modelPreference:ModelSlot="primary",correctionRequest?:string,confirmedPlan?:CorrectionCommandPlan){
  const job=await getJob(id);if(!job)throw new Error("生成任务不存在");
  if(job.phase&&!["success","failed","interrupted"].includes(job.phase))throw new Error("任务仍在执行中");
  if(job.workflow==="recolor"){const project=await getProject(job.projectId);if(!project)throw new Error("项目不存在");assertRecolorRound(project,job.recolorRoundId)}
  const operations=await listOperations(job.projectId),operation=findOperationForJob(job,operations);
  if(!operation)throw new Error("找不到该任务的原始请求，无法安全重试");
  // 原始请求还在跑（例如整组图已出完、正在做生成后质检）时不能单张重试：
  // 同范围的活动请求会被去重复用，点击后不会真的重新生成。
  if(operation.status==="queued"||operation.status==="running")throw new Error("这组图片的原始任务还没结束（可能正在做生成后质检），请等它完成后再重新生成这一张");
  const payload:Record<string,unknown>={...(operation.payload as Record<string,unknown>),slot:job.slot,modelPreference};
  if(job.workflow==="pose"){const current=await getProject(job.projectId);if(current)Object.assign(payload,refreshPoseReferencePayload(payload,current))}
  // 优先沿用用户原始选定的档位；没有已保存档位时保持现有默认行为，避免无故强制切到最慢的精细档。
  const savedMode =
    (operation.payload as Record<string, unknown>)?.mode || job.mode;
  const resolvedRetryMode =
    savedMode === "fast" || savedMode === "standard" || savedMode === "quality"
      ? savedMode
      : job.workflow === "recolor"
        ? "fast"
        : "quality";
  payload.mode = resolvedRetryMode;
  payload.correctionQualityBaseline=job.correctionQualityBaseline||job.outputImages[0]||job.inputImages[0];
  const correction=correctionRequest?.trim();
  if(correction&&!job.outputImages[0])throw new Error("没有已保存的生成结果，无法执行咒语修改，请先重新生成");
  if(correction){
    payload.correctionRequest=correction;
    // 咒语修改同样优先沿用已保存档位（未保存时维持原有默认），并始终继承第一次修改前的画质基线。
    payload.mode=resolvedRetryMode;
    const plan=confirmedPlan?normalizeCorrectionCommandPlan(confirmedPlan,correction):await refineCorrectionRequest(correction);
    payload.correctionPlan=plan;
    if(job.workflow==="inpaint"){
      throw new Error("内部局部重绘已停用，请改用「外部局部返修」继续修改此图");
    }else if(job.workflow==="tryon"){
      payload.modelImage=job.outputImages[0];
    }else if(job.workflow==="pose"){
      payload.sourceImage=job.outputImages[0];
    }else{
      // 咒语的语义是修改用户当前看到的结果。复色旧逻辑会退回姿势母图
      // 重新生成，导致命令看似执行、实际却没有编辑当前复色图。保留同组
      // 其他姿势作为索引，只把当前 slot 替换为已保存结果；画质仍由最早的
      // correctionQualityBaseline 独立验收，避免连续编辑静默变糊。
      const project=await getProject(job.projectId),slot=Math.max(1,job.slot||1),existing=Array.isArray(payload.poseImages)?payload.poseImages.filter((item):item is string=>typeof item==="string"&&Boolean(item)):(project?.confirmedPoseImages||[]),sources=existing.length>=2?[...existing]:Array.from({length:Math.max(2,slot)},()=>job.outputImages[0]);
      while(sources.length<slot)sources.push(job.outputImages[0]);
      sources[slot-1]=job.outputImages[0];
      payload.poseImages=sources.slice(0,4);
      payload.sourceMode="standalone";
      payload.sourceOverride="correction";
    }
  }
  return enqueueWorkflow(job.workflow,payload as unknown as {projectId:string});
}
