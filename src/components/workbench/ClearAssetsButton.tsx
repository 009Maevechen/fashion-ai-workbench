"use client";

import {useState} from "react";
import {ConfirmDialog} from "@/components/ui/StudioUI";

export default function ClearAssetsButton({disabled,onConfirm}:{disabled:boolean;onConfirm:()=>Promise<void>}){
  const [open,setOpen]=useState(false),[clearing,setClearing]=useState(false),[error,setError]=useState("");
  async function confirmClear(){setClearing(true);setError("");try{await onConfirm();setOpen(false)}catch(reason){setError(reason instanceof Error?reason.message:"清空素材失败")}finally{setClearing(false)}}
  return <><button type="button" className="clear-assets-trigger" disabled={disabled||clearing} onClick={()=>{setError("");setOpen(true)}}>清空素材</button><ConfirmDialog open={open} title="确认清空素材？" description="将清空当前任务的上传素材。已生成的结果图片会保留。" confirmLabel="确认清空" busy={clearing} error={error} onClose={()=>setOpen(false)} onConfirm={()=>void confirmClear()}/></>;
}
