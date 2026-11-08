"use client";

import {useState} from "react";
import {ConfirmDialog} from "@/components/ui/StudioUI";

const LABELS={tryon:"换装",pose:"三种姿势",recolor:"服装复色"} as const;

export default function ClearResultsButton({workflow,disabled,onConfirm}:{workflow:keyof typeof LABELS;disabled:boolean;onConfirm:()=>Promise<void>}){
  const [open,setOpen]=useState(false),[clearing,setClearing]=useState(false),[error,setError]=useState("");
  async function confirmClear(){setClearing(true);setError("");try{await onConfirm();setOpen(false)}catch(reason){setError(reason instanceof Error?reason.message:"清空结果失败")}finally{setClearing(false)}}
  return <><button type="button" className="clear-assets-trigger" disabled={disabled||clearing} onClick={()=>{setError("");setOpen(true)}}>清空结果</button><ConfirmDialog open={open} title="确认清空结果？" description={`将清空当前项目的${LABELS[workflow]}结果和对应确认状态，上传素材及其他模块结果会保留。`} confirmLabel="确认清空" busy={clearing} error={error} onClose={()=>setOpen(false)} onConfirm={()=>void confirmClear()}/></>;
}
