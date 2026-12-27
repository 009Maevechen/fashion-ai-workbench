"use client";
import { useState } from "react";
import type { Job } from "@/lib/db";
import { normalizeStoredGenerationError } from "@/lib/generation-retry";
import type { CorrectionCommandPlan } from "@/lib/correction-command";
import { thumbnailUrl } from "@/lib/image-url";
import CopyImageButton from "./CopyImageButton";
import LazyThumbnail from "./LazyThumbnail";
import {TaskStatus} from "./TaskStatus";
import {isActiveJob} from "@/lib/task-presentation";
import {ConfirmDialog,ProgressIndicator} from "@/components/ui/StudioUI";

const LABELS: Record<string, string> = {
  idle: "未生成",
  queued: "等待模型",
  generating: "正在生成",
  success: "生成成功",
  failed: "生成失败",
  needs_review: "需要人工审核",
  needs_redo: "细节不一致·需要重做",
  confirmed: "已确认",
  awaiting_confirmation: "等待确认",
  stale: "需要重新审核",
  interrupted: "任务已中断",
};
const PHASES: Record<string, string> = {
  queued: "等待中",
  uploading: "正在上传",
  submitting: "正在提交模型",
  waiting_provider: "等待模型",
  downloading: "正在下载",
  validating: "正在校验",
  optimizing: "正在优化",
  saving: "正在保存",
  success: "已保存",
  failed: "失败",
  interrupted: "已中断",
};
export default function ResultCard({
  job,
  imageUrl,
  label,
  pending,
  failure,
  selected,
  onSelect,
  onPreview,
  onRetry,
  onFallbackRetry,
  onCorrect,
  onInpaint,
  correctionBusy,
  busy=false,
}: {
  job?: Job;
  imageUrl?: string;
  label: string;
  pending?: boolean;
  failure?: string;
  selected?: boolean;
  onSelect?: () => void;
  onPreview?: () => void;
  onRetry?: () => void;
  onFallbackRetry?: () => void;
  onCorrect?: (request: string, plan: CorrectionCommandPlan) => void;
  onInpaint?: () => void;
  correctionBusy?: boolean;
  busy?:boolean;
}) {
  const [retryOpen,setRetryOpen]=useState(false);
  const [inFlightWarning,setInFlightWarning]=useState("");
  const [checkingInFlight,setCheckingInFlight]=useState(false);
  const [redownloadBusy,setRedownloadBusy]=useState(false);
  const [redownloadError,setRedownloadError]=useState("");

  async function requestRedownload(){
    if(!job?.id||redownloadBusy)return;
    setRedownloadBusy(true);
    setRedownloadError("");
    try{
      const response=await fetch(`/api/jobs/${job.id}/redownload`,{method:"POST"});
      const data=await response.json().catch(()=>({})) as {error?:string};
      if(!response.ok)throw new Error(data.error||"重新下载失败");
      window.dispatchEvent(new Event("workbench:refresh"));
    }catch(error){
      setRedownloadError(error instanceof Error?error.message:"重新下载失败");
      window.dispatchEvent(new Event("workbench:refresh"));
    }finally{
      setRedownloadBusy(false);
    }
  }
  // 重新生成前查一下：同一服务商、同一模型最近是否有断开但可能仍在服务商处生成的请求。
  // 只提醒，由用户确认；查询失败时按原有流程继续，不会因此拦住用户。
  async function requestRetry(){
    setCheckingInFlight(true);
    let warning="";
    try{
      if(job?.providerId&&job.model){
        const query=new URLSearchParams({providerId:job.providerId,modelId:job.model});
        const response=await fetch(`/api/billing-exposure?${query}`,{cache:"no-store"});
        if(response.ok){
          const data=(await response.json()) as {inFlight?:{warning?:string}|null};
          warning=data.inFlight?.warning||"";
        }
      }
    }catch{/* 查询失败不影响重新生成 */}
    setCheckingInFlight(false);
    setInFlightWarning(warning);
    if(url||warning)setRetryOpen(true);else onRetry?.();
  }
  const [correction, setCorrection] = useState("");
  const [commandPlan, setCommandPlan] = useState<CorrectionCommandPlan | null>(
      null,
    ),
    [parsing, setParsing] = useState(false),
    [parseError, setParseError] = useState("");
  async function parseCommand() {
    setParsing(true);
    setParseError("");
    try {
      const response = await fetch("/api/correction/parse", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command: correction.trim() }),
        }),
        data = await response.json();
      if (!response.ok) throw new Error(data.error || "咒语解析失败");
      setCommandPlan(data.plan);
    } catch (error) {
      setParseError(error instanceof Error ? error.message : "咒语解析失败");
    } finally {
      setParsing(false);
    }
  }
  const url = imageUrl || job?.outputImages[0],
    status = job?.status || (failure && !url ? "failed" : pending ? "queued" : url ? "confirmed" : "idle"),
    poseDuplicate = job?.workflow === "pose" && status === "needs_redo" && Boolean(job.poseDuplicateOfSlot),
    poseMismatch = job?.workflow === "pose" && status === "needs_redo" && job.consistencyCheck?.poseAnatomy?.status === "failed",
    sceneMismatch = job?.workflow === "pose" && status === "needs_redo" && job.consistencyCheck?.checks?.poseScene === false,
    labelText =
      poseDuplicate ? "姿势重复·需要重做"
        : poseMismatch ? "姿势不符·需要重做"
        : sceneMismatch ? "场景不符·需要重做"
        : job?.correctionQualityCheck && !job.correctionQualityCheck.passed
        ? "画质下降·需要重做"
        : job?.phase && !["success", "failed"].includes(job.phase)
        ? PHASES[job.phase]
        : LABELS[status] || "未生成";
  return (
    <article className={selected ? "result-card selected" : "result-card"}>
      <div className="result-title">
        <b>{label}</b>
        {job&&!poseMismatch&&!sceneMismatch&&!poseDuplicate&&!(job.correctionQualityCheck&&!job.correctionQualityCheck.passed)?<TaskStatus job={job}/>:<span
          className={`badge ${status === "failed" || status === "interrupted" || status === "needs_redo" ? "failed" : status === "confirmed" || status === "success" ? "success" : "wait"}`}
        >
          {labelText}
        </span>}
      </div>
      {url ? (
        <button
          type="button"
          className="image-button"
          data-photo-copy-ignore
          onClick={onPreview}
          aria-label={`查看${label}大图`}
        >
          <LazyThumbnail
            className="result-image"
            src={thumbnailUrl(url, 720)}
            alt={label}
          />
        </button>
      ) : (
        <div className="result-placeholder">
          <span>
            {status === "failed" || status === "interrupted"
              ? "本次生成失败\n输入素材已保留"
              : "生成结果将在这里显示"}
          </span>
        </div>
      )}
      {job&&isActiveJob(job)&&<ProgressIndicator label="任务仍在后台进行，可在任务中心取消"/>}
      {job?.qualityIssues && job.qualityIssues.length > 0 && (
        <details className="quality-issues result-evidence">
          <summary>
            <b>
              {poseMismatch || poseDuplicate ? "人体姿势未通过"
                : sceneMismatch ? "参考场景未通过"
                : job?.correctionQualityCheck && !job.correctionQualityCheck.passed
                ? "生成画质未通过"
                : job?.correctionCheck && !job.correctionCheck.passed
                ? "咒语命令未通过"
                : status === "needs_redo"
                  ? "服装细节未通过"
                  : "画质需复核"}
            </b>
            <span>查看 {job.qualityIssues.length} 项原因</span>
          </summary>
          <ul>
            {job.qualityIssues.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
        </details>
      )}
      {job?.consistencyCheck && (
        <details className={`subject-fidelity result-evidence ${job.consistencyCheck.status}`}>
          <summary>
            <b>
              {job.consistencyCheck.status === "passed"
                ? "服装细节通过"
                : job.consistencyCheck.status === "needs_redo" ||
                    job.consistencyCheck.status === "failed"
                  ? "服装细节未通过"
                  : "服装细节复核"}
              {job.consistencyCheck.score !== undefined
                ? ` · ${job.consistencyCheck.score}分`
                : ""}
            </b>
            <span>查看说明</span>
          </summary>
          <p>{job.consistencyCheck.summary}</p>
          {job.consistencyCheck.issues.length > 0 && (
            <ul>
              {job.consistencyCheck.issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          )}
        </details>
      )}
      {job?.subjectFidelity && (
        <details className={`subject-fidelity result-evidence ${job.subjectFidelity.status}`}>
          <summary>
            <b>
              {job.subjectFidelity.status === "passed"
                ? "换装主体通过"
                : job.subjectFidelity.status === "failed"
                  ? "换装主体失败"
                  : "换装主体复核"}{" "}
              · {job.subjectFidelity.score}分
            </b>
            <span>查看说明</span>
          </summary>
          <p>{job.subjectFidelity.summary}</p>
          {job.subjectFidelity.issues.length > 0 && (
            <ul>
              {job.subjectFidelity.issues.map((issue, index) => (
                <li key={index}>{issue}</li>
              ))}
            </ul>
          )}
        </details>
      )}
      {job?.correctionPlan && (
        <details className="correction-plan correction-plan-persisted">
          <summary>查看本次实际执行的强制规则</summary>
          <span>
            解析来源：
            {job.correctionPlan.refinement?.source === "model"
              ? `模型 ${job.correctionPlan.refinement.model || "已配置文本模型"}`
              : job.correctionPlan.refinement?.source === "deterministic"
                ? `本地规则解析（模型未参与）${job.correctionPlan.refinement.reason ? `：${job.correctionPlan.refinement.reason}` : ""}`
                : "历史任务未记录"}
          </span>
          <span>原始咒语：{job.correctionPlan.original}</span>
          <span>必须修改：{job.correctionPlan.mustChange.join("；")}</span>
          <span>必须保留：{job.correctionPlan.mustKeep.join("；")}</span>
          <span>
            禁止修改：{job.correctionPlan.forbiddenChanges.join("；")}
          </span>
          <span>
            验收条件：{job.correctionPlan.acceptanceCriteria.join("；")}
          </span>
        </details>
      )}
      {job?.correctionCheck && (
        <details
          className={`subject-fidelity ${job.correctionCheck.passed ? "passed" : "needs_redo"}`}
        >
          <summary>
            <b>
              {job.correctionCheck.passed
                ? "咒语命中通过"
                : "咒语命中未通过"}{" "}
              · {job.correctionCheck.score}分
            </b>
            <span>查看说明</span>
          </summary>
          <p>{job.correctionCheck.summary}</p>
          {!job.correctionCheck.passed && (
            <ul>
              {job.correctionCheck.missed.map((item, index) => (
                <li key={`missed-${index}`}>未命中：{item}</li>
              ))}
              {job.correctionCheck.violations.map((item, index) => (
                <li key={`violation-${index}`}>错误改变：{item}</li>
              ))}
            </ul>
          )}
        </details>
      )}
      {job?.correctionQualityCheck && (
        <details
          className={`subject-fidelity ${job.correctionQualityCheck.passed ? "passed" : "needs_redo"}`}
        >
          <summary>
            <b>{job.correctionQualityCheck.passed ? "画质保持通过" : "画质下降"}</b>
            <span>查看指标</span>
          </summary>
          <small>这里只检查清晰度与画面质量；衣服是否还原，请看服装一致性结果。</small>
          <p>
            分辨率：{job.correctionQualityCheck.baselineWidth}×
            {job.correctionQualityCheck.baselineHeight} →{" "}
            {job.correctionQualityCheck.outputWidth}×
            {job.correctionQualityCheck.outputHeight}；锐度：
            {Math.round(job.correctionQualityCheck.baselineSharpness)} →{" "}
            {Math.round(job.correctionQualityCheck.outputSharpness)}
          </p>
        </details>
      )}
      <div className="result-actions">
        <button
          className="text-button"
          type="button"
          onClick={onPreview}
          disabled={!url}
        >
          ◉ 查看大图
        </button>
        {url && (
          <a className="text-button" href={url} download>
            ↓ 下载
          </a>
        )}
        {url && <CopyImageButton url={url} />}
        {!url && job?.pendingResultUrl && status === "failed" && (
          <button
            className="text-button"
            type="button"
            disabled={busy || redownloadBusy}
            title="服务商已返回结果，只重新下载图片，不会再次调用生图扣费"
            onClick={() => {
              void requestRedownload();
            }}
          >
            {redownloadBusy ? "正在取回…" : "↓ 仅重新下载(不扣费)"}
          </button>
        )}
        <button className="text-button" type="button" disabled={!onRetry||busy||redownloadBusy||checkingInFlight||Boolean(job&&isActiveJob(job))} onClick={()=>{void requestRetry()}}>
          ↻ 重新生成
        </button>
        {url && onInpaint && (
          <button
            className="text-button inpaint-button"
            type="button"
            onClick={onInpaint}
          >
            🖌 外部局部返修
          </button>
        )}
        {(status === "failed" ||
          status === "interrupted" ||
          status === "needs_redo") &&
          onFallbackRetry &&
          job?.moderation?.errorCode !== "provider_content_policy_rejected" && (
            <button
              className="text-button fallback-button"
              type="button"
              onClick={onFallbackRetry}
            >
              备用模型重试
            </button>
          )}
      </div>
      <ConfirmDialog open={retryOpen} title={inFlightWarning?"上一次请求可能还在生成，仍要重新生成？":"重新生成这张图片？"} description={inFlightWarning?`${inFlightWarning}将提交一次新的模型请求并产生对应服务用量；建议先到服务商日志确认上一次的结果。`:"将提交一次新的模型请求并产生对应服务用量。当前图片可从历史记录查看。"} confirmLabel="重新生成" busy={busy} onClose={()=>setRetryOpen(false)} onConfirm={()=>{setRetryOpen(false);onRetry?.()}}/>
      {job && (
        <details className="studio-model-meta"><summary>生成信息</summary><small className="job-model-line">
          {job.provider} · {job.model}
          {job.modelSlot === "fallback" ? "（备用）" : ""}
        </small></details>
      )}
      {redownloadError && <small className="error">{redownloadError}</small>}
      {!url && job?.pendingResultUrl && status === "failed" && (
        <div className="notice">
          图片已在服务商处生成完成，仅下载保存阶段中断。可直接点击
          {" "}
          <button
            type="button"
            className="text-button"
            disabled={busy || redownloadBusy}
            onClick={() => {
              void requestRedownload();
            }}
          >
            {redownloadBusy ? "正在取回…" : "↓ 立即取回已生成图片（不扣费）"}
          </button>
        </div>
      )}
      {(job?.error || job?.errorMessage || failure) && (
        <details className="error">
          <summary>查看错误原因</summary>
          {normalizeStoredGenerationError(job?.error || job?.errorMessage || failure || "")}
        </details>
      )}
      {url && onCorrect && (
        <details className="result-correction">
          <summary className="spell-collapse-summary">
            <span>
              <b>✨ 咒语矫正</b>
              <small>需要修改图片时点开</small>
            </span>
            <span className="spell-collapse-state" aria-hidden="true">
              <span className="collapsed">展开</span>
              <span className="expanded">收起</span>
              <span className="chevron">⌄</span>
            </span>
          </summary>
          <div className="result-correction-body">
            <label>
              <b>修改命令</b>
              <small>用户命令为最高优先级；先解析确认，再执行。</small>
              <textarea
                maxLength={800}
                value={correction}
                onChange={(event) => {
                  setCorrection(event.target.value);
                  setCommandPlan(null);
                }}
                placeholder="例如：扣子必须改成3个；黑色包边保持黑色；其余区域不能改变。"
              />
            </label>
            {commandPlan && (
              <div className="correction-plan">
                <b>强制修改规则</b>
                <span>
                  解析来源：
                  {commandPlan.refinement?.source === "model"
                    ? `模型 ${commandPlan.refinement.model || "已配置文本模型"}`
                    : "本地规则解析（模型未参与）"}
                </span>
                {commandPlan.refinement?.source === "deterministic" && (
                  <span className="error">
                    {commandPlan.refinement.reason ||
                      "解析模型不可用，请逐条确认规则后再执行。"}
                  </span>
                )}
                <span>必须修改：{commandPlan.mustChange.join("；")}</span>
                <span>必须保留：{commandPlan.mustKeep.join("；")}</span>
                <span>禁止修改：{commandPlan.forbiddenChanges.join("；")}</span>
                <span>参考来源：{commandPlan.referenceSources.join("；")}</span>
                <span>验收条件：{commandPlan.acceptanceCriteria.join("；")}</span>
              </div>
            )}
            {parseError && <small className="error">{parseError}</small>}
            <div className="result-correction-actions">
              <span>{correction.length}/800</span>
              {commandPlan ? (
                <button
                  className="secondary"
                  type="button"
                  disabled={correctionBusy}
                  onClick={() => onCorrect(commandPlan.original, commandPlan)}
                >
                  {correctionBusy ? "正在执行…" : "确认规则并强制执行"}
                </button>
              ) : (
                <button
                  className="secondary"
                  type="button"
                  disabled={correctionBusy || parsing || !correction.trim()}
                  onClick={() => void parseCommand()}
                >
                  {parsing ? "解析中…" : "解析强制命令"}
                </button>
              )}
            </div>
          </div>
        </details>
      )}
      {url && onSelect && (
        <label className="select-row">
          <input type="radio" checked={Boolean(selected)} onChange={() => {}} onClick={onSelect} />
          {selected ? "已选择此结果" : "选择此结果"}
        </label>
      )}
    </article>
  );
}
