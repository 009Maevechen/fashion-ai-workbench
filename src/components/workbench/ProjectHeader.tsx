"use client";
import Link from "next/link";
import type {Project,StepStatus} from "@/lib/db";
import {workbenchSkuHref} from "@/lib/project-navigation";
const STEPS=["商品资料","服装换装","三种姿势","服装复色","最终结果"];
const STATUS_LABEL:Record<StepStatus,string>={not_started:"未开始",ready:"可开始",generating:"生成中",partial_success:"部分成功",awaiting_confirmation:"待确认",confirmed:"已确认",failed:"失败",needs_redo:"细节需重做",stale:"需复核",completed:"已完成"};
export default function ProjectHeader({project,step,onStep}:{project:Project;step:number;onStep:(n:number)=>void}){
  const stateClass=project.status.includes("失败")||project.status.includes("重做")?"failed":project.status.includes("审核")||project.status.includes("确认")?"wait":"success",workbenchHref=workbenchSkuHref(project.sku),status=project.stepStatuses?.[String(step)]||"not_started";
  const mergedHint=status==="failed"||status==="needs_redo"
    ?"查看结果卡片中的失败原因，再选择重试或修改。"
    :(project.dependencyStatus!=="current"||status==="stale")
      ?"上游素材已更新，请复核当前步骤后再继续生成或确认。"
      :"";
  return <section className="project-top studio-project-head"><div className="project-summary"><span className="section-kicker">当前商品 · {STEPS[step-1]}</span><div className="project-title-row"><h1>{project.sku}</h1><span className="studio-product-name">{project.productName}</span><span className={`badge ${stateClass}`}>{project.status}</span></div><div className="project-meta"><span className="current-step-label">步骤 {step}/5 · {STATUS_LABEL[status]}</span><Link href={workbenchHref}>返回商品列表 ↗</Link></div>{mergedHint&&<div className="dependency-warning">{mergedHint}</div>}</div><div className="workflow-stepper" aria-label="商品制作流程">{STEPS.map((name,index)=>{const number=index+1,stepStatus=project.stepStatuses?.[String(number)]||"not_started",done=stepStatus==="confirmed"||stepStatus==="completed";return <button key={name} className={`workflow-step ${number===step?"active":""} ${done?"done":""} ${stepStatus==="failed"||stepStatus==="needs_redo"?"step-failed":""} ${stepStatus==="stale"?"step-stale":""}`} onClick={()=>onStep(number)} aria-current={number===step?"step":undefined} title={number===3||number===4?"支持独立上传素材直接制作":undefined}><span className="dot">{done?"✓":number}</span><span>{name}<small>{STATUS_LABEL[stepStatus]}</small></span></button>})}</div></section>;
}
