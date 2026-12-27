import type {Job,Project} from "./db";

export const ACTIVE_JOB_STATUSES=new Set(["queued","generating"]);
export function isActiveJob(job:Pick<Job,"status">){return ACTIVE_JOB_STATUSES.has(job.status)}
export function hasActiveProjectGeneration(project:Pick<Project,"status"|"stepStatuses"|"targetColors">){
  return project.status==="生成中"
    ||Object.values(project.stepStatuses||{}).some(status=>status==="generating")
    ||(project.targetColors||[]).some(color=>color.status==="generating");
}
const STATUS:Record<string,string>={idle:"尚未开始",queued:"排队中",generating:"正在生成",success:"生成成功",needs_review:"需要人工复核",needs_redo:"需要重做",confirmed:"已确认",failed:"生成失败",interrupted:"已中断",stale:"需要重新审核"};
const PHASE:Record<string,string>={queued:"排队中",uploading:"正在上传素材",submitting:"正在提交模型",waiting_provider:"等待模型返回",downloading:"正在下载图片",validating:"正在检查图片",optimizing:"正在优化图片",saving:"正在保存图片",qc_queued:"已出图 · 待质检",qc_running:"已出图 · 质检中"};
/** 任务中心里说清楚是哪一张：复色写明颜色、第几张和对应姿势；复色的源图来自换装图时标为商品模特图。 */
export function taskSubjectLabel(job:Pick<Job,"workflow"|"slot"|"colorName"|"inputImages">){
  const slot=job.slot&&job.slot>0?job.slot:undefined;
  if(job.workflow==="recolor"){
    const fromTryon=(job.inputImages?.[0]||"").includes("/tryon/");
    const which=slot?`第${slot}张 · ${fromTryon?"商品模特图":`姿势${slot}`}`:"";
    return [job.colorName?.trim()||"未命名颜色",which].filter(Boolean).join(" · ");
  }
  if(job.workflow==="pose")return slot?`姿势${slot}`:"";
  if(job.workflow==="tryon")return slot?`候选${String(slot).padStart(2,"0")}`:"";
  return slot?`第${slot}张`:"";
}
export function taskPresentation(job:Pick<Job,"status"|"phase">){
  const active=isActiveJob(job);
  const label=active?(PHASE[job.phase||""]||STATUS[job.status]):STATUS[job.status];
  const tone=active?"running":["failed","interrupted","needs_redo"].includes(job.status)?"failed":["success","confirmed"].includes(job.status)?"success":"review";
  return {label:label||"需要确认状态",tone,active};
}
