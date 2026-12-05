"use client";
import type {Job} from "@/lib/db";

export default function ConsistencyCheck({job,busy,onCheck}:{job?:Job;busy:boolean;onCheck:()=>void}){
  if(!job?.outputImages[0])return null;
  const check=job.consistencyCheck;
  const idleLabel=job.workflow==="pose"?"AI人物与服装一致性 · 未检测":"AI服装一致性 · 未检测";
  const checkLabel=check?.poseAnatomy?.status==="failed"?"AI 姿势未通过":
    check?.status==="passed"?"AI检测通过":check?.status==="failed"?"AI检测失败":"AI建议复核";
  const score=typeof check?.score==="number"?` · ${job.workflow==="pose"?"服装 ":""}${check.score}分`:"";
  const label=check?`${checkLabel}${score}`:idleLabel;
  return <div className={`consistency-check ${check?.status||"idle"}`}>
    {check?<details className="consistency-check-disclosure"><summary><b>{label}</b><span className="spell-collapse-state" aria-hidden="true"><span className="collapsed">展开</span><span className="expanded">收起</span><span className="chevron">⌄</span></span></summary><small>{check.summary}</small>{check.issues.length?<ul>{check.issues.map((issue,index)=><li key={index}>{issue}</li>)}</ul>:null}</details>:<div><b>{label}</b></div>}
    <button type="button" className="secondary" disabled={busy} onClick={onCheck}>{check?"重新检测":"开始检测"}</button>
  </div>;
}
