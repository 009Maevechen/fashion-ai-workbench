"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Project } from "@/lib/db";
import { PROJECT_MODULE_LABELS, PROJECT_SEGMENTS, PROJECT_STEP_LABELS, projectModuleHref, type ProjectSegment } from "@/lib/project-navigation";

export default function WorkflowOverview({ segment, initial }: { segment: ProjectSegment; initial: Project[] }) {
  const [projects, setProjects] = useState(initial);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const label = PROJECT_MODULE_LABELS[segment];
  const step = PROJECT_SEGMENTS.indexOf(segment) + 1;
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function refresh() {
      if (document.visibilityState !== "visible" || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch("/api/projects", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data)) throw new Error(data?.error || "项目进度加载失败");
        if (!controller.signal.aborted) { setProjects(data); setError(""); }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "项目进度加载失败");
      } finally { inFlight = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    const onRefresh = () => { void refresh(); };
    window.addEventListener("workbench:refresh", onRefresh);
    document.addEventListener("visibilitychange", onRefresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("workbench:refresh", onRefresh);
      document.removeEventListener("visibilitychange", onRefresh);
    };
  }, []);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return projects.filter(project => `${project.sku} ${project.productName}`.toLocaleLowerCase().includes(needle));
  }, [projects, query]);
  return <div className="workbench-home">
    <header className="page-head workbench-home-head"><div><div className="eyebrow">制作流程 · 第 {step} 步</div><h1>{label}</h1><p>查看各商品的{label}进度，选择项目进入制作页面。进度每 3 秒自动更新。</p></div><Link href="/workbench" className="secondary">返回商品 / SKU</Link></header>
    {error && <div className="error" role="alert">进度更新失败：{error}。当前显示上次加载的状态。</div>}
    <section className="card project-list-card">
      <div className="panel-head project-list-head"><div><h2>项目制作进度</h2><small>共 {projects.length} 个项目{query ? `，找到 ${visible.length} 个` : ""}</small></div><label className="project-search"><span>⌕</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索货号或商品名称" aria-label="搜索货号或商品名称" /></label></div>
      {visible.length ? <div className="table-scroll"><table className="table project-table"><thead><tr><th>SKU / 商品名称</th><th>{label}状态</th><th>当前制作步骤</th><th>项目状态</th><th>最后更新时间</th><th aria-label="操作" /></tr></thead><tbody>{visible.map(project => {
        const status = project.stepStatuses?.[String(step)] || "not_started";
        const currentSegment = PROJECT_SEGMENTS[project.currentStep - 1];
        return <tr key={project.id}><td><strong>{project.sku}</strong><span className="project-product-name">{project.productName}</span></td><td><span className={`badge ${status === "generating" || status === "awaiting_confirmation" ? "wait" : status === "confirmed" || status === "completed" ? "success" : ""}`}>{PROJECT_STEP_LABELS[status]}</span></td><td>{currentSegment ? PROJECT_MODULE_LABELS[currentSegment] : "未开始"}<span className="step-progress">{project.currentStep}<small>/ 5</small></span></td><td>{project.status}</td><td>{new Date(project.updatedAt).toLocaleString("zh-CN")}</td><td><Link className="primary" href={projectModuleHref(segment, project.id)!}>查看制作进度</Link></td></tr>;
      })}</tbody></table></div> : <div className="empty-state"><div><div className="empty-icon">◇</div><b>{query ? "没有找到匹配项目" : "还没有商品项目"}</b><p>{query ? "请检查货号或商品名称后重新搜索。" : `创建商品项目后，可在这里查看${label}进度。`}</p>{!query && <Link className="primary" href="/workbench#sku-project-list">新建商品项目</Link>}</div></div>}
    </section>
  </div>;
}
