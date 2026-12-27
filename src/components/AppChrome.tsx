"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "@/lib/db";
import { projectModuleHref, projectResumeHref, workbenchSkuHref } from "@/lib/project-navigation";
import WorkflowModelSelector from "@/components/workbench/WorkflowModelSelector";
import WorkflowSkuExport from "@/components/workbench/WorkflowSkuExport";
import type { GenerationWorkflow } from "@/lib/ai/types";
import type { ModelWorkflowType } from "@/lib/ai/provider-settings-types";
import {
  AppLogo,
  IconCheck,
  IconChevron,
  IconClock,
  IconDoc,
  IconEye,
  IconFolder,
  IconGear,
  IconGrid,
  IconLibrary,
  IconPalette,
  IconPlus,
  IconPose,
  IconShirt,
} from "@/components/icons";
import TaskCenter from "@/components/TaskCenter";
import LocalFilesMenu from "@/components/LocalFilesMenu";
import ModelStatusMenu from "@/components/ModelStatusMenu";
import type { OverdueProviderAlert } from "@/lib/ai/provider-model-status";
import {useProductionNavigation} from "@/components/workbench/ProductionNavigationGuard";
import {Button, Modal, Tooltip} from "@/components/ui/StudioUI";

const MODULES = [
  { segment: "details", icon: IconDoc, label: "商品资料" },
  { segment: "tryon", icon: IconShirt, label: "服装换装" },
  { segment: "pose", icon: IconPose, label: "三种姿势" },
  { segment: "recolor", icon: IconPalette, label: "服装复色" },
  { segment: "final", icon: IconCheck, label: "最终结果" },
];

export default function AppChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {navigate}=useProductionNavigation();
  const [shortcutsOpen,setShortcutsOpen]=useState(false);
  const [projectSearchOpen,setProjectSearchOpen]=useState(false);
  const projectInputRef=useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState(false),
    [apiState, setApiState] = useState("检查中"),
    [monthly, setMonthly] = useState(0),
    [projects, setProjects] = useState<Project[]>([]),
    [projectQuery, setProjectQuery] = useState(""),
    [activeMenu, setActiveMenu] = useState<"tasks" | "files" | "model" | null>(null),
    [runningCount, setRunningCount] = useState(0),
    [refreshing, setRefreshing] = useState(false),
    [recoveryNotice,setRecoveryNotice]=useState(""),
    [desktopVersion,setDesktopVersion]=useState(""),
    [overdueAlerts,setOverdueAlerts]=useState<OverdueProviderAlert[]>([]),
    [recheckingOverdue,setRecheckingOverdue]=useState(false),
    [recheckNotice,setRecheckNotice]=useState("");
  const parts = pathname.split("/"),
    projectId = pathname.startsWith("/projects/") ? parts[2] : "",
    activeModule = pathname.startsWith("/workbench/") ? parts[2] : parts[3] || "",
    activeWorkflow = (["tryon", "pose", "recolor"] as const).includes(
      activeModule as GenerationWorkflow,
    )
      ? (activeModule as GenerationWorkflow)
      : undefined,
    activeModelWorkflow: ModelWorkflowType | undefined =
      activeModule === "details" ? "product" : activeWorkflow,
    current = useMemo(
      () => projects.find((project) => project.id === projectId),
      [projects, projectId],
    ),
    workbenchHref = current ? workbenchSkuHref(current.sku) : "/workbench";
  useEffect(() => {
    fetch("/api/projects", { cache: "no-store" })
      .then(async (response) => {
        const items = await response.json();
        if (!response.ok || !Array.isArray(items))
          throw new Error("商品项目加载失败");
        setProjects(items);
        const found = items.find(
          (project: Project) => project.id === projectId,
        );
        if (found) setProjectQuery(`${found.sku} ${found.productName}`);
      })
      .catch(() => setProjects([]));
    Promise.all([
      fetch("/api/settings", { cache: "no-store" }).then((response) => response.json()),
      fetch("/api/jobs", { cache: "no-store" }).then((response) => response.json()),
    ])
      .then(([health, jobs]) => {
        setApiState(health.overallStatus || "全部未配置");
        setOverdueAlerts(Array.isArray(health.overdueAlerts) ? health.overdueAlerts : []);
        const start = new Date();
        start.setDate(1);
        start.setHours(0, 0, 0, 0);
        setMonthly(
          Array.isArray(jobs)
            ? jobs.filter(
                (job: { startedAt: string }) =>
                  new Date(job.startedAt) >= start,
              ).length
            : 0,
        );
      })
      .catch(() => setApiState("API异常"));
    fetch("/api/health",{cache:"no-store"}).then(response=>response.json()).then(data=>{if(data.persistence?.recovered)setRecoveryNotice("检测到上次工作台异常关闭，已恢复未完成项目；未完成任务已标记为中断，不会自动重复调用 API。")}).catch(()=>{});
  }, [projectId]);
  useEffect(() => {
    const syncModelStatus = () => {
      void fetch("/api/settings", { cache: "no-store" })
        .then((response) => response.json())
        .then((settingsData) => {
          if (settingsData?.overallStatus) setApiState(settingsData.overallStatus);
          if (Array.isArray(settingsData?.overdueAlerts)) {
            setOverdueAlerts(settingsData.overdueAlerts);
          }
        })
        .catch(() => undefined);
    };
    window.addEventListener("workbench:model-status-changed", syncModelStatus);
    window.addEventListener("workbench:model-settings-changed", syncModelStatus);
    const onVisibility = () => {
      if (document.visibilityState === "visible") syncModelStatus();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("workbench:model-status-changed", syncModelStatus);
      window.removeEventListener("workbench:model-settings-changed", syncModelStatus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  async function recheckOverdue() {
    if (recheckingOverdue) return;
    setRecheckingOverdue(true);
    setRecheckNotice("");
    try {
      const checkResponse = await fetch("/api/settings/recheck-overdue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verifyLive: false }),
      });
      let data = await checkResponse.json();
      if (!data?.cleared && data?.needsLiveCheck) {
        if (
          !confirm(
            "检测到仍存在欠费拦截记录。是否立即向欠费账号发起一次轻量生图校验，以确认充值已经生效？（若已充值成功，会正常消耗 1 次测试图额度）",
          )
        ) {
          return;
        }
        const liveResponse = await fetch("/api/settings/recheck-overdue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ verifyLive: true }),
        });
        data = await liveResponse.json();
      }
      await refreshCurrentPage();
      window.dispatchEvent(new Event("workbench:model-status-changed"));
      if (data?.cleared) {
        setOverdueAlerts([]);
        setRecheckNotice(data.message || "已确认充值成功，账号恢复正常。");
      } else if (data?.message) {
        setRecheckNotice(data.message);
      }
    } catch {
      setRecheckNotice("欠费状态检查失败，请稍后重试。");
    } finally {
      setRecheckingOverdue(false);
    }
  }
  useEffect(() => {
    const desktop = (
      window as typeof window & {
        desktop?: { getAppInfo?: () => Promise<{ platform?: string; version?: string; releaseLabel?: string }> };
      }
    ).desktop;
    let active = true;

    void desktop?.getAppInfo?.().then((info) => {
      if (!active || !info?.platform) return;
      const root = document.documentElement;
      root.dataset.desktopPlatform = info.platform;
      root.classList.toggle("desktop-platform-win32", info.platform === "win32");
      if(info.version)setDesktopVersion(`${info.releaseLabel||""} · ${info.version}`.replace(/^ · /,""));
    }).catch(() => {
      // 浏览器版本没有 Electron 桥接时继续使用默认网页样式。
    });

    return () => {
      active = false;
      const root = document.documentElement;
      delete root.dataset.desktopPlatform;
      root.classList.remove("desktop-platform-win32");
    };
  }, []);
  useEffect(()=>{const prepare=(root:ParentNode)=>root.querySelectorAll("img").forEach(image=>{image.loading="lazy";image.decoding="async"});prepare(document);const observer=new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{if(node instanceof Element){if(node.tagName==="IMG"){(node as HTMLImageElement).loading="lazy";(node as HTMLImageElement).decoding="async"}prepare(node)}})));observer.observe(document.body,{childList:true,subtree:true});return()=>observer.disconnect()},[]);
  function choose(value: string) {
    setProjectQuery(value);
    const project = projects.find(
      (item) =>
        `${item.sku} ${item.productName}` === value || item.sku === value,
    );
    if (project) {setProjectSearchOpen(false);navigate(projectResumeHref(project));}
  }
  async function refreshCurrentPage() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      // 1. 重新获取当前页面的项目与任务数据，触发 Workspace 内部 refresh
      window.dispatchEvent(new Event("workbench:refresh"));
      // 2. 重新拉取头部相关状态（项目列表、API 状态、本月任务数）
      const [projectData, settingsData, jobsData] = await Promise.all([
        fetch("/api/projects", { cache: "no-store" }).then((r) => r.json()).catch(() => []),
        fetch("/api/settings", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
        fetch("/api/jobs", { cache: "no-store" }).then((r) => r.json()).catch(() => []),
      ]);
      if (Array.isArray(projectData)) {
        setProjects(projectData);
        const found = projectData.find(
          (item: Project) => item.id === projectId,
        );
        if (found) setProjectQuery(`${found.sku} ${found.productName}`);
      }
      if (settingsData?.overallStatus) setApiState(settingsData.overallStatus);
      if (Array.isArray(settingsData?.overdueAlerts)) {
        setOverdueAlerts(settingsData.overdueAlerts);
      }
      if (Array.isArray(jobsData)) {
        const start = new Date();
        start.setDate(1);
        start.setHours(0, 0, 0, 0);
        setMonthly(
          jobsData.filter(
            (job: { startedAt: string }) => new Date(job.startedAt) >= start,
          ).length,
        );
      }
    } finally {
      setRefreshing(false);
    }
  }
  const moduleHref = (segment: string) =>
    projectModuleHref(
      segment,
      projectId,
    );
  useEffect(()=>{
    const handler=(event:KeyboardEvent)=>{
      if(event.defaultPrevented)return;
      const editing=event.target instanceof Element&&Boolean(event.target.closest('input,textarea,select,[contenteditable="true"]'));
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="k"){
        if(document.querySelector('[aria-modal="true"]'))return;
        event.preventDefault();setProjectSearchOpen(true);requestAnimationFrame(()=>projectInputRef.current?.focus());
      }else if(event.key==="?"&&!editing&&!event.metaKey&&!event.ctrlKey){event.preventDefault();setShortcutsOpen(true)}
    };
    window.addEventListener("keydown",handler);return()=>window.removeEventListener("keydown",handler);
  },[]);
  return (
    <div className={collapsed ? "app-shell nav-collapsed" : "app-shell"}>
      <a className="studio-skip-link" href="#studio-main">跳到工作区</a>
      <header className="global-header">
        <Link className="wordmark" href={workbenchHref}>
          <span className="wordmark-icon"><AppLogo /></span>
          <b>跨境视觉服务系统</b>
        </Link>
        <div className={`project-selector ${projectSearchOpen?"open":""}`}>
          <button type="button" className="project-search-trigger" aria-label="搜索并切换商品" aria-expanded={projectSearchOpen} onClick={()=>{const next=!projectSearchOpen;setProjectSearchOpen(next);if(next)requestAnimationFrame(()=>projectInputRef.current?.focus())}}>⌕</button>
          <span>项目 /</span>
          <input
            ref={projectInputRef}
            list="project-options"
            value={projectQuery}
            onChange={(event) => choose(event.target.value)}
            onBlur={() => { if (current) setProjectQuery(`${current.sku} ${current.productName}`); }}
            placeholder="搜索SKU或商品名称"
            aria-label="项目选择器"
            onKeyDown={event=>{if(event.key==="Escape")setProjectSearchOpen(false)}}
          />
          <datalist id="project-options">
            {projects.slice(0, 20).map((project) => (
              <option
                key={project.id}
                value={`${project.sku} ${project.productName}`}
              />
            ))}
          </datalist>
          {current && (
            <span className="current-project-dot" title="当前项目">
              ●
            </span>
          )}
          <Link href="/workbench" title="新建商品项目" className="project-new-link">
            <IconPlus />
          </Link>
        </div>
        <div className="global-spacer" />
        <button className={`api-pill ${apiState === "API正常" ? "ok" : apiState === "账号欠费" || overdueAlerts.length > 0 ? "err" : "warn"}`} onClick={() => setActiveMenu("model")} title={overdueAlerts.length > 0 ? "服务商账号欠费，点击查看详情" : "模型状态"}>
          ● {overdueAlerts.length > 0 ? "账号欠费" : apiState}
        </button>
        {activeWorkflow && current && (
          <WorkflowSkuExport
            project={current}
            workflow={activeWorkflow}
            onSaved={(next) =>
              setProjects((items) =>
                items.map((item) => (item.id === next.id ? next : item)),
              )
            }
          />
        )}{" "}
        {activeModelWorkflow && (
          <WorkflowModelSelector workflow={activeModelWorkflow} />
        )}
        <button className={`icon-button ${refreshing ? "refreshing" : ""}`} title="刷新当前页面数据" aria-label="刷新" disabled={refreshing} onClick={() => void refreshCurrentPage()}>
          <span aria-hidden="true">{refreshing ? "…" : "↻"}</span>
        </button>
        <button className={`icon-button ${activeMenu === "tasks" ? "active" : ""}`} title="任务中心" onClick={() => setActiveMenu(activeMenu === "tasks" ? null : "tasks")}>
          <IconClock />
          {runningCount > 0 && <span className="icon-badge">{runningCount}</span>}
        </button>
        <button className={`icon-button ${activeMenu === "files" ? "active" : ""}`} title="本地文件" onClick={() => setActiveMenu(activeMenu === "files" ? null : "files")}>
          <IconFolder />
        </button>
      </header>
      <aside className="sidebar">
        <div className="sidebar-scroll">
          <section className="nav-section">
            <p className="nav-group">工作台</p>
            <Link
              className={
                pathname === "/workbench" ? "nav-link active" : "nav-link"
              }
              href={workbenchHref}
            >
              <span className="nav-icon"><IconGrid /></span>
              <span className="nav-label">商品 / SKU</span>
            </Link>
          </section>
          <section className="nav-section">
            <p className="nav-group">制作流程</p>
            {MODULES.map((item) => {
              const href = moduleHref(item.segment),
                ItemIcon = item.icon,
                content = (
                  <>
                    <span className="nav-icon"><ItemIcon /></span>
                    <span className="nav-label">{item.label}</span>
                  </>
                );
              if (!href) return null;
              return (
                <button
                  type="button"
                  className={`${activeModule === item.segment ? "nav-link active" : "nav-link"} workflow-nav-button`}
                  onClick={() => navigate(href)}
                  key={item.segment}
                  title={item.label}
                  aria-current={activeModule === item.segment ? "page" : undefined}
                >
                  {content}
                </button>
              );
            })}
          </section>
          <section className="nav-section">
            <p className="nav-group">素材与模板</p>
            <Link
              className={
                pathname.startsWith("/libraries/poses") || pathname.startsWith("/inventory/poses")
                  ? "nav-link active"
                  : "nav-link"
              }
              href="/libraries/poses"
            >
              <span className="nav-icon"><IconLibrary /></span>
              <span className="nav-label">姿势参考库</span>
            </Link>
            <Link
              className={
                pathname.startsWith("/visual-reference")
                  ? "nav-link active"
                  : "nav-link"
              }
              href="/visual-reference"
            >
              <span className="nav-icon"><IconEye /></span>
              <span className="nav-label">视觉参考库</span>
            </Link>
            <Link
              className={
                pathname.startsWith("/libraries/product-skills")
                  ? "nav-link active"
                  : "nav-link"
              }
              href="/libraries/product-skills"
            >
              <span className="nav-icon"><IconShirt /></span>
              <span className="nav-label">选品与产品 Skill</span>
            </Link>
          </section>
          <section className="nav-section">
            <p className="nav-group">管理</p>
            <Link
              className={
                pathname === "/history" ? "nav-link active" : "nav-link"
              }
              href="/history"
            >
              <span className="nav-icon"><IconClock /></span>
              <span className="nav-label">历史任务</span>
            </Link>
            <Link
              className={
                pathname === "/settings" ? "nav-link active" : "nav-link"
              }
              href="/settings"
            >
              <span className="nav-icon"><IconGear /></span>
              <span className="nav-label">API与模型设置</span>
            </Link>
          </section>
        </div>
        <div className="usage-card">
          <span>本月生成任务</span>
          <strong>{monthly}</strong>
          <small>来自真实任务记录</small>
          {desktopVersion&&<small>当前版本 {desktopVersion}</small>}
        </div>
        <Tooltip text="快捷键帮助 · ?"><Button variant="ghost" className="studio-shortcuts-trigger" onClick={()=>setShortcutsOpen(true)} aria-label="查看键盘快捷键">⌨ <span>快捷键</span></Button></Tooltip>
        <button
          className="collapse-button"
          onClick={() => setCollapsed((value) => !value)}
          title={collapsed ? "展开导航" : "折叠导航"}
        >
          <IconChevron style={{ transform: collapsed ? "rotate(180deg)" : "none" }} />
        </button>
      </aside>
      <main id="studio-main" className="app-main" tabIndex={-1}>{overdueAlerts.length>0&&<div className="overdue-workbench-alert" role="alert"><div className="overdue-workbench-alert-body"><b>账号欠费提醒：</b><span>{overdueAlerts.map((item)=>`${item.providerName}（余额不足/欠费${item.workflows.length?`，已暂停：${item.workflows.join("、")}`:""}）`).join("；")}。请先到服务商控制台充值结清欠费，再重新检查或切换模型。</span>{recheckNotice&&<div style={{marginTop:"4px",fontSize:"12px"}}>{recheckNotice}</div>}</div><div className="overdue-workbench-alert-actions">{pathname!=="/settings"&&<Link className="overdue-alert-link" href="/settings">前往 API 与模型设置 →</Link>}<button type="button" className="text-button" onClick={()=>void recheckOverdue()} disabled={recheckingOverdue||refreshing}>{recheckingOverdue?"校验中…":"重新检查"}</button></div></div>}{overdueAlerts.length===0&&recheckNotice&&<div className="notice workspace-notice" role="status">{recheckNotice}<button type="button" className="text-button" onClick={()=>setRecheckNotice("")}>知道了</button></div>}{recoveryNotice&&<div className="notice workspace-notice" role="status">{recoveryNotice}<button type="button" className="text-button" onClick={()=>setRecoveryNotice("")}>知道了</button></div>}{children}</main>
      <Modal open={shortcutsOpen} title="键盘快捷键" onClose={()=>setShortcutsOpen(false)}><dl className="studio-shortcut-list"><div><dt>搜索并切换商品</dt><dd><kbd>⌘ / Ctrl</kbd> + <kbd>K</kbd></dd></div><div><dt>打开快捷键帮助</dt><dd><kbd>?</kbd></dd></div><div><dt>关闭弹窗</dt><dd><kbd>Esc</kbd></dd></div><div><dt>预览上一张 / 下一张</dt><dd><kbd>←</kbd> <kbd>→</kbd></dd></div><div><dt>移动 / 操作焦点</dt><dd><kbd>Tab</kbd> / <kbd>Enter</kbd></dd></div><div><dt>上传卡片粘贴图片</dt><dd><kbd>⌘ / Ctrl</kbd> + <kbd>V</kbd></dd></div></dl></Modal>
      <TaskCenter open={activeMenu === "tasks"} onClose={() => setActiveMenu(null)} onRunningCount={setRunningCount} />
      <LocalFilesMenu open={activeMenu === "files"} onClose={() => setActiveMenu(null)} sku={current?.sku} />
      <ModelStatusMenu open={activeMenu === "model"} onClose={() => setActiveMenu(null)} />
    </div>
  );
}
