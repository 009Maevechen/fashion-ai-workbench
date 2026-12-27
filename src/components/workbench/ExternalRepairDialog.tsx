"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Job, Project } from "@/lib/db";
import {
  EXTERNAL_REPAIR_TOOLS,
  buildExternalRepairInstruction,
  collectProjectProductCloseups,
  type ExternalRepairAlignmentReport,
  type ExternalRepairMaterialAsset,
  type ExternalRepairPixelVerification,
  type ExternalRepairTask,
  type ExternalRepairTool,
} from "@/lib/external-repair-types";
import InpaintEditor, { type InpaintMask } from "./InpaintEditor";
import ImagePreviewDialog from "./ImagePreviewDialog";

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("蒙版读取失败"));
    reader.readAsDataURL(blob);
  });

type PreviewResponse = {
  alignment: ExternalRepairAlignmentReport;
  externalPreviewDataUrl: string;
  compositePreviewDataUrl?: string;
  insideChangedPixels: number;
  basePreviewUrl: string;
  maskUrl: string;
  annotatedPreviewUrl: string;
};

type SaveResponse = {
  job: Job;
  task: ExternalRepairTask;
  verification: ExternalRepairPixelVerification;
  alignment: ExternalRepairAlignmentReport;
};

export default function ExternalRepairDialog({
  project,
  job,
  sourceStep,
  onSaved,
  onClose,
}: {
  project: Project;
  job: Job;
  sourceStep: Job["workflow"];
  onSaved?: (savedJob: Job) => void;
  onClose: () => void;
}) {
  const sourceUrl = job.outputImages[0];
  const projectCloseups = useMemo(
    () =>
      collectProjectProductCloseups(
        project.assets as Record<string, unknown> | undefined,
      ),
    [project.assets],
  );
  const hasCloseups =
    projectCloseups.length > 0 ||
    Boolean(
      project.assets?.garmentCropImage ||
        project.assets?.colorReferenceCropImage ||
        project.assets?.colorReferenceImage ||
        job.sourceModelImage ||
        project.confirmedTryonImage,
    );

  const [loadingDraft, setLoadingDraft] = useState(true);
  const [restoredFromDraft, setRestoredFromDraft] = useState(false);
  const [task, setTask] = useState<ExternalRepairTask | null>(null);
  const [materials, setMaterials] = useState<ExternalRepairMaterialAsset[]>([]);
  const [initialMaskUrl, setInitialMaskUrl] = useState<string | null>(null);
  const [mask, setMask] = useState<InpaintMask>({ blob: null, hasMask: false });
  const [maskDirty, setMaskDirty] = useState(false);

  const [issueDescription, setIssueDescription] = useState("");
  const [targetChange, setTargetChange] = useState("");
  const [instruction, setInstruction] = useState(() =>
    buildExternalRepairInstruction({ hasProductCloseups: hasCloseups }),
  );
  const [instructionTouched, setInstructionTouched] = useState(false);
  const [notes, setNotes] = useState("");
  const [externalSource, setExternalSource] =
    useState<ExternalRepairTool>("chatgpt");

  const [savingTask, setSavingTask] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  // 导入与合成状态
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importedFile, setImportedFile] = useState<File | null>(null);
  const [allowUniformScale, setAllowUniformScale] = useState(false);
  const [useFullExternalImage, setUseFullExternalImage] = useState(false);
  const [featherRadius, setFeatherRadius] = useState(2);
  const [applyToConfirmed, setApplyToConfirmed] = useState(true);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState<PreviewResponse | null>(
    null,
  );
  const [compareTab, setCompareTab] = useState<
    "overlay" | "composite" | "side_by_side"
  >("overlay");
  const [overlayOpacity, setOverlayOpacity] = useState(55);
  const [showMaskOutline, setShowMaskOutline] = useState(true);

  const [saveBusy, setSaveBusy] = useState(false);
  const [savedResult, setSavedResult] = useState<SaveResponse | null>(null);
  const [autoImportDownload, setAutoImportDownload] = useState(true);
  const [detectedDownload, setDetectedDownload] = useState<{
    fileName: string;
    mtimeMs: number;
  } | null>(null);
  const lastImportedDownloadRef = useRef<string>("");
  const [zoomPreview, setZoomPreview] = useState<{
    images: string[];
    index: number;
  } | null>(null);

  // 载入该成片已保存的未完成返修任务（刷新页面后可恢复）
  useEffect(() => {
    let cancelled = false;
    async function loadExistingDraft() {
      setLoadingDraft(true);
      try {
        const params = new URLSearchParams({
          projectId: project.id,
          sourceImageId: job.id,
          status: "draft",
        });
        const response = await fetch(`/api/external-repair?${params.toString()}`);
        if (!response.ok) return;
        const data = (await response.json()) as {
          tasks?: Array<{
            task: ExternalRepairTask;
            materials: ExternalRepairMaterialAsset[];
          }>;
        };
        const latest = data.tasks?.[0];
        if (!cancelled && latest) {
          setTask(latest.task);
          setMaterials(latest.materials);
          setInitialMaskUrl(latest.task.maskUrl);
          setIssueDescription(latest.task.issueDescription || "");
          setTargetChange(latest.task.targetChange || "");
          setInstruction(latest.task.instruction);
          setInstructionTouched(true);
          setNotes(latest.task.notes || "");
          setExternalSource(latest.task.externalSource || "chatgpt");
          setRestoredFromDraft(true);
          setMaskDirty(false);
        }
      } catch {
        // 恢复失败不阻断新任务
      } finally {
        if (!cancelled) setLoadingDraft(false);
      }
    }
    void loadExistingDraft();
    return () => {
      cancelled = true;
    };
  }, [project.id, job.id]);

  // 自动联动生成返修指令（用户手动编辑后不再覆盖）
  useEffect(() => {
    if (instructionTouched) return;
    setInstruction(
      buildExternalRepairInstruction({
        issueDescription,
        targetChange,
        hasProductCloseups: hasCloseups,
      }),
    );
  }, [issueDescription, targetChange, hasCloseups, instructionTouched]);

  function handleMaskChange(next: InpaintMask) {
    setMask(next);
    setMaskDirty(true);
    if (next.hasMask && error.includes("圈选")) {
      setError("");
    }
  }

  function rebuildInstruction() {
    const next = buildExternalRepairInstruction({
      issueDescription,
      targetChange,
      hasProductCloseups: hasCloseups,
    });
    setInstruction(next);
    setInstructionTouched(false);
    setFeedback("已根据填写内容重新生成返修指令");
  }

  async function copyInstruction() {
    setError("");
    try {
      await navigator.clipboard.writeText(instruction);
      setFeedback("已复制返修指令到剪贴板，可直接粘贴到 ChatGPT 或 Gemini");
    } catch {
      setError("复制失败，请手动选中上方指令文本框复制");
    }
  }

  async function saveTaskAndMaterials() {
    if (!mask.hasMask && !task?.maskUrl) {
      setError("请先在图片上用画笔圈选需要修改的区域");
      return null;
    }
    if (!mask.hasMask && maskDirty) {
      setError("当前选区为空，请先用画笔圈选需要修改的区域");
      return null;
    }
    setSavingTask(true);
    setError("");
    setFeedback("");
    try {
      let maskDataUrl: string | undefined;
      if (mask.blob && (maskDirty || !task?.maskUrl)) {
        maskDataUrl = await blobToDataUrl(mask.blob);
      }
      const response = await fetch("/api/external-repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskId: task?.id,
          projectId: project.id,
          sourceImageId: job.id,
          sourceStep,
          sourceUrl,
          maskDataUrl,
          issueDescription,
          targetChange,
          instruction,
          notes,
          externalSource,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "保存返修任务失败");
      }
      setTask(data.task);
      setMaterials(data.materials || []);
      setInitialMaskUrl(data.task.maskUrl);
      setMaskDirty(false);
      setRestoredFromDraft(false);
      setFeedback(
        `返修任务与蒙版已保存（底图 ${data.task.baseWidth}×${data.task.baseHeight}，选区 ${data.task.editedPixelCount} 像素）。刷新页面后也可继续导入修复图。`,
      );
      return data.task as ExternalRepairTask;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存返修任务失败");
      return null;
    } finally {
      setSavingTask(false);
    }
  }

  async function ensureTaskSaved() {
    if (task && !maskDirty) return task;
    return saveTaskAndMaterials();
  }

  async function downloadAllMaterialsZip() {
    const activeTask = await ensureTaskSaved();
    if (!activeTask) return;
    setDownloadingZip(true);
    setError("");
    try {
      const response = await fetch(
        `/api/external-repair/${activeTask.id}/materials`,
      );
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "打包素材失败");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${project.sku}_外部返修素材.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      setFeedback("已开始下载返修素材压缩包（含干净原图、标注预览、商品特写和返修指令）");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "下载素材包失败");
    } finally {
      setDownloadingZip(false);
    }
  }

  const chatgptUrl = useMemo(() => {
    const compact = instruction.replace(/\s+/g, " ").trim();
    if (!compact) return EXTERNAL_REPAIR_TOOLS.chatgpt.url;
    const encoded = encodeURIComponent(compact.slice(0, 1800));
    return `${EXTERNAL_REPAIR_TOOLS.chatgpt.url}?q=${encoded}`;
  }, [instruction]);

  const geminiUrl = "https://gemini.google.com/app";

  async function runHandoff(options: {
    tool: "chatgpt" | "gemini";
    copyImages: boolean;
    copyInstruction?: boolean;
    openFolder: boolean;
    openUrl?: string;
  }) {
    setHandoffBusy(true);
    try {
      const activeTask = await ensureTaskSaved();
      if (!activeTask) return null;
      const response = await fetch(
        `/api/external-repair/${activeTask.id}/handoff`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tool: options.tool,
            instruction,
            copyImages: options.copyImages,
            copyInstruction: Boolean(options.copyInstruction),
            openFolder: options.openFolder,
            openUrl: options.openUrl,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "整理待发素材失败");
      }
      return data as {
        imageCount: number;
        copiedImages: boolean;
        copiedInstruction?: boolean;
        openedFolder: boolean;
        openedBrowser?: boolean;
        reusedBrowserTab?: boolean;
        handoffDir: string;
      };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "整理待发素材失败");
      return null;
    } finally {
      setHandoffBusy(false);
    }
  }

  async function handleOpenExternalTool(tool: "chatgpt" | "gemini") {
    setExternalSource(tool);
    setError("");
    const hasReadyMask = Boolean(mask.hasMask || task?.maskUrl);
    const targetUrl = tool === "chatgpt" ? chatgptUrl : geminiUrl;

    if (!hasReadyMask) {
      setError("请先在第一步用画笔圈选需要修改的区域，再带图跳转");
      return;
    }

    if (tool === "chatgpt") {
      setFeedback("正在复制全部待发图片并切换到 ChatGPT（已打开页面将直接复用）…");
      const res = await runHandoff({
        tool: "chatgpt",
        copyImages: true,
        copyInstruction: false,
        openFolder: false,
        openUrl: targetUrl,
      });
      if (!res) return;
      if (!res.copiedImages) {
        await runHandoff({
          tool: "chatgpt",
          copyImages: false,
          openFolder: true,
        });
      }
      setFeedback(
        res.copiedImages
          ? res.reusedBrowserTab
            ? `已切回当前打开的 ChatGPT 页面（未新开网页），并把全部 ${res.imageCount} 张图片及返修咒语写入剪贴板！在输入框按 ⌘+V 即可直接继续修图发送。`
            : `已打开 ChatGPT（返修咒语已通过链接自动填入输入框），并把全部 ${res.imageCount} 张图片写入系统剪贴板！在输入框直接按 ⌘+V 贴图即可发送。`
          : `已${res.reusedBrowserTab ? "切回当前 ChatGPT 页面" : "打开 ChatGPT"}并打开待发素材文件夹（共 ${res.imageCount} 张图），全选拖入即可发送。`,
      );
      return;
    }

    setFeedback("正在复制全部待发图片与返修咒语，并切换到靖俞账号的 Gemini…");
    const res = await runHandoff({
      tool: "gemini",
      copyImages: true,
      copyInstruction: true,
      openFolder: false,
      openUrl: targetUrl,
    });
    if (!res) return;
    if (!res.copiedImages) {
      await runHandoff({
        tool: "gemini",
        copyImages: false,
        copyInstruction: true,
        openFolder: true,
      });
    }
    setFeedback(
      res.copiedImages
        ? res.reusedBrowserTab
          ? `已切回当前打开的 Gemini 页面（未新开网页）！全部 ${res.imageCount} 张图片（含原图、标注图与参考图）及返修咒语已写入剪贴板，在输入框按 ⌘+V 即可在当前页面继续修图。`
          : `已通过「靖俞」Google 账号打开 Gemini！已将全部 ${res.imageCount} 张图片（含原图、标注图与参考图）及返修咒语写入系统剪贴板，进输入框按 ⌘+V 即可一键贴图并填入咒语。`
        : `已${res.reusedBrowserTab ? "切回当前 Gemini 页面" : "打开 Gemini"}并弹出访达素材文件夹（共 ${res.imageCount} 张图），全选拖入并粘贴咒语即可发送。`,
    );
  }

  async function handleCopyAllImages() {
    setError("");
    const res = await runHandoff({
      tool: externalSource === "gemini" ? "gemini" : "chatgpt",
      copyImages: true,
      copyInstruction: true,
      openFolder: false,
    });
    if (!res) return;
    if (res.copiedImages) {
      setFeedback(
        `已复制全部 ${res.imageCount} 张待发图片（含原图、标注预览与参考图）及返修咒语到系统剪贴板！切到 ChatGPT / Gemini 输入框按 ⌘+V 即可一键贴入。`,
      );
    } else {
      setError("系统剪贴板写入图片文件未成功，请点击「打开待发素材文件夹」直接拖入");
    }
  }

  async function handleOpenHandoffFolder() {
    setError("");
    const res = await runHandoff({
      tool: externalSource === "gemini" ? "gemini" : "chatgpt",
      copyImages: false,
      openFolder: true,
    });
    if (!res) return;
    setFeedback(
      `已打开待发素材文件夹（共 ${res.imageCount} 张图），全选拖入 ChatGPT / Gemini 即可。`,
    );
  }

  async function runImportPreview(
    file: File,
    opts?: { allowScale?: boolean; feather?: number; useFull?: boolean },
  ) {
    const activeTask = await ensureTaskSaved();
    if (!activeTask) return;
    setPreviewBusy(true);
    setError("");
    setSavedResult(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append(
        "allowUniformScale",
        String(opts?.allowScale ?? allowUniformScale),
      );
      form.append(
        "useFullExternalImage",
        String(opts?.useFull ?? useFullExternalImage),
      );
      form.append("featherRadius", String(opts?.feather ?? featherRadius));

      const response = await fetch(
        `/api/external-repair/${activeTask.id}/preview`,
        {
          method: "POST",
          body: form,
        },
      );
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "导入修复图失败");
      }
      setPreviewResult(data as PreviewResponse);
      setCompareTab("overlay");
      if (data.alignment?.dimensionStatus === "aspect_mismatch") {
        setFeedback("");
      } else if (data.alignment?.dimensionStatus === "same_aspect_scaled") {
        setFeedback(
          "已加载叠加预览。检测到同画幅分辨率变化，请在下方核对对齐并勾选等比缩放确认。",
        );
      } else {
        setFeedback("已加载叠加与合成预览，请核对商品边缘与缝线对齐后再保存。");
      }
    } catch (cause) {
      setPreviewResult(null);
      setError(cause instanceof Error ? cause.message : "导入修复图检查失败");
    } finally {
      setPreviewBusy(false);
    }
  }

  function handleFileSelected(file: File | null) {
    if (!file) return;
    setImportedFile(file);
    setAllowUniformScale(false);
    setSavedResult(null);
    void runImportPreview(file, { allowScale: false, feather: featherRadius });
  }

  async function importDownloadedFile(fileName: string, mtimeMs: number) {
    if (!task) return;
    setPreviewBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/external-repair/${task.id}/latest-download`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName }),
        },
      );
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "读取下载图片失败");
      }
      const blob = await response.blob();
      const file = new File([blob], fileName, {
        type: blob.type || "image/png",
      });
      lastImportedDownloadRef.current = `${fileName}:${mtimeMs}`;
      setDetectedDownload(null);
      setFeedback(`已自动导入刚下载的外部修复图：${fileName}`);
      handleFileSelected(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "自动导入下载图片失败");
      setPreviewBusy(false);
    }
  }

  async function checkLatestDownload(autoImportIfFound: boolean) {
    if (!task) return;
    try {
      const response = await fetch(
        `/api/external-repair/${task.id}/latest-download`,
      );
      if (!response.ok) return;
      const data = (await response.json()) as {
        found?: boolean;
        fileName?: string;
        mtimeMs?: number;
      };
      if (!data.found || !data.fileName || !data.mtimeMs) {
        if (!autoImportIfFound) {
          setFeedback("未在「下载」文件夹中找到新的图片，请先在 Gemini / ChatGPT 点击下载，或直接复制图片后在此按 ⌘+V 粘贴。");
        }
        return;
      }
      const key = `${data.fileName}:${data.mtimeMs}`;
      if (key === lastImportedDownloadRef.current) return;
      if (autoImportIfFound) {
        await importDownloadedFile(data.fileName, data.mtimeMs);
      } else {
        setDetectedDownload({
          fileName: data.fileName,
          mtimeMs: data.mtimeMs,
        });
      }
    } catch {
      // 忽略后台探测失败
    }
  }

  async function importFromSystemClipboard() {
    const activeTask = await ensureTaskSaved();
    if (!activeTask) return;
    setPreviewBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/external-repair/${activeTask.id}/paste-clipboard`,
        { method: "POST" },
      );
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "读取系统剪贴板图片失败");
      }
      const blob = await response.blob();
      const file = new File([blob], `clipboard_${Date.now()}.png`, {
        type: "image/png",
      });
      setFeedback("已从系统剪贴板导入外部修复图，正在核对对齐与预览合成…");
      handleFileSelected(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "粘贴剪贴板图片失败");
      setPreviewBusy(false);
    }
  }

  // 支持直接 ⌘+V 粘贴在 Gemini / ChatGPT 中复制的成片（即使焦点在输入框，只要剪贴板是图片也会捕获）
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const files = event.clipboardData?.files;
      if (files && files.length > 0) {
        const imgFile = Array.from(files).find((f) =>
          f.type.startsWith("image/"),
        );
        if (imgFile) {
          event.preventDefault();
          setFeedback("已捕获剪贴板中的外部修复图，正在对齐核对与预览合成…");
          handleFileSelected(imgFile);
          return;
        }
      }
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            setFeedback("已捕获剪贴板中的外部修复图，正在对齐核对与预览合成…");
            handleFileSelected(file);
            return;
          }
        }
      }
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, mask, maskDirty, featherRadius]);

  // 切回工作台窗口时自动检测 ~/Downloads 中刚从 Gemini / ChatGPT 下载的新图片
  useEffect(() => {
    if (!task) return;
    function onFocus() {
      void checkLatestDownload(autoImportDownload);
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, autoImportDownload]);

  async function handleToggleScaleConfirm(checked: boolean) {
    setAllowUniformScale(checked);
    if (importedFile) {
      await runImportPreview(importedFile, {
        allowScale: checked,
        feather: featherRadius,
      });
    }
  }

  async function handleFeatherChange(nextFeather: number) {
    setFeatherRadius(nextFeather);
    if (importedFile && previewResult?.alignment.canComposite) {
      await runImportPreview(importedFile, {
        allowScale: allowUniformScale,
        feather: nextFeather,
      });
    }
  }

  async function handleSaveComposite() {
    if (!task || !importedFile || !previewResult) return;
    if (!useFullExternalImage && previewResult.alignment.dimensionStatus === "aspect_mismatch") {
      setError("导入图画幅与原图不一致，禁止合成，请重新导出与原图同画幅的图片，或勾选「直接使用外部整图」");
      return;
    }
    if (
      !useFullExternalImage &&
      previewResult.alignment.dimensionStatus === "same_aspect_scaled" &&
      !allowUniformScale
    ) {
      setError("请先核对叠加预览，并勾选同意按原图尺寸等比缩放后再保存");
      return;
    }
    setSaveBusy(true);
    setError("");
    setFeedback("");
    try {
      const form = new FormData();
      form.append("file", importedFile);
      form.append("externalSource", externalSource);
      form.append("allowUniformScale", String(allowUniformScale));
      form.append("useFullExternalImage", String(useFullExternalImage));
      form.append("featherRadius", String(featherRadius));
      form.append("applyToConfirmed", String(applyToConfirmed));

      const response = await fetch(`/api/external-repair/${task.id}/save`, {
        method: "POST",
        body: form,
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "保存无损合成结果失败");
      }
      setSavedResult(data as SaveResponse);
      setTask(data.task);
      setFeedback(
        useFullExternalImage
          ? "已直接原样保存外部完整修复图（未按红笔裁切）为新版本 PNG！"
          : `已无损保存为新版本 PNG！回读逐像素校验通过：蒙版外 ${data.verification.outsidePixelCount.toLocaleString()} 像素差异为 0。`,
      );
      onSaved?.(data.job);
      window.dispatchEvent(new Event("workbench:refresh"));
    } catch (cause) {
      // 失败时不覆盖已有任务与蒙版，用户可直接重新导入
      setError(
        cause instanceof Error ? cause.message : "合成或保存失败，请重新导入重试",
      );
    } finally {
      setSaveBusy(false);
    }
  }

  const busy =
    savingTask || downloadingZip || handoffBusy || previewBusy || saveBusy;
  const canSaveComposite =
    Boolean(task && importedFile && previewResult) &&
    (useFullExternalImage ||
      (previewResult?.alignment.dimensionStatus !== "aspect_mismatch" &&
        (!previewResult?.alignment.requiresResizeConfirm || allowUniformScale))) &&
    !busy;

  return (
    <div
      className="inpaint-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="inpaint-dialog external-repair-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="外部局部返修"
      >
        <header className="inpaint-dialog-head">
          <div>
            <small>EXTERNAL LOCAL REPAIR</small>
            <h2>外部局部返修</h2>
            <p>
              下载素材 → 到外部编辑 → 导入修复图。仅采用圈选区域内的改动，蒙版外严格保持原图像素。
            </p>
          </div>
          <button
            type="button"
            className="settings-dialog-close"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="inpaint-dialog-body external-repair-body">
          <div className="external-repair-flow-bar" aria-label="返修流程">
            <span className={task ? "done" : "active"}>
              1. 圈选并下载素材
            </span>
            <i>→</i>
            <span className={task ? "active" : ""}>
              2. 到外部编辑（ChatGPT / Gemini）
            </span>
            <i>→</i>
            <span className={savedResult ? "done" : previewResult ? "active" : ""}>
              3. 导入修复图并无损合成
            </span>
          </div>

          {loadingDraft && (
            <p className="notice">正在检查是否有未完成的返修任务…</p>
          )}

          {restoredFromDraft && task && (
            <div className="notice external-repair-restored">
              已恢复上次未完成的返修任务与蒙版（保存于{" "}
              {new Date(task.updatedAt).toLocaleString("zh-CN")}
              ）。你可以直接切到第 3 步导入外部修复图，或继续调整选区后重新保存。
            </div>
          )}

          {feedback && (
            <div className="external-repair-feedback" role="status">
              {feedback}
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}

          {/* 第一步：圈选与准备素材 */}
          <section className="external-repair-section">
            <div className="external-repair-section-head">
              <div>
                <h3>第一步：圈选返修区域并准备素材</h3>
                <small>
                  画笔圈选需要修改的部位，支持橡皮擦、撤销、清空与缩放；保存的蒙版与底图像素尺寸严格一致。
                </small>
              </div>
              {task && (
                <span className="badge success">
                  已保存选区 · {task.baseWidth}×{task.baseHeight}
                </span>
              )}
            </div>

            <InpaintEditor
              src={sourceUrl}
              initialMask={initialMaskUrl}
              hint="用画笔圈出需要返修的区域（红色为已选区），可用橡皮擦微调或滚轮/滑块缩放，⌘/Ctrl+Z 撤销。"
              onChange={handleMaskChange}
            />

            <div className="external-repair-form-grid">
              <label className="field">
                哪里有问题
                <input
                  type="text"
                  maxLength={600}
                  placeholder="例如：标注区域内从上往下数第二颗纽扣变形且偏色"
                  value={issueDescription}
                  onChange={(e) => setIssueDescription(e.target.value)}
                />
              </label>
              <label className="field">
                改成什么
                <input
                  type="text"
                  maxLength={600}
                  placeholder="例如：参照商品特写恢复纽扣形状、颜色和大小，保持纽扣中心位置及周围缝线"
                  value={targetChange}
                  onChange={(e) => setTargetChange(e.target.value)}
                />
              </label>
            </div>

            <label className="field">
              备注（可选，随任务持久化保存）
              <input
                type="text"
                maxLength={1000}
                placeholder="例如：第 1 轮返修，重点核对门襟走线"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>

            <div className="external-repair-instruction-box">
              <div className="external-repair-instruction-head">
                <b>可编辑返修指令（已附带通用服装保护要求）</b>
                <div className="external-repair-inline-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={rebuildInstruction}
                  >
                    按上方内容重生成
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void copyInstruction()}
                  >
                    📋 复制返修指令
                  </button>
                </div>
              </div>
              <textarea
                rows={5}
                maxLength={3000}
                value={instruction}
                onChange={(e) => {
                  setInstruction(e.target.value);
                  setInstructionTouched(true);
                }}
              />
            </div>

            <div className="external-repair-actions-row">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void saveTaskAndMaterials()}
              >
                {savingTask
                  ? "正在保存选区与生成标注预览…"
                  : task && !maskDirty
                    ? "更新返修任务与指令"
                    : "保存返修任务并生成素材"}
              </button>
              {task && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void downloadAllMaterialsZip()}
                >
                  {downloadingZip
                    ? "正在打包素材…"
                    : "⬇ 打包下载全部素材 (.zip)"}
                </button>
              )}
            </div>

            {task && materials.length > 0 && (
              <div className="external-repair-materials">
                <div className="external-repair-materials-head">
                  <b>已就绪的返修素材（干净底图与标注预览分开保存）</b>
                  <small>
                    可单独下载，或点击上方按钮打包下载全部素材与指令文本
                  </small>
                </div>
                <div className="external-repair-material-grid">
                  {materials
                    .filter((item) => item.kind !== "mask")
                    .map((item) => (
                      <div
                        className="external-repair-material-card"
                        key={item.key}
                      >
                        <button
                          type="button"
                          className="image-button"
                          onClick={() =>
                            setZoomPreview({ images: [item.url], index: 0 })
                          }
                        >
                          <img
                            src={item.url}
                            alt={item.label}
                            loading="lazy"
                            decoding="async"
                          />
                        </button>
                        <div className="external-repair-material-meta">
                          <b>{item.label}</b>
                          <a
                            className="button secondary"
                            href={item.url}
                            download
                            onClick={() =>
                              setFeedback(`已开始下载：${item.label}`)
                            }
                          >
                            ↓ 下载
                          </a>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </section>

          {/* 第二步：打开外部编辑工具 */}
          <section className="external-repair-section">
            <div className="external-repair-section-head">
              <div>
                <h3>第二步：一键带素材与咒语跳转外部编辑（不调用第三方生图 API）</h3>
                <small>
                  ChatGPT 会自动把咒语带入输入框并复制全部待发图片（原图 + 标注预览 + 商品特写），进页面按 ⌘+V 贴图点发送即可；Gemini 会自动复制咒语并弹出待发素材文件夹（粘贴咒语 + 拖入图片即可发送）。
                </small>
              </div>
            </div>
            <div className="external-repair-tool-buttons">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void handleOpenExternalTool("chatgpt")}
              >
                {handoffBusy && externalSource === "chatgpt"
                  ? "正在准备图片并打开 ChatGPT…"
                  : "🌐 带图与咒语打开 ChatGPT"}
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void handleOpenExternalTool("gemini")}
              >
                {handoffBusy && externalSource === "gemini"
                  ? "正在打开靖俞账号的 Gemini…"
                  : "✨ 带图与咒语打开 Gemini（靖俞账号）"}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void handleCopyAllImages()}
              >
                🖼 复制全部待发图片（⌘+V 贴图）
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void handleOpenHandoffFolder()}
              >
                📂 打开待发素材文件夹
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => void copyInstruction()}
              >
                📋 复制返修咒语
              </button>
            </div>
            {feedback && (
              <div className="external-repair-feedback" role="status">
                {feedback}
              </div>
            )}
          </section>

          {/* 第三步：导回、对齐核对与无损合成 */}
          <section className="external-repair-section">
            <div className="external-repair-section-head">
              <div>
                <h3>第三步：导入外部修复图、核对对齐并无损合成</h3>
                <small>
                  快捷导回：① 在 Gemini 点图片右上角「复制」后切回此处直接按 ⌘+V 粘贴；② 点「↓ 下载」后切回工作台会自动检测并导入刚下载的图；③ 也支持拖拽或手动选择 PNG / JPG / WebP。
                </small>
              </div>
            </div>

            {detectedDownload && (
              <div className="external-repair-feedback">
                <span>
                  检测到刚下载的新图片：<b>{detectedDownload.fileName}</b>
                </span>{" "}
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void importDownloadedFile(
                      detectedDownload.fileName,
                      detectedDownload.mtimeMs,
                    )
                  }
                >
                  一键导入并预览合成
                </button>
              </div>
            )}

            <div
              className="external-repair-import-controls"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) handleFileSelected(dropped);
              }}
            >
              <label className="field external-repair-source-select">
                外部来源标记
                <select
                  value={externalSource}
                  onChange={(e) =>
                    setExternalSource(e.target.value as ExternalRepairTool)
                  }
                >
                  <option value="chatgpt">ChatGPT</option>
                  <option value="gemini">Gemini（Nano Banana）</option>
                  <option value="other">其他外部工具</option>
                </select>
              </label>

              <div className="external-repair-upload-box">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                  onChange={(e) =>
                    handleFileSelected(e.target.files?.[0] || null)
                  }
                />
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {previewBusy
                    ? "正在解码与对齐检查…"
                    : importedFile
                      ? `重新选择修复图（当前：${importedFile.name}）`
                      : "选择外部修复图（或直接 ⌘+V 粘贴 / 拖入）"}
                </button>
              </div>

              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void importFromSystemClipboard()}
              >
                📋 一键粘贴剪贴板图片
              </button>

              {task && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void checkLatestDownload(true)}
                >
                  📥 一键导入刚下载的图
                </button>
              )}
            </div>

            <label className="external-repair-checkbox inline">
              <input
                type="checkbox"
                checked={autoImportDownload}
                onChange={(e) => setAutoImportDownload(e.target.checked)}
              />
              <span>
                在 Gemini / ChatGPT 点击「↓ 下载」后，切回工作台自动导入刚下载的最新图片
              </span>
            </label>

            {previewResult && (
              <div className="external-repair-preview-panel">
                <div className="external-repair-metrics-row">
                  <span>
                    底图尺寸：{previewResult.alignment.baseWidth}×
                    {previewResult.alignment.baseHeight}
                  </span>
                  <span>
                    导入图尺寸：{previewResult.alignment.externalWidth}×
                    {previewResult.alignment.externalHeight}（
                    {previewResult.alignment.externalFormat.toUpperCase()}）
                  </span>
                  <span
                    className={`badge ${
                      previewResult.alignment.dimensionStatus === "exact"
                        ? "success"
                        : previewResult.alignment.dimensionStatus ===
                            "same_aspect_scaled"
                          ? "wait"
                          : "error"
                    }`}
                  >
                    {previewResult.alignment.dimensionStatus === "exact"
                      ? "尺寸完全匹配"
                      : previewResult.alignment.dimensionStatus ===
                          "same_aspect_scaled"
                        ? "同画幅 · 分辨率不同"
                        : "画幅不一致（禁止合成）"}
                  </span>
                  <span>
                    蒙版外边缘对齐度：
                    {Math.round(
                      previewResult.alignment.outsideEdgeCorrelation * 100,
                    )}
                    %
                  </span>
                </div>

                {previewResult.alignment.warnings.length > 0 && (
                  <div
                    className={
                      previewResult.alignment.dimensionStatus ===
                      "aspect_mismatch"
                        ? "inpaint-qc-fail"
                        : "inpaint-qc-issues"
                    }
                  >
                    <b>
                      {previewResult.alignment.dimensionStatus ===
                      "aspect_mismatch"
                        ? "画幅不匹配，已阻止合成"
                        : "对齐与画幅提示"}
                    </b>
                    <ul>
                      {previewResult.alignment.warnings.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {previewResult.alignment.requiresResizeConfirm && (
                  <label className="external-repair-checkbox warning">
                    <input
                      type="checkbox"
                      checked={allowUniformScale}
                      disabled={busy}
                      onChange={(e) =>
                        void handleToggleScaleConfirm(e.target.checked)
                      }
                    />
                    <span>
                      我已在下方叠加预览中核对商品边缘与缝线对齐，确认将导入图从{" "}
                      {previewResult.alignment.externalWidth}×
                      {previewResult.alignment.externalHeight} 等比缩放至原图尺寸{" "}
                      {previewResult.alignment.baseWidth}×
                      {previewResult.alignment.baseHeight} 后再合成
                    </span>
                  </label>
                )}

                <div className="external-repair-compare-tabs">
                  <button
                    type="button"
                    className={compareTab === "overlay" ? "active" : ""}
                    onClick={() => setCompareTab("overlay")}
                  >
                    叠加对齐核对
                  </button>
                  <button
                    type="button"
                    className={compareTab === "composite" ? "active" : ""}
                    disabled={!previewResult.compositePreviewDataUrl}
                    onClick={() => setCompareTab("composite")}
                  >
                    合成效果预览
                  </button>
                  <button
                    type="button"
                    className={compareTab === "side_by_side" ? "active" : ""}
                    disabled={!previewResult.compositePreviewDataUrl}
                    onClick={() => setCompareTab("side_by_side")}
                  >
                    原图 vs 合成对比
                  </button>
                </div>

                {compareTab === "overlay" && (
                  <div className="external-repair-overlay-box">
                    <div className="external-repair-overlay-toolbar">
                      <label className="inpaint-zoom">
                        外部图透明度
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={overlayOpacity}
                          onChange={(e) =>
                            setOverlayOpacity(Number(e.target.value))
                          }
                        />
                        <span>{overlayOpacity}%</span>
                      </label>
                      <label className="external-repair-checkbox inline">
                        <input
                          type="checkbox"
                          checked={showMaskOutline}
                          onChange={(e) => setShowMaskOutline(e.target.checked)}
                        />
                        <span>显示圈选蒙版区域</span>
                      </label>
                    </div>
                    <div className="external-repair-overlay-stage">
                      <img
                        src={previewResult.basePreviewUrl}
                        alt="原图底图"
                        className="overlay-base"
                      />
                      <img
                        src={previewResult.externalPreviewDataUrl}
                        alt="外部修复图叠加"
                        className="overlay-top"
                        style={{ opacity: overlayOpacity / 100 }}
                      />
                      {showMaskOutline && (
                        <img
                          src={previewResult.maskUrl}
                          alt="蒙版选区"
                          className="overlay-mask"
                        />
                      )}
                    </div>
                    <p className="inpaint-hint">
                      拖动透明度滑块核对纽扣、缝线、衣领及边缘是否重合；即便尺寸一致，如发现裁切偏移也请重新导出。
                    </p>
                  </div>
                )}

                {compareTab === "composite" &&
                  previewResult.compositePreviewDataUrl && (
                    <div className="external-repair-single-preview">
                      <button
                        type="button"
                        className="image-button"
                        onClick={() =>
                          setZoomPreview({
                            images: [
                              previewResult.basePreviewUrl,
                              previewResult.compositePreviewDataUrl!,
                            ],
                            index: 1,
                          })
                        }
                      >
                        <img
                          src={previewResult.compositePreviewDataUrl}
                          alt="蒙版内合成预览"
                        />
                        <span>
                          蒙版内变化像素：
                          {previewResult.insideChangedPixels.toLocaleString()}{" "}
                          px（点击查看大图）
                        </span>
                      </button>
                    </div>
                  )}

                {compareTab === "side_by_side" &&
                  previewResult.compositePreviewDataUrl && (
                    <div className="inpaint-compare-grid">
                      <button
                        type="button"
                        className="image-button"
                        onClick={() =>
                          setZoomPreview({
                            images: [
                              previewResult.basePreviewUrl,
                              previewResult.compositePreviewDataUrl!,
                            ],
                            index: 0,
                          })
                        }
                      >
                        <b>原图底图</b>
                        <img src={previewResult.basePreviewUrl} alt="原图底图" />
                        <span>点击查看大图</span>
                      </button>
                      <button
                        type="button"
                        className="image-button"
                        onClick={() =>
                          setZoomPreview({
                            images: [
                              previewResult.basePreviewUrl,
                              previewResult.compositePreviewDataUrl!,
                            ],
                            index: 1,
                          })
                        }
                      >
                        <b>蒙版内合成预览</b>
                        <img
                          src={previewResult.compositePreviewDataUrl}
                          alt="蒙版内合成预览"
                        />
                        <span>点击查看大图</span>
                      </button>
                    </div>
                  )}

                <div className="external-repair-save-options">
                  <label className="inpaint-zoom">
                    蒙版内边缘过渡（仅限蒙版内，蒙版外 0 改动）
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={1}
                      value={featherRadius}
                      disabled={busy}
                      onChange={(e) =>
                        void handleFeatherChange(Number(e.target.value))
                      }
                    />
                    <span>{featherRadius}px</span>
                  </label>

                  <label className="external-repair-checkbox">
                    <input
                      type="checkbox"
                      checked={useFullExternalImage}
                      disabled={busy}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setUseFullExternalImage(checked);
                        if (importedFile) {
                          void runImportPreview(importedFile, { useFull: checked });
                        }
                      }}
                    />
                    <span>
                      <b>直接使用外部整图（不按红笔边缘裁切）</b>
                      —— 当 Gemini/ChatGPT 整张图已修好时勾选，100% 原样导入，适合条纹间距或版型整体微调
                    </span>
                  </label>

                  <label className="external-repair-checkbox">
                    <input
                      type="checkbox"
                      checked={applyToConfirmed}
                      disabled={busy}
                      onChange={(e) => setApplyToConfirmed(e.target.checked)}
                    />
                    <span>
                      另存为新版本后，同时设为当前步骤的确认图（原图与所有旧版本仍完整保留）
                    </span>
                  </label>
                </div>

                <div className="inpaint-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={onClose}
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!canSaveComposite}
                    onClick={() => void handleSaveComposite()}
                  >
                    {saveBusy
                      ? "正在保存…"
                      : useFullExternalImage
                        ? "✅ 直接使用外部整图并另存为新版本 PNG"
                        : "✅ 确认无损合成并另存为新版本 PNG"}
                  </button>
                </div>
              </div>
            )}

            {savedResult && (
              <div className="external-repair-saved-card">
                <div className="external-repair-saved-head">
                  <b>✅ 已另存为无损 PNG 新版本（逐像素验证通过）</b>
                  <span>
                    尺寸 {savedResult.verification.width}×
                    {savedResult.verification.height} · 蒙版外{" "}
                    {savedResult.verification.outsidePixelCount.toLocaleString()}{" "}
                    像素差异为 0 · 蒙版内更新{" "}
                    {savedResult.verification.insideChangedPixels.toLocaleString()}{" "}
                    像素
                  </span>
                </div>
                <div className="external-repair-saved-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() =>
                      setZoomPreview({
                        images: [
                          sourceUrl,
                          savedResult.job.outputImages[0],
                        ],
                        index: 1,
                      })
                    }
                  >
                    查看对比大图
                  </button>
                  <a
                    className="button secondary"
                    href={savedResult.job.outputImages[0]}
                    download
                  >
                    ↓ 下载无损 PNG
                  </a>
                  <button type="button" className="primary" onClick={onClose}>
                    完成并返回工作台
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </section>

      {zoomPreview && (
        <ImagePreviewDialog
          images={zoomPreview.images}
          index={zoomPreview.index}
          onClose={() => setZoomPreview(null)}
        />
      )}
    </div>
  );
}
