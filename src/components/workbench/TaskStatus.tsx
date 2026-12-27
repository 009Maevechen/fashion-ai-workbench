"use client";

import {useEffect,useState} from "react";
import type {Job} from "@/lib/db";
import {isActiveJob,taskPresentation} from "@/lib/task-presentation";
import {ProgressIndicator} from "@/components/ui/StudioUI";

export function TaskStatus({job}:{job:Pick<Job,"status"|"phase">}){const state=taskPresentation(job);return <span className={`studio-task-status ${state.tone}`}>{state.active&&<i className="studio-spinner" aria-hidden="true"/>}{state.label}</span>}

export function BatchQueue({jobs}:{jobs:Job[]}){
  const active=jobs.filter(isActiveJob),[now,setNow]=useState<number|null>(null);
  useEffect(()=>{if(!active.length)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[active.length]);
  if(!active.length)return null;
  const completed=jobs.filter(job=>["success","needs_review","needs_redo","confirmed"].includes(job.status)).length;
  const earliest=Math.min(...active.map(job=>Date.parse(job.startedAt)).filter(Number.isFinite));
  const elapsed=now!==null&&Number.isFinite(earliest)?Math.max(0,Math.floor((now-earliest)/1000)):null;
  return <section className="studio-queue" aria-label="当前任务队列"><div><b>{active.length} 项任务进行中</b><span suppressHydrationWarning>{completed} 项已返回{elapsed!==null?` · 已等待 ${Math.floor(elapsed/60)}分${elapsed%60}秒`:""}</span></div><ProgressIndicator label={taskPresentation(active[0]).label}/><small>任务在后台继续；可在任务中心查看或取消。</small></section>;
}

export function DraftSaveIndicator(){
  const [state,setState]=useState<{status:string;error?:string}>();
  useEffect(()=>{const handler=(event:Event)=>setState((event as CustomEvent).detail);window.addEventListener("workbench:draft-status",handler);return()=>window.removeEventListener("workbench:draft-status",handler)},[]);
  return state?<span className={`studio-save-status ${state.status}`} role="status" title={state.error}>{state.status==="saving"?"正在保存…":state.status==="failed"?`保存失败：${state.error||"请重试"}`:state.status==="dirty"?"有未保存修改":"设置已保存"}</span>:null;
}
