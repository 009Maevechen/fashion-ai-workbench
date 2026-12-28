"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Job, Project } from "@/lib/db";
import type {
  BatchExternalRepairEditType,
  BatchExternalRepairTask,
} from "@/lib/batch-external-repair-types";
import { EXTERNAL_REPAIR_TOOLS } from "@/lib/external-repair-types";
import { resultWorkflow } from "@/lib/tryon-confirmation";

type Props = {
  open: boolean;
  onClose: () => void;
  project: Project;
  jobs: Job[];
  defaultWorkflow?: "tryon" | "pose" | "recolor";
  activeColorId?: string;
  onUpdated: () => Promise<void> | void;
};

type StepTab = "select" | "export" | "import";

export default function BatchExternalRepairDialog({
  open,
  onClose,
  project,
  jobs,
  defaultWorkflow = "recolor",
  activeColorId,
  onUpdated,
}: Props) {
  const [tab, setTab] = useState<StepTab>("select");
  const [workflowFilter, setWorkflowFilter] = useState<"all" | "tryon" | "pose" | "recolor">(
    defaultWorkflow,
  );
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [tasks, setTasks] = useState<BatchExternalRepairTask[]>([]);
  const [activeTask, setActiveTask] = useState<BatchExternalRepairTask | null>(null);
  const [commonInstruction, setCommonInstruction] = useState("");
  const [itemInstructions, setItemInstructions] = useState<Record<string, string>>({});
  const [promptText, setPromptText] = useState("");
  const [editType, setEditType] = useState<BatchExternalRepairEditType>(
    defaultWorkflow === "recolor" ? "recolor" : defaultWorkflow === "pose" ? "pose" : "local_repair",
  );
  const [autoApplyReliable, setAutoApplyReliable] = useState(true);
  const [manualTargets, setManualTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadTasks = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/external-repair/batch?projectId=${encodeURIComponent(project.id)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (res.ok && Array.isArray(data.tasks)) {
        setTasks(data.tasks);
      }
    } catch {
      /* 忽略历史列表读取异常 */
    }
  }, [project.id]);

  useEffect(() => {
    if (!open) return;
    setWorkflowFilter(defaultWorkflow);
    void loadTasks();
  }, [open, defaultWorkflow, loadTasks]);

  // 当前项目所有可外部修图的最新有效图片卡片
  const selectableJobs = useMemo(() => {
    const map = new Map<string, Job>();
    for (const job of jobs) {
      if (!job.outputImages?.[0]) continue;
      if (["failed", "stale", "interrupted"].includes(job.status)) continue;
      const wf = resultWorkflow(job);
      if (workflowFilter !== "all" && wf !== workflowFilter) continue;
      const key = `${wf}:${wf === "recolor" ? job.targetColorId || "" : ""}:${job.slot || 0}`;
      if (!map.has(key)) map.set(key, job);
    }
    return [...map.values()].sort((a, b) => {
      const ca = a.colorName || "";
      const cb = b.colorName || "";
      if (ca !== cb) return ca.localeCompare(cb, "zh-CN");
      return (a.slot || 0) - (b.slot || 0);
    });
  }, [jobs, workflowFilter]);

  const syncTaskToEditor = useCallback((task: BatchExternalRepairTask) => {
    setActiveTask(task);
    setCommonInstruction(task.commonInstruction);
    setPromptText(task.generatedPrompt);
    setEditType(task.editType);
    const nextInst: Record<string, string> = {};
    for (const item of task.items) {
      nextInst[item.itemId] = item.itemInstruction;
    }
    setItemInstructions(nextInst);
    const nextTargets: Record<string, string> = {};
    for (const cand of task.candidates) {
      if (cand.matchedItemId) nextTargets[cand.candidateId] = cand.matchedItemId;
    }
    setManualTargets(nextTargets);
  }, []);

  if (!open) return null;

  const toggleJob = (jobId: string) => {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId],
    );
  };

  const selectAllVisible = () => {
    setSelectedJobIds(selectableJobs.map((j) => j.id));
  };

  const selectActiveColor = () => {
    if (!activeColorId) {
      selectAllVisible();
      return;
    }
    setSelectedJobIds(
      selectableJobs.filter((j) => j.targetColorId === activeColorId).map((j) => j.id),
    );
  };

  const selectNeedsRepair = () => {
    setSelectedJobIds(
      selectableJobs
        .filter(
          (j) =>
            j.status === "needs_redo" ||
            j.status === "needs_review" ||
            j.qcStatus === "FAIL" ||
            j.qcStatus === "NEEDS_REVIEW",
        )
        .map((j) => j.id),
    );
  };

  async function handleCreateTask() {
    if (!selectedJobIds.length) {
      setError("请先选择至少 1 张需要外部修图的图片");
      return;
    }
    setBusy("正在创建批量外部修图任务…");
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/external-repair/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          jobIds: selectedJobIds,
          editType,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "创建任务失败");
      syncTaskToEditor(data.task);
      setTasks((prev) => [data.task, ...prev.filter((t) => t.id !== data.task.id)]);
      setTab("export");
      setNotice(`已创建批量外部修图任务（共 ${data.task.items.length} 张），已冻结原图与参考图对应关系。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建任务失败");
    } finally {
      setBusy("");
    }
  }

  async function handleSavePrompt(regeneratePrompt = false) {
    if (!activeTask) return;
    setBusy(regeneratePrompt ? "正在重新生成修图咒语…" : "正在保存修改说明…");
    setError("");
    try {
      const res = await fetch(`/api/external-repair/batch/${activeTask.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          commonInstruction,
          itemInstructions,
          generatedPrompt: promptText,
          editType,
          regeneratePrompt,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存失败");
      syncTaskToEditor(data.task);
      setNotice(regeneratePrompt ? "已按当前逐张修改要求重新生成外部修图咒语。" : "修改说明与咒语已保存。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy("");
    }
  }

  async function handleCopyPrompt() {
    setError("");
    try {
      await navigator.clipboard.writeText(promptText);
      setNotice("外部修图咒语已复制到剪贴板。请先解压素材 ZIP，再将图片与咒语一起粘贴到外部平台。");
    } catch {
      setError("浏览器剪贴板写入失败，请手动全选下方文本框中的咒语并复制（⌘C / Ctrl+C）。");
    }
  }

  function handleDownloadZip() {
    if (!activeTask) return;
    setError("");
    setNotice("正在打包下载修图素材 ZIP… 下载完成后请先解压文件夹，再将图片上传到 Gemini 或 ChatGPT。");
    const link = document.createElement("a");
    link.href = `/api/external-repair/batch/${activeTask.id}/export`;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function handleOpenPlatform(tool: "gemini" | "chatgpt") {
    const info = EXTERNAL_REPAIR_TOOLS[tool];
    const opened = window.open(info.url, "_blank", "noopener,noreferrer");
    if (!opened) {
      setError(`浏览器拦截了弹窗，请手动打开 ${info.label} 官网：${info.url}`);
      return;
    }
    setNotice(
      `已打开 ${info.label} 官网（仅打开网页，不会自动上传或提交图片）。请在外部平台完成修图并把结果图放进同一个文件夹后，切到「导入修图文件夹」。`,
    );
  }

  async function handleImportFiles(fileList: FileList | null) {
    if (!activeTask || !fileList?.length) return;
    setBusy(`正在扫描并匹配 ${fileList.length} 个文件…`);
    setError("");
    setNotice("");
    try {
      const form = new FormData();
      for (const file of Array.from(fileList)) {
        form.append("files", file);
        const rel =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
          file.name;
        form.append("relativePaths", rel);
      }
      const res = await fetch(`/api/external-repair/batch/${activeTask.id}/import`, {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "导入失败");
      const importedTask: BatchExternalRepairTask = data.task;
      syncTaskToEditor(importedTask);
      setTab("import");

      const reliablePairs = importedTask.candidates
        .filter((c) => c.confidenceTier === "reliable" && c.matchedItemId && !c.applied)
        .map((c) => ({ itemId: c.matchedItemId!, candidateId: c.candidateId }));

      if (autoApplyReliable && reliablePairs.length > 0) {
        await applyPairs(importedTask.id, reliablePairs, "自动应用可靠匹配项完成");
      } else {
        setNotice(
          `扫描完成：共 ${importedTask.lastImportSummary?.scannedCount || fileList.length} 个文件，可导入 ${importedTask.lastImportSummary?.validImageCount || 0} 张（可靠匹配 ${reliablePairs.length} 张）。`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败");
    } finally {
      setBusy("");
      if (folderInputRef.current) folderInputRef.current.value = "";
      if (multiFileInputRef.current) multiFileInputRef.current.value = "";
    }
  }

  async function applyPairs(
    taskId: string,
    pairs: Array<{ itemId: string; candidateId: string; forceOnConflict?: boolean }>,
    prefixMessage = "归位替换完成",
  ) {
    if (!pairs.length) return;
    setBusy(`正在归位替换 ${pairs.length} 张图片并触发重新质检…`);
    setError("");
    try {
      const res = await fetch(`/api/external-repair/batch/${taskId}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          pairs,
          externalSource: activeTask?.externalPlatform || "gemini",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "归位失败");
      syncTaskToEditor(data.task);
      const applied = (data.results || []).filter((r: { status: string }) => r.status === "applied").length;
      const conflicts = (data.results || []).filter((r: { status: string }) => r.status === "conflict");
      if (conflicts.length) {
        setError(conflicts.map((c: { message?: string }) => c.message).filter(Boolean).join("；"));
      }
      setNotice(
        `${prefixMessage}：成功回填 ${applied} 张，已自动进入「外部修图已回填 / 质检中」状态，原图与历史版本均已保留。`,
      );
      await onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "归位失败");
    } finally {
      setBusy("");
    }
  }

  async function handleRevert(itemIds?: string[]) {
    if (!activeTask) return;
    setBusy(itemIds?.length ? "正在恢复旧版本…" : "正在撤销本次批量替换…");
    setError("");
    try {
      const res = await fetch(`/api/external-repair/batch/${activeTask.id}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revert", itemIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "恢复失败");
      syncTaskToEditor(data.task);
      if (data.conflicts?.length) {
        setError(data.conflicts.map((c: { reason: string }) => c.reason).join("；"));
      }
      setNotice(`已恢复 ${data.reverted?.length || 0} 张原版本图片。`);
      await onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "恢复失败");
    } finally {
      setBusy("");
    }
  }

  const reliableCandidates = (activeTask?.candidates || []).filter(
    (c) => c.confidenceTier === "reliable",
  );
  const reviewCandidates = (activeTask?.candidates || []).filter(
    (c) => c.confidenceTier === "needs_review",
  );
  const otherCandidates = (activeTask?.candidates || []).filter(
    (c) =>
      c.confidenceTier === "unmatched" ||
      c.confidenceTier === "duplicate" ||
      c.confidenceTier === "invalid",
  );

  return (
    <div
      className="modal-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: "rgba(15, 23, 42, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="批量外部修图工作台"
        style={{
          width: "min(1120px, 96vw)",
          maxHeight: "92vh",
          overflow: "auto",
          background: "#fff",
          borderRadius: 14,
          padding: 20,
          boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>批量外部修图（导出 → Gemini / ChatGPT → 文件夹导入归位）</h2>
            <p style={{ margin: "4px 0 0", fontSize: 12, color: "#64748b" }}>
              半自动安全闭环：不改动原文件、保留全部历史版本、回填后自动重新质检。与“选择重试”完全独立。
            </p>
          </div>
          <button type="button" className="secondary-button" onClick={onClose}>
            关闭
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, borderBottom: "1px solid #e2e8f0", paddingBottom: 10 }}>
          <button
            type="button"
            className={tab === "select" ? "primary-button" : "secondary-button"}
            onClick={() => setTab("select")}
          >
            1. 批量选图 / 任务列表
          </button>
          <button
            type="button"
            className={tab === "export" ? "primary-button" : "secondary-button"}
            disabled={!activeTask}
            onClick={() => setTab("export")}
          >
            2. 咒语、导出与打开外部平台
          </button>
          <button
            type="button"
            className={tab === "import" ? "primary-button" : "secondary-button"}
            disabled={!activeTask}
            onClick={() => setTab("import")}
          >
            3. 文件夹导入、自动匹配与归位
          </button>
        </div>

        {busy && <div className="notice">{busy}</div>}
        {error && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#b91c1c", padding: "10px 12px", borderRadius: 8, fontSize: 13 }}>
            {error}
          </div>
        )}
        {notice && (
          <div style={{ background: "#eff6ff", border: "1px solid #bfdbfe", color: "#1d4ed8", padding: "10px 12px", borderRadius: 8, fontSize: 13 }}>
            {notice}
          </div>
        )}

        {tab === "select" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {tasks.length > 0 && (
              <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 10, padding: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                  已有持久化批量外部修图任务（刷新或重启可继续）
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {tasks.slice(0, 6).map((t) => {
                    const applied = t.items.filter((i) => i.importStatus === "applied").length;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={activeTask?.id === t.id ? "primary-button" : "secondary-button"}
                        onClick={() => {
                          syncTaskToEditor(t);
                          setTab(t.candidates.length ? "import" : "export");
                        }}
                      >
                        {t.sku} · {t.items.length} 张（已回填 {applied}）· {t.createdAt.slice(5, 16).replace("T", " ")}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <select
                  value={workflowFilter}
                  onChange={(e) => setWorkflowFilter(e.target.value as typeof workflowFilter)}
                  style={{ padding: "6px 10px", borderRadius: 6, border: "1px solid #cbd5e1" }}
                >
                  <option value="recolor">复色图片</option>
                  <option value="pose">三姿势图片</option>
                  <option value="tryon">换装图片</option>
                  <option value="all">全部模块图片</option>
                </select>
                <button type="button" className="secondary-button" onClick={selectActiveColor}>
                  当前色款全选
                </button>
                <button type="button" className="secondary-button" onClick={selectNeedsRepair}>
                  全选需重做 / 需复核
                </button>
                <button type="button" className="secondary-button" onClick={selectAllVisible}>
                  当前列表全选
                </button>
                <button type="button" className="secondary-button" onClick={() => setSelectedJobIds([])}>
                  取消选择
                </button>
              </div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                已选 {selectedJobIds.length} 张待修图
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(175px, 1fr))", gap: 10 }}>
              {selectableJobs.map((job) => {
                const checked = selectedJobIds.includes(job.id);
                const wf = resultWorkflow(job);
                return (
                  <label
                    key={job.id}
                    style={{
                      border: checked ? "2px solid #2563eb" : "1px solid #e2e8f0",
                      borderRadius: 10,
                      padding: 8,
                      cursor: "pointer",
                      background: checked ? "#eff6ff" : "#fff",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleJob(job.id)}
                      />
                      <span style={{ fontWeight: 600 }}>
                        {wf === "recolor" ? `${job.colorName || "色款"} · 姿势${job.slot || 1}` : `${wf} · #${job.slot || 1}`}
                      </span>
                    </div>
                    <img
                      src={job.outputImages[0]}
                      alt={`${project.sku}-${job.slot || 1}`}
                      style={{ width: "100%", height: 150, objectFit: "cover", borderRadius: 6 }}
                    />
                    <div style={{ fontSize: 11, color: job.status === "needs_redo" ? "#dc2626" : "#64748b" }}>
                      {project.sku} · {job.status === "needs_redo" ? "需重做" : job.status === "needs_review" ? "需复核" : "已生成"}
                    </div>
                  </label>
                );
              })}
              {selectableJobs.length === 0 && (
                <div style={{ gridColumn: "1 / -1", color: "#64748b", padding: 24, textAlign: "center" }}>
                  当前筛选范围内没有可加入外部修图的已生成图片。
                </div>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button
                type="button"
                className="primary-button"
                disabled={!selectedJobIds.length || Boolean(busy)}
                onClick={() => void handleCreateTask()}
              >
                创建批量外部修图任务（{selectedJobIds.length} 张）
              </button>
            </div>
          </div>
        )}

        {tab === "export" && activeTask && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <button type="button" className="primary-button" onClick={handleDownloadZip}>
                下载修图素材 ZIP（含待修图、REF参考图与清单）
              </button>
              <button type="button" className="secondary-button" onClick={() => void handleCopyPrompt()}>
                复制外部修图咒语
              </button>
              <button type="button" className="secondary-button" onClick={() => handleOpenPlatform("gemini")}>
                打开 Gemini 官网
              </button>
              <button type="button" className="secondary-button" onClick={() => handleOpenPlatform("chatgpt")}>
                打开 ChatGPT 官网
              </button>
              <button type="button" className="secondary-button" onClick={() => setTab("import")}>
                已修好 → 去导入文件夹
              </button>
            </div>

            <div style={{ fontSize: 12, color: "#475569", background: "#f8fafc", padding: 10, borderRadius: 8 }}>
              提示：下载 ZIP 后请先解压再把图片上传到 Gemini / ChatGPT；参考图放在 <code>02_参考图/</code> 且以 <code>REF_</code> 开头，不会与待修图混淆。
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  共同修改要求
                  <textarea
                    value={commonInstruction}
                    onChange={(e) => setCommonInstruction(e.target.value)}
                    rows={3}
                    style={{ width: "100%", marginTop: 4, padding: 8, borderRadius: 6, border: "1px solid #cbd5e1" }}
                  />
                </label>
                <div style={{ fontSize: 13, fontWeight: 600 }}>逐张修改要求（共 {activeTask.items.length} 张）</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 260, overflow: "auto" }}>
                  {activeTask.items.map((item) => (
                    <div key={item.itemId} style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 8, display: "flex", gap: 8 }}>
                      <img src={item.sourceUrl} alt={item.itemId} style={{ width: 52, height: 68, objectFit: "cover", borderRadius: 4 }} />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>
                          [{item.itemId}] {item.displayPosition}
                        </div>
                        <input
                          type="text"
                          value={itemInstructions[item.itemId] ?? item.itemInstruction}
                          onChange={(e) =>
                            setItemInstructions((prev) => ({ ...prev, [item.itemId]: e.target.value }))
                          }
                          style={{ width: "100%", marginTop: 4, padding: "4px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12 }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="secondary-button" onClick={() => void handleSavePrompt(true)}>
                    按上面要求重新生成咒语
                  </button>
                  <button type="button" className="secondary-button" onClick={() => void handleSavePrompt(false)}>
                    保存当前编辑
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>外部修图咒语（可自由编辑后复制）</div>
                <textarea
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  rows={16}
                  style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #cbd5e1", fontSize: 12, lineHeight: 1.5 }}
                />
              </div>
            </div>
          </div>
        )}

        {tab === "import" && activeTask && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between", background: "#f8fafc", padding: 12, borderRadius: 10, border: "1px solid #e2e8f0" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  // @ts-expect-error webkitdirectory is supported by Chromium/Electron
                  webkitdirectory=""
                  directory=""
                  style={{ display: "none" }}
                  onChange={(e) => void handleImportFiles(e.target.files)}
                />
                <input
                  ref={multiFileInputRef}
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp"
                  style={{ display: "none" }}
                  onChange={(e) => void handleImportFiles(e.target.files)}
                />
                <button
                  type="button"
                  className="primary-button"
                  disabled={Boolean(busy)}
                  onClick={() => folderInputRef.current?.click()}
                >
                  导入修图文件夹
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={Boolean(busy)}
                  onClick={() => multiFileInputRef.current?.click()}
                >
                  多文件选择（回退）
                </button>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={autoApplyReliable}
                    onChange={(e) => setAutoApplyReliable(e.target.checked)}
                  />
                  自动应用可靠匹配项
                </label>
              </div>
              {activeTask.items.some((i) => i.importStatus === "applied") && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={Boolean(busy)}
                  onClick={() => void handleRevert()}
                >
                  撤销本次批量替换
                </button>
              )}
            </div>

            {activeTask.lastImportSummary && (
              <div style={{ fontSize: 12, color: "#334155", display: "flex", flexWrap: "wrap", gap: 14 }}>
                <span>扫描文件：{activeTask.lastImportSummary.scannedCount}</span>
                <span>有效图片：{activeTask.lastImportSummary.validImageCount}</span>
                <span>可靠匹配：{activeTask.lastImportSummary.reliableCount}</span>
                <span>需要核对：{activeTask.lastImportSummary.needsReviewCount}</span>
                <span>未匹配/重复：{activeTask.lastImportSummary.unmatchedOrDuplicateCount}</span>
                <span>跳过/损坏：{activeTask.lastImportSummary.skippedCount}</span>
              </div>
            )}

            {/* 1. 已可靠匹配 */}
            {reliableCandidates.length > 0 && (
              <div style={{ border: "1px solid #bbf7d0", background: "#f0fdf4", borderRadius: 10, padding: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <strong style={{ fontSize: 13, color: "#166534" }}>
                    已可靠匹配（{reliableCandidates.length} 张）
                  </strong>
                  {reliableCandidates.some((c) => !c.applied && c.matchedItemId) && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        void applyPairs(
                          activeTask.id,
                          reliableCandidates
                            .filter((c) => !c.applied && c.matchedItemId)
                            .map((c) => ({ itemId: c.matchedItemId!, candidateId: c.candidateId })),
                        )
                      }
                    >
                      一键归位全部可靠匹配项
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {reliableCandidates.map((cand) => {
                    const item = activeTask.items.find((i) => i.itemId === cand.matchedItemId);
                    return (
                      <div key={cand.candidateId} style={{ display: "flex", alignItems: "center", gap: 10, background: "#fff", padding: 8, borderRadius: 8, border: "1px solid #dcfce7" }}>
                        {item && <img src={item.sourceUrl} alt="orig" style={{ width: 48, height: 64, objectFit: "cover", borderRadius: 4 }} />}
                        <span>→</span>
                        {cand.storedUrl && <img src={cand.storedUrl} alt="new" style={{ width: 48, height: 64, objectFit: "cover", borderRadius: 4 }} />}
                        <div style={{ flex: 1, fontSize: 12 }}>
                          <div style={{ fontWeight: 600 }}>
                            {cand.relativePath} → [{item?.itemId}] {item?.displayPosition}
                          </div>
                          <div style={{ color: "#475569" }}>{cand.reasons.join("；")}</div>
                        </div>
                        {item?.importStatus === "applied" ? (
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ fontSize: 12, color: "#15803d", fontWeight: 600 }}>已回填 · 质检中</span>
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => void handleRevert([item.itemId])}
                            >
                              恢复旧版
                            </button>
                          </div>
                        ) : (
                          item && (
                            <button
                              type="button"
                              className="primary-button"
                              disabled={Boolean(busy)}
                              onClick={() => void applyPairs(activeTask.id, [{ itemId: item.itemId, candidateId: cand.candidateId }])}
                            >
                              归位替换
                            </button>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 2. 需要核对 */}
            {reviewCandidates.length > 0 && (
              <div style={{ border: "1px solid #fde68a", background: "#fffbeb", borderRadius: 10, padding: 12 }}>
                <strong style={{ fontSize: 13, color: "#92400e", display: "block", marginBottom: 8 }}>
                  需要核对（{reviewCandidates.length} 张，请点选确认目标位置）
                </strong>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {reviewCandidates.map((cand) => {
                    const targetItemId = manualTargets[cand.candidateId] || cand.matchedItemId || "";
                    const targetItem = activeTask.items.find((i) => i.itemId === targetItemId);
                    return (
                      <div key={cand.candidateId} style={{ display: "flex", alignItems: "center", gap: 10, background: "#fff", padding: 8, borderRadius: 8, border: "1px solid #fef3c7" }}>
                        {cand.storedUrl && <img src={cand.storedUrl} alt={cand.fileName} style={{ width: 52, height: 68, objectFit: "cover", borderRadius: 4 }} />}
                        {targetItem && <img src={targetItem.sourceUrl} alt="target" style={{ width: 52, height: 68, objectFit: "cover", borderRadius: 4 }} />}
                        <div style={{ flex: 1, fontSize: 12 }}>
                          <div style={{ fontWeight: 600 }}>{cand.relativePath}</div>
                          <div style={{ color: "#92400e" }}>{[...cand.warnings, ...cand.reasons].join("；")}</div>
                          <select
                            value={targetItemId}
                            onChange={(e) =>
                              setManualTargets((prev) => ({ ...prev, [cand.candidateId]: e.target.value }))
                            }
                            style={{ marginTop: 6, padding: "4px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12 }}
                          >
                            <option value="">保持未匹配（不替换）</option>
                            {activeTask.items.map((item) => (
                              <option key={item.itemId} value={item.itemId}>
                                [{item.itemId}] {item.displayPosition}（{item.importStatus === "applied" ? "已回填" : "待回填"}）
                              </option>
                            ))}
                          </select>
                        </div>
                        <button
                          type="button"
                          className="primary-button"
                          disabled={!targetItemId || Boolean(busy)}
                          onClick={() =>
                            void applyPairs(activeTask.id, [
                              { itemId: targetItemId, candidateId: cand.candidateId },
                            ])
                          }
                        >
                          确认归位
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 3. 未匹配 / 重复 / 损坏 */}
            {otherCandidates.length > 0 && (
              <div style={{ border: "1px solid #e2e8f0", background: "#f8fafc", borderRadius: 10, padding: 12 }}>
                <strong style={{ fontSize: 13, color: "#475569", display: "block", marginBottom: 8 }}>
                  未匹配、重复或无法解码（{otherCandidates.length} 个）
                </strong>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                  {otherCandidates.map((cand) => (
                    <div key={cand.candidateId} style={{ display: "flex", justifyContent: "space-between", gap: 8, background: "#fff", padding: "6px 10px", borderRadius: 6, border: "1px solid #e2e8f0" }}>
                      <span>{cand.relativePath}</span>
                      <span style={{ color: cand.confidenceTier === "invalid" ? "#dc2626" : "#64748b" }}>
                        {cand.error || cand.reasons.join("；") || cand.confidenceTier}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
