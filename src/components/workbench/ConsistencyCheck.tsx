"use client";
import type {Job} from "@/lib/db";

const ITEM_LABELS: Record<"garment" | "pose_anatomy" | "pose_skeleton", string> = {
  garment: "服装视觉质检",
  pose_anatomy: "姿势视觉验收",
  pose_skeleton: "本地骨骼验收",
};

export default function ConsistencyCheck({
  job,
  busy,
  onCheck,
  onCheckItem,
  onApplyPoseCorrection,
}: {
  job?: Job;
  busy: boolean;
  onCheck: () => void;
  onCheckItem?: (scope: "garment" | "pose_anatomy" | "pose_skeleton") => void;
  onApplyPoseCorrection?: (instruction: string) => void;
}) {
  if(!job?.outputImages[0])return null;
  const check=job.consistencyCheck;
  const skel=check?.poseSkeletonCheck;
  const qcPending=job.status==="generating"&&(job.phase==="qc_queued"||job.phase==="qc_running");
  const idleLabel=qcPending
    ?(job.phase==="qc_running"?"已出图 · 质检中…":"已出图 · 待质检")
    :job.workflow==="pose"?"AI人物与服装一致性 · 未检测":"AI服装一致性 · 未检测";
  const checkLabel=check?.poseAnatomy?.status==="failed"||skel?.status==="failed"?"AI 姿势未通过":
    check?.status==="passed"?"AI检测通过":check?.status==="failed"?"AI检测失败":"AI建议复核";
  const score=typeof check?.score==="number"?` · ${job.workflow==="pose"?"服装 ":""}${check.score}分`:"";
  const skelScore=skel&&typeof skel.actionScore==="number"?` · 骨骼动作 ${skel.actionScore}分`:"";
  const label=check?`${checkLabel}${score}${skelScore}`:idleLabel;
  return <div className={`consistency-check ${check?.status||(qcPending?"running":"idle")}`}>
    {check?<details className="consistency-check-disclosure"><summary><b>{label}</b><span className="spell-collapse-state" aria-hidden="true"><span className="collapsed">展开</span><span className="expanded">收起</span><span className="chevron">⌄</span></span></summary><small>{check.summary}</small>
      {check.technicalError && <div className="qc-technical-box">
        <small><b>技术超时/上游异常（已完成分项已保留）：</b>{check.technicalError}</small>
        {onCheckItem && check.timedOutItems?.length ? <div className="qc-retry-items">
          {check.timedOutItems.map((item)=><button key={item} type="button" className="secondary qc-retry-item-btn" disabled={busy} onClick={()=>onCheckItem(item)}>复检此项：{ITEM_LABELS[item]}</button>)}
        </div> : null}
      </div>}
      {check.issues.length?<ul>{check.issues.map((issue,index)=><li key={index}>{issue}</li>)}</ul>:null}
      {skel?<div className="pose-skeleton-qc-box">
        <div className="pose-skeleton-qc-head">
          <b>骨骼精准验收</b>
          <span>动作 {skel.actionScore ?? "—"} 分 · 构图 {skel.compositionScore ?? "—"} 分 · 覆盖率 {Math.round(skel.detectionCoverage * 100)}%{skel.retargetedComparison ? " · 已按原模特比例重定向" : ""}</span>
        </div>
        {skel.regionScores.length > 0 && <div className="pose-skeleton-qc-regions">
          {skel.regionScores.map((item)=><span key={item.region} className={item.score===null?"muted":item.score>=80?"ok":item.score>=65?"warn":"bad"}>{item.label}：{item.score===null?"不可比":`${item.score}分`}</span>)}
        </div>}
        {skel.suggestedCorrectionInstruction && <div className="pose-skeleton-qc-fix">
          <small className="pose-skeleton-qc-hint">建议修正：{skel.suggestedCorrectionInstruction}</small>
          {onApplyPoseCorrection && <button type="button" className="secondary pose-skeleton-qc-apply" onClick={() => onApplyPoseCorrection(skel.suggestedCorrectionInstruction!)}>一键填入修正说明</button>}
        </div>}
      </div>:null}
    </details>:<div><b>{label}</b></div>}
    <button type="button" className="secondary" disabled={busy||qcPending} onClick={onCheck}>{qcPending?"质检中…":check?"重新检测":"开始检测"}</button>
  </div>;
}
