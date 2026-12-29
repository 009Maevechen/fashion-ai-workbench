import type {Job,Project,TargetColor} from "./db";

import {canManuallyConfirmJob,resultWorkflow} from "./tryon-confirmation";
import { jobInRecolorRound } from "./recolor-round";

export function mergeRecolorPoseResults(
  previousResults:string[]|undefined,
  generatedResults:string[],
  retriedSlot?:number,
){
  if(!retriedSlot)return generatedResults;
  return generatedResults.map((url,index)=>url||previousResults?.[index]||"");
}

export function confirmedColorResults(color:TargetColor){
  if(color.confirmedPoseResults)return color.confirmedPoseResults;
  // 兼容旧项目：旧版本只有整套确认，确认后 poseResults 即为人工确认结果。
  return color.status==="confirmed"?(color.poseResults||[]):[];
}

export function mergeConfirmedColorResults(
  color:TargetColor,
  selections:Array<{slot:number;url:string}>,
){
  const expected=color.sourceCount||3;
  const confirmed=Array.from({length:expected},(_,index)=>confirmedColorResults(color)[index]||"");
  for(const {slot,url} of selections){
    if(slot<1||slot>expected)throw new Error(`姿势位置 ${slot} 不在当前颜色套装范围内`);
    confirmed[slot-1]=url;
  }
  return confirmed;
}

export function confirmedRecolorImagesFor(colors:TargetColor[]){
  return [...new Set(colors.flatMap(confirmedColorResults).filter(Boolean))];
}

/**
 * 上游素材变化后任务会被标成 stale，但旧版项目可能仍把这张真实图片明确
 * 保存在当前颜色的 poseResults 槽位中。只有这种“当前集合中的同槽图片”
 * 才允许人工看图后重新确认；其他历史过期图片继续禁止确认。
 */
export function canManuallyConfirmRecolorJob(
  color:TargetColor,
  job:Job|undefined,
  image?:string,
){
  const inRound=job?jobInRecolorRound(job,color.recolorRoundId):true;
  const legacyPersistedInpaint=Boolean(
    job&&job.workflow==="inpaint"&&!job.recolorRoundId&&resultWorkflow(job)==="recolor"&&job.targetColorId===color.id&&job.slot&&image&&job.outputImages.includes(image)&&color.poseResults?.[job.slot-1]===image,
  );
  if(job&&!inRound&&!legacyPersistedInpaint)return false;
  if(canManuallyConfirmJob(job,image))return true;
  if(!job||!image||job.status!=="stale"||job.dependencyStatus!=="stale")return false;
  if(resultWorkflow(job)!=="recolor"||job.targetColorId!==color.id||!job.slot)return false;
  return job.outputImages.includes(image)&&color.poseResults?.[job.slot-1]===image;
}

export function confirmableRecolorImagesForColor(color:TargetColor,jobs:Job[]){
  const expected=color.sourceCount||3;
  const confirmed=confirmedColorResults(color);
  const matching=jobs
    .filter(job=>resultWorkflow(job)==="recolor"&&jobInRecolorRound(job,color.recolorRoundId)&&job.targetColorId===color.id)
    .sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
  return Array.from({length:expected},(_,index)=>{
    const slot=index+1;
    const preferred=color.poseResults?.[index];
    const persistedJob=preferred
      ? matching.find(item=>item.slot===slot&&item.outputImages.includes(preferred)&&canManuallyConfirmRecolorJob(color,item,preferred))
      : undefined;
    const candidates=matching.filter(job=>canManuallyConfirmRecolorJob(color,job)&&(!color.generationStartedAt||job.startedAt>=color.generationStartedAt));
    const job=persistedJob||candidates.find(item=>item.slot===slot);
    const url=preferred&&job?.outputImages.includes(preferred)?preferred:job?.outputImages[0]||"";
    return url&&confirmed[index]!==url?url:"";
  }).filter(Boolean);
}

export function displayRecolorResultForSlot(color:TargetColor,jobs:Job[],slot:number){
  const confirmedUrl=confirmedColorResults(color)[slot-1]||"";
  const persistedUrl=color.poseResults?.[slot-1]||confirmedUrl;
  const allMatching=jobs
    .filter(job=>resultWorkflow(job)==="recolor"&&job.targetColorId===color.id&&job.slot===slot&&(
      jobInRecolorRound(job,color.recolorRoundId)||
      (Boolean(persistedUrl)&&job.workflow==="inpaint"&&job.outputImages.includes(persistedUrl))
    ))
    .sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
  const current=allMatching.filter(job=>!color.generationStartedAt||job.startedAt>=color.generationStartedAt);
  const persistedJob=persistedUrl
    ? allMatching.find(job=>job.outputImages.includes(persistedUrl))
    : undefined;
  const successfulJob=current.find(job=>canManuallyConfirmJob(job)&&Boolean(job.outputImages[0]));
  const job=persistedJob||successfulJob||current[0];
  // 旧版曾把中间失败槽位过滤掉，导致 poseResults 下标前移。只有持久化 URL
  // 确实属于当前槽位时才采用，禁止把姿势2的图片显示到姿势1。
  return {job,url:persistedJob?persistedUrl:(confirmedUrl||successfulJob?.outputImages[0]||"")};
}

export function recolorColorsWithSavedJobs(project:Project,jobs:Job[]){
  return (project.targetColors||[]).map(color=>{
    const bySlot=new Map<number,string>();
    for(const [index,url] of (color.poseResults||[]).entries())if(url)bySlot.set(index+1,url);
    const saved=jobs
      .filter(job=>resultWorkflow(job)==="recolor"&&jobInRecolorRound(job,color.recolorRoundId)&&job.targetColorId===color.id&&canManuallyConfirmJob(job)&&(!color.generationStartedAt||job.startedAt>=color.generationStartedAt))
      .sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
    for(const job of saved)if(job.slot)bySlot.set(job.slot,job.outputImages[0]);
    const expected=color.sourceCount||Math.max(...bySlot.keys());
    const poseResults=Array.from({length:expected},(_,index)=>bySlot.get(index+1)||"");
    const savedCount=poseResults.filter(Boolean).length;
    if(!savedCount)return color;
    const status:TargetColor["status"]=color.status==="confirmed"
      ? "confirmed"
      : savedCount>=expected
        ? "success"
        : "partial_success";
    return {...color,status,sourceCount:expected,poseResults};
  });
}

export function removeRecolorCollectionImage(project:Project,colorId:string,url:string){
  const color=(project.targetColors||[]).find(item=>item.id===colorId);
  if(!color)throw new Error("颜色不存在");
  if(!color.poseResults?.includes(url))throw new Error("该图片不属于当前颜色集合");
  const remaining=color.poseResults.filter(item=>item!==url);
  const status:TargetColor["status"]=remaining.length?"success":color.cropImage||color.hex?"ready":"draft";
  const targetColors=(project.targetColors||[]).map(item=>{
    if(item.id!==colorId)return item;
    const confirmedPoseResults=confirmedColorResults(item).map(value=>value===url?"":value);
    return {...item,poseResults:remaining,confirmedPoseResults,status};
  });
  const hasAnyResult=targetColors.some(item=>item.poseResults?.length);
  return {
    targetColors,
    confirmedRecolorImages:confirmedRecolorImagesFor(targetColors),
    status:project.status==="已完成"?"需要重新审核":project.status,
    stepStatuses:{...project.stepStatuses,"4":hasAnyResult?"completed" as const:"ready" as const,"5":hasAnyResult?"ready" as const:"not_started" as const},
  };
}
