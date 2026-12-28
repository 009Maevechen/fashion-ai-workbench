"use client";

import {resultWorkflow} from "@/lib/tryon-confirmation";
import {useCallback,useEffect,useRef,useState} from "react";
import {usePathname,useSearchParams} from "next/navigation";
import {projectStepFromPath,projectStepHref} from "@/lib/project-navigation";
import type {Job,Project,ProjectAssets} from "@/lib/db";
import ProjectHeader from "./workbench/ProjectHeader";
import RecentTaskList from "./workbench/RecentTaskList";
import TryonPanel from "./workbench/TryonPanel";
import PosePanel from "./workbench/PosePanel";
import RecolorPanel from "./workbench/RecolorPanel";
import FinalPanel from "./workbench/FinalPanel";
import ProductDetailsPanel from "./workbench/ProductDetailsPanel";
import {useProductionNavigation} from "./workbench/ProductionNavigationGuard";
import type {ApiHealth,PanelProps,Runner} from "./workbench/types";
import type {WorkflowRuntimeSummary} from "@/lib/ai/provider-settings-types";
import {isOverdueBalanceError} from "@/lib/ai/provider-model-status";
import {normalizeStoredGenerationError} from "@/lib/generation-retry";
import {ErrorPanel,useToast} from "@/components/ui/StudioUI";
import {BatchQueue,DraftSaveIndicator} from "./workbench/TaskStatus";
import {hasActiveProjectGeneration,isActiveJob} from "@/lib/task-presentation";
import {uploadWithProgress} from "@/lib/upload-with-progress";
import {confirmedGarmentSource} from "@/lib/confirmed-garment";
import BatchExternalRepairDialog from "./workbench/BatchExternalRepairDialog";
import '../styles/windows-theme.css';
export type {ApiHealth} from "./workbench/types";

export default function Workspace({initial,initialJobs,health,modelRouting,imageAvailability,initialStep}:{initial:Project;initialJobs:Job[];health:ApiHealth;modelRouting:WorkflowRuntimeSummary;imageAvailability:Record<string,boolean>;initialStep?:number}){
  const search=useSearchParams(),pathname=usePathname();
  const {navigate}=useProductionNavigation();
  const step=projectStepFromPath(pathname,initialStep||Number(search.get("step")||initial.currentStep));
  const [p,setP]=useState(initial),[jobs,setJobs]=useState(initialJobs),[liveModelRouting,setLiveModelRouting]=useState(modelRouting),[pendingActions,setPendingActions]=useState(0),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const autoAnalysisProject=useRef("");
  const [autoTryonJob,setAutoTryonJob]=useState("");
  const [batchRepairOpen,setBatchRepairOpen]=useState(false);
  const busy=pendingActions>0;
  const toast=useToast();
  useEffect(()=>{setLiveModelRouting(modelRouting)},[modelRouting]);
  const syncModelRouting=useCallback(async()=>{
    try{
      const response=await fetch("/api/settings/model-status",{cache:"no-store"});
      if(!response.ok)return;
      const data=await response.json();
      if(data?.runtime)setLiveModelRouting(data.runtime);
    }catch{/* 保留当前路由摘要 */}
  },[]);
  
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const isWindows = navigator.platform.includes('Win') || 
                        navigator.userAgent.includes('Windows');
      if (isWindows) {
        document.body.classList.add('windows-platform');
      }
    }
  }, []);
  
  const goStep=(next:number,bypass=false)=>{navigate(projectStepHref(p.id,next),{scroll:false,bypass})};
  const latest=(workflow:string,byColor=false)=>{const map=new Map<string,Job>();for(const job of jobs.filter(x=>resultWorkflow(x)===workflow)){const key=`${byColor?job.targetColorId||"":workflow}:${job.slot||0}`;if(!map.has(key))map.set(key,job)}return [...map.values()].sort((a,b)=>(a.slot||0)-(b.slot||0))};
  const refresh=useCallback(async()=>{const responses=await Promise.all([fetch(`/api/projects/${p.id}`,{cache:"no-store"}),fetch(`/api/jobs?projectId=${p.id}`,{cache:"no-store"})]);const [project,responseJobs]=await Promise.all(responses.map(response=>response.json()));if(!responses[0].ok||!responses[1].ok||!Array.isArray(responseJobs))throw new Error(project.error||"项目状态读取失败，请重试");setP(project);setJobs(responseJobs);if(responseJobs.some((job:Job)=>job.status==="failed"&&isOverdueBalanceError(job.errorMessage||job.error))){void syncModelRouting();window.dispatchEvent(new Event("workbench:model-status-changed"))}},[p.id,syncModelRouting]);
  const shouldPollGeneration=!autoTryonJob&&(jobs.some(isActiveJob)||hasActiveProjectGeneration(p));
  useEffect(()=>{
    if(!shouldPollGeneration)return;
    let inFlight=false;
    const refreshStatus=()=>{
      if(inFlight||document.visibilityState!=="visible")return;
      inFlight=true;
      void refresh()
        .catch(cause=>setError(cause instanceof Error?cause.message:"任务状态读取失败"))
        .finally(()=>{inFlight=false});
    };
    const onVisibilityChange=()=>{if(document.visibilityState==="visible")refreshStatus()};
    const timer=window.setInterval(refreshStatus,1500);
    document.addEventListener("visibilitychange",onVisibilityChange);
    return()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",onVisibilityChange)};
  },[shouldPollGeneration,refresh]);
  useEffect(()=>{
    if(!autoTryonJob)return;
    let active=true, inFlight=false;
    const check=async()=>{
      if(inFlight)return;
      inFlight=true;
      try{
        const response=await fetch(`/api/jobs/${autoTryonJob}`,{cache:"no-store"});
        if(!response.ok)return;
        const state=await response.json();
        if(!active)return;
        if(state.status!=="queued"&&state.status!=="running"){
          setAutoTryonJob("");
          if(state.status==="failed"){setNotice("");setError(state.error||"新图换装失败");}
          else if(state.status==="interrupted")setNotice("新图换装已取消。");
          else setNotice(state.error?`新图换装已结束，部分候选失败：${state.error}`:"新图换装已完成，可在换装页查看结果。");
        }
        await refresh();
      }catch{/* 下一次轮询重试 */}finally{inFlight=false;}
    };
    const timer=window.setInterval(()=>void check(),3000);
    void check();
    return()=>{active=false;window.clearInterval(timer);};
  },[autoTryonJob,refresh]);
  useEffect(()=>{
    if(search.get("autoAnalyze")!=="1"||autoAnalysisProject.current===p.id||!p.assets.garmentImage)return;
    autoAnalysisProject.current=p.id;
    const url=new URL(window.location.href);url.searchParams.delete("autoAnalyze");window.history.replaceState(window.history.state,"",url);
    setPendingActions(value=>value+1);setError("");setNotice("高清产品图已保存，正在详细识别服装类型、版型、面料和结构细节…");
    void fetch(`/api/projects/${p.id}/product-analyze`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})
      .then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||"产品图片识别失败");await refresh();setNotice("产品图详细识别完成：结果已写入商品资料，请检查后确认。")})
      .catch(cause=>setError(cause instanceof Error?cause.message:"产品图片识别失败"))
      .finally(()=>setPendingActions(value=>Math.max(0,value-1)));
  },[p.id,p.assets.garmentImage,refresh,search]);
  // 响应顶部“刷新”按钮：只重新拉取最新项目与任务数据，绝不清空任何状态或重新提交 API。
  useEffect(()=>{const handler=()=>{void refresh();void syncModelRouting()};window.addEventListener("workbench:refresh",handler);window.addEventListener("workbench:model-status-changed",syncModelRouting);window.addEventListener("workbench:model-settings-changed",syncModelRouting);return()=>{window.removeEventListener("workbench:refresh",handler);window.removeEventListener("workbench:model-status-changed",syncModelRouting);window.removeEventListener("workbench:model-settings-changed",syncModelRouting)}},[refresh,syncModelRouting]);
  async function autoTryon(sourceImage=confirmedGarmentSource(p)){
    if(!sourceImage)throw new Error("请先保存服装产品图");
    setNotice("正在识别当前产品图的颜色、纽扣和款式细节…");
    try {
      const response=await fetch(`/api/projects/${p.id}/auto-tryon`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sourceImage})});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||"新产品图识别失败");
      setNotice(data.message);
      if(data.jobId)setAutoTryonJob(data.jobId);
    }catch(cause){
      setNotice("");
      setError(`产品图已保存，自动换装未完成：${cause instanceof Error?cause.message:"无法连接，请刷新任务状态"}`);
    }
    await refresh();
  }
  async function persistAsset(file:File|undefined,key:keyof ProjectAssets,name:string,index?:number){
    if(!file)throw new Error("请选择图片");
    const form=new FormData();form.set("file",file);form.set("sku",p.sku);form.set("name",name);form.set("projectId",p.id);form.set("assetKey",key);
    if(index!==undefined)form.set("index",String(index));
    const data=await uploadWithProgress(form);
    await refresh();
    if(key==="garmentImage")await autoTryon(data.enhancedUrl||data.url);
    else if(key==="modelReferenceImage" && p.confirmedGarmentSpec?.origin==="new_photo" &&
      !p.assets.modelReferenceImage && !p.assets.modelImage)await autoTryon();
    return data.url;
  }
  async function deleteAsset(key:keyof ProjectAssets,index?:number){const response=await fetch(`/api/projects/${p.id}/assets`,{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({assetKey:key,index})}),data=await response.json();if(!response.ok)throw new Error(data.error);setP(data)}
  async function clearSourceAssets(){setError("");setNotice("");const response=await fetch(`/api/projects/${p.id}/assets/clear`,{method:"DELETE"}),data=await response.json();if(!response.ok)throw new Error(data.error||"清空素材失败");setP(data.project);setNotice(data.message||"当前任务素材已清空，生成结果已保留");return data.project as Project}
  async function clearWorkflowResults(workflow:"tryon"|"pose"|"recolor"){setError("");setNotice("");const response=await fetch(`/api/projects/${p.id}/results/${workflow}`,{method:"DELETE"}),data=await response.json();if(!response.ok)throw new Error(data.error||"清空结果失败");setP(data.project);setJobs(current=>current.filter(job=>job.workflow!==workflow));setNotice(data.message||"当前模块结果已清空，上传素材已保留");return data.project as Project}
  async function cancelGeneration(workflow:"tryon"|"pose"|"recolor"){setError("");const response=await fetch(`/api/projects/${p.id}/cancel`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({workflow})}),data=await response.json();if(!response.ok)throw new Error(data.error||"暂停生图失败");await refresh();setNotice("已暂停当前生图任务")}
  async function clearWorkflowErrors(workflow:"tryon"|"pose"|"recolor"){setError("");const response=await fetch(`/api/projects/${p.id}/errors/${workflow}`,{method:"DELETE"}),data=await response.json();if(!response.ok)throw new Error(data.error||"清空错误内容失败");await refresh();setNotice(data.message||"错误生图内容已清空")}
  async function saveProject(patch:Partial<Project>){const response=await fetch(`/api/projects/${p.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(patch)}),data=await response.json();if(!response.ok)throw new Error(data.error);setP(data);return data}
  async function post(url:string,body:unknown){const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),data=await response.json();if(!response.ok)throw new Error(data.error);if(!data.jobId)return data;for(let attempt=0;attempt<180;attempt++){if(document.visibilityState!=="visible"){await new Promise(resolve=>setTimeout(resolve,2000));continue}const poll=await fetch(`/api/jobs/${data.jobId}`,{cache:"no-store"}),state=await poll.json();if(!poll.ok)throw new Error(state.error||"任务状态查询失败");await refresh();if(["success","needs_review","needs_redo","confirmed","interrupted"].includes(state.status))return state;if(state.status==="failed")throw new Error(state.error||"生成任务失败");await new Promise(resolve=>setTimeout(resolve,1500))}throw new Error("本地任务等待超时，请在历史任务中查看并重试")}
  async function enqueue(url:string,body:unknown){const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),data=await response.json();if(!response.ok)throw new Error(data.error);await refresh();return data}
  const run:Runner=fn=>{setPendingActions(value=>value+1);setError("");void fn().then(async()=>{await refresh();toast("项目状态已更新")}).catch(e=>{const rawMessage=e instanceof Error?e.message:"操作失败";const message=normalizeStoredGenerationError(rawMessage);setError(message);if(isOverdueBalanceError(rawMessage)||isOverdueBalanceError(message)){void syncModelRouting();window.dispatchEvent(new Event("workbench:model-status-changed"));toast("服务商账号已欠费，请先充值或切换模型","error")}else{toast("操作未完成，请查看错误说明","error")}}).finally(()=>setPendingActions(value=>Math.max(0,value-1)))};
  async function confirmFlow(workflow:string,images:string[]){await post(`/api/projects/${p.id}/confirm`,{workflow,images});const next=workflow==="tryon"?3:workflow==="pose"?4:5;await refresh();goStep(next)}
  async function complete(){await post(`/api/projects/${p.id}/complete`,{});await refresh()}
  const common:Omit<PanelProps,"jobs">={p,health,modelRouting:liveModelRouting,busy,run,refreshProject:refresh,persistAsset,deleteAsset,clearSourceAssets,clearWorkflowResults,cancelGeneration,clearWorkflowErrors,saveProject,post,enqueue,confirmFlow};
  return <div className="studio-workspace"><ProjectHeader project={p} step={step} onStep={goStep}/><div className="studio-workspace-status"><span>{busy?"正在处理当前操作…":"素材和结果保存在当前商品项目"}</span><DraftSaveIndicator/>{step>=2&&step<=4&&<button type="button" className="secondary-button" onClick={()=>setBatchRepairOpen(true)}>批量外部修图</button>}{step>=2&&step<=4&&<details className="studio-cost-note"><summary>调用与费用说明</summary><p>每张目标图独立提交一次。失败后由你决定是否重试或更换模型。自动识别与生成后质检也会调用对应视觉模型；用量以服务商账单为准。</p></details>}</div>{error&&<ErrorPanel message={error}/>} {notice&&<div className="notice workspace-notice" role="status">{notice}<button type="button" className="text-button" onClick={()=>setNotice("")}>关闭</button></div>}
    <BatchQueue jobs={jobs.filter(job=>job.workflow===["","","tryon","pose","recolor"][step])}/>
    {step===1&&<ProductDetailsPanel refreshProject={refresh} p={p} jobs={jobs} busy={busy} run={run} persistAsset={persistAsset} deleteAsset={deleteAsset} clearSourceAssets={clearSourceAssets} saveProject={saveProject} onNext={()=>goStep(2,true)} autoTryon={autoTryon}/>}
    {step===2&&<TryonPanel key={p.assets.garmentImage} {...common} jobs={latest("tryon").filter(job=>job.dependencyStatus!=="stale")} historyJobs={jobs.filter(job=>resultWorkflow(job)==="tryon")} autoTryon={autoTryon} autoTryonPending={Boolean(autoTryonJob)}/>}
    {step===3&&<PosePanel {...common} jobs={latest("pose")} historyJobs={jobs.filter(job=>resultWorkflow(job)==="pose")}/>}
    {step===4&&<RecolorPanel {...common} jobs={latest("recolor",true)} historyJobs={jobs.filter(job=>resultWorkflow(job)==="recolor")}/>}
    {step===5&&<FinalPanel p={p} jobs={jobs} imageAvailability={imageAvailability} onStep={goStep} onComplete={complete} post={post}/>}
    <RecentTaskList jobs={jobs}/>
    <BatchExternalRepairDialog
      open={batchRepairOpen}
      onClose={()=>setBatchRepairOpen(false)}
      project={p}
      jobs={jobs}
      defaultWorkflow={step===2?"tryon":step===3?"pose":"recolor"}
      onUpdated={refresh}
    />
  </div>;
}
