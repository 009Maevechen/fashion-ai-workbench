"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Job } from "@/lib/db";
import { normalizeStoredGenerationError } from "@/lib/generation-retry";
import {Drawer,ErrorPanel,Tabs} from "@/components/ui/StudioUI";
import {TaskStatus} from "@/components/workbench/TaskStatus";
import {isActiveJob,taskSubjectLabel} from "@/lib/task-presentation";
import {BILLING_EXPOSURE_LABEL,type BillingExposure,type LedgerRow} from "@/lib/billing-exposure";

const WORKFLOW_LABEL: Record<string, string> = {
  tryon: "服装换装",
  pose: "三种姿势",
  recolor: "服装复色",
};
const FAILED = ["failed", "interrupted"];
const SUCCESS = ["success", "confirmed"];

type JobsResponse = Job[];

function statusClass(job: Job): string {
  if (isActiveJob(job)) return "running";
  if (FAILED.includes(job.status)) return "failed";
  return "done";
}

export default function TaskCenter({
  open,
  onClose,
  onRunningCount,
}: {
  open: boolean;
  onClose: () => void;
  onRunningCount: (count: number) => void;
}) {
  const [jobs, setJobs] = useState<JobsResponse>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [filter,setFilter]=useState("all");
  const [ledger,setLedger]=useState<LedgerRow[]>([]);
  const [ledgerOpen,setLedgerOpen]=useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/jobs", { cache: "no-store" });
        if(!response.ok){const detail=await response.json().catch(()=>({error:"任务读取失败"}));throw new Error(detail.error||"任务读取失败")}
        const data = (await response.json()) as JobsResponse;
        if (!active) return;
        setJobs(Array.isArray(data) ? data : []);
        setError("");
      } catch (cause) {
        if (active) setError(cause instanceof Error?cause.message:"任务列表读取失败");
      }
    };
    void load();
    // 清单只在抽屉打开时读取，不增加后台轮询。
    const loadLedger = async () => {
      if (!open) return;
      try {
        const response = await fetch("/api/billing-exposure", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { rows?: LedgerRow[] };
        if (active) setLedger(Array.isArray(data.rows) ? data.rows : []);
      } catch {
        /* 清单读取失败不影响任务列表 */
      }
    };
    void loadLedger();
    timer.current = setInterval(() => { void load(); void loadLedger(); }, open?3000:10000);
    return () => {
      active = false;
      if (timer.current) clearInterval(timer.current);
    };
  }, [open]);

  const stats = useMemo(() => {
    const running = jobs.filter(isActiveJob);
    const queued = jobs.filter((job) => job.status === "queued");
    const failed = jobs.filter((job) => FAILED.includes(job.status));
    const done = jobs.filter((job) => SUCCESS.includes(job.status));
    return {
      running: running.length,
      queued: queued.length,
      failed: failed.length,
      done: done.length,
    };
  }, [jobs]);

  useEffect(() => {
    onRunningCount(stats.running);
  }, [stats.running, onRunningCount]);

  async function retry(job: Job) {
    if(busy)return;
    setBusy(job.id);
    setError("");
    try {
      // 重试前提醒：同一模型最近有断开但可能仍在服务商处生成的请求时，由用户确认后才提交。
      if (job.providerId && job.model) {
        try {
          const query = new URLSearchParams({ providerId: job.providerId, modelId: job.model });
          const check = await fetch(`/api/billing-exposure?${query}`, { cache: "no-store" });
          if (check.ok) {
            const info = (await check.json()) as { inFlight?: { warning?: string } | null };
            if (info.inFlight?.warning && !window.confirm(`${info.inFlight.warning}\n\n仍要重新提交吗？`)) return;
          }
        } catch {
          /* 查询失败不拦住重试 */
        }
      }
      const response = await fetch(`/api/jobs/${job.id}/retry`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "重试失败");
    } catch (e) {
      setError(e instanceof Error ? e.message : "重试失败");
    } finally {
      setBusy("");
    }
  }
  async function cancel(job: Job) {
    if(busy)return;
    setBusy(job.id);
    setError("");
    try {
      const response = await fetch(`/api/jobs/${job.id}/cancel`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "取消失败");
    } catch (e) {
      setError(e instanceof Error ? e.message : "取消失败");
    } finally {
      setBusy("");
    }
  }

  const recent = jobs.filter(job=>filter==="running"?isActiveJob(job):filter==="failed"?FAILED.includes(job.status):filter==="review"?job.status==="needs_review":true).slice(0, 30);

  return (
    <Drawer open={open} title="任务中心" onClose={onClose}>
        <div className="task-center-stats">
          <div className="running"><b>{stats.running}</b><span>生成中</span></div>
          <div className="queued"><b>{stats.queued}</b><span>排队</span></div>
          <div className="failed"><b>{stats.failed}</b><span>失败</span></div>
          <div className="done"><b>{stats.done}</b><span>已完成</span></div>
        </div>
        <Tabs label="筛选任务" value={filter} onChange={setFilter} items={[{id:"all",label:"全部"},{id:"running",label:"进行中",count:stats.running},{id:"review",label:"待审核"},{id:"failed",label:"失败",count:stats.failed}]}/>
        {error && <ErrorPanel message={error}/>}
        {ledger.length > 0 && (
          <details className="task-center-ledger" open={ledgerOpen} onToggle={(event) => setLedgerOpen((event.target as HTMLDetailsElement).open)}>
            <summary><b>可能已扣费的调用（{ledger.length}）</b><span>已提交但没拿到结果，请与服务商日志核对</span></summary>
            <p className="task-center-ledger-note">这里只记录调用，不是金额；是否真的扣费、扣了多少，以服务商调用记录和账单为准。</p>
            <div className="task-center-ledger-actions"><a className="text-button" href="/api/billing-exposure?format=csv" download>↓ 导出 CSV</a></div>
            <ul>
              {ledger.slice(0, 20).map((row) => (
                <li key={row.id}>
                  <b>{new Date(row.startedAt).toLocaleString("zh-CN", { hour12: false })}</b>
                  <span>{row.workflowLabel}{row.step === "garment-erase" ? " · 抹除模特原服装" : ""} · {row.modelId}{row.durationSeconds !== undefined ? ` · ${row.durationSeconds} 秒` : ""}</span>
                  <small>{BILLING_EXPOSURE_LABEL[row.exposure as BillingExposure]}</small>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="task-center-list">
          {recent.length === 0 ? (
            <div className="empty-state compact"><div className="empty-icon">◇</div><b>暂无生成任务</b></div>
          ) : (
            recent.map((job) => (
              <div className={`task-row ${statusClass(job)}`} key={job.id}>
                <div className="task-row-main">
                  <span className={`task-status-dot ${statusClass(job)}`} />
                  <div>
                    <b>{WORKFLOW_LABEL[job.workflow] || job.workflow}{taskSubjectLabel(job) && <span className="task-row-subject"> · {taskSubjectLabel(job)}</span>}</b>
                    <small>{job.sku} · {job.model || job.provider}</small>
                  </div>
                  <TaskStatus job={job}/>
                </div>
                {FAILED.includes(job.status) && job.error && (
                  <small className="task-error">{normalizeStoredGenerationError(job.error)}</small>
                )}
                <div className="task-row-actions">
                  {job.outputImages[0] && (
                    <a href={job.outputImages[0]} target="_blank" rel="noreferrer">查看结果</a>
                  )}
                  {FAILED.includes(job.status) && (
                    <button className="secondary" disabled={Boolean(busy)} onClick={() => void retry(job)}>{busy===job.id?"处理中…":"重试"}</button>
                  )}
                  {isActiveJob(job) && (
                    <button className="danger" disabled={Boolean(busy)} onClick={() => void cancel(job)}>取消</button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
    </Drawer>
  );
}
