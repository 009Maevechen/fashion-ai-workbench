"use client";

import {useCallback,useEffect,useRef} from "react";
import {useProductionNavigation} from "./ProductionNavigationGuard";

/**
 * 将流程页面的草稿持续保存到当前项目；离开页面时再发送最后一次状态，
 * 避免用户在流程间切换后丢失尚未手动保存的设置。
 */
export function useProjectDraftAutosave(projectId:string,patch:unknown,delay=500){
  const {register}=useProductionNavigation();
  const serialized=JSON.stringify(patch),latest=useRef(serialized),saved=useRef(serialized),inflight=useRef<Promise<void>|null>(null);
  latest.current=serialized;
  const report=useCallback((status:string,error?:string)=>window.dispatchEvent(new CustomEvent("workbench:draft-status",{detail:{status,error,projectId}})),[projectId]);
  const flush=useCallback(async function saveLatest():Promise<void>{
    if(inflight.current){await inflight.current;if(saved.current!==latest.current)await saveLatest();return}
    if(saved.current===latest.current)return;
    const body=latest.current;
    report("saving");
    const operation=(async()=>{
      const response=await fetch(`/api/projects/${projectId}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body,keepalive:true});
      if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||"设置保存失败，请重试")}
      saved.current=body;
    })();
    inflight.current=operation;
    try{await operation}catch(cause){report("failed",cause instanceof Error?cause.message:"网络连接失败");throw cause}finally{inflight.current=null}
    if(saved.current!==latest.current){await saveLatest();return}
    report("saved");register(null);
  },[projectId,register,report]);
  useEffect(()=>{
    if(serialized===saved.current)return;
    report("dirty");register({dirty:true,save:flush});
    const timer=window.setTimeout(()=>{void flush().catch(()=>{})},delay);
    return()=>window.clearTimeout(timer);
  },[delay,flush,register,report,serialized]);
  useEffect(()=>()=>{register(null)},[register]);
}
