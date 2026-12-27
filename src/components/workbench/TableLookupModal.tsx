"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  ExistingProjectDiff,
  SavedTableSession,
  TableCandidateImage,
  TableColumnMapping,
  TableSkuSearchResult,
} from "@/lib/table-sku-lookup";

type PoseTemplateGroup = {
  id: string;
  name: string;
  productTypes: string[];
  shotType: string;
  images: [string, string, string];
  poseNames: [string, string, string];
};

type SheinCandidateGroup = {
  productId?: string;
  title?: string;
  url?: string;
  images?: string[];
  selectedImages?: string[];
};

type SlotKey = "product" | "model" | "pose_1" | "pose_2" | "pose_3";

type LocalRecentSpreadsheet = {
  fileName: string;
  filePath: string;
  folderLabel: string;
  size: number;
  mtimeMs: number;
  updatedAt: string;
};

type LocalDownloadingSpreadsheet = {
  fileName: string;
  folderLabel: string;
  mtimeMs: number;
};

type Props = {
  open: boolean;
  initialSku?: string;
  onClose: () => void;
  onLookupHdProduct?: (sku: string) => void;
};

const SLOT_LABELS: Record<SlotKey, string> = {
  product: "商品参考图",
  model: "换装模特图",
  pose_1: "姿势 01",
  pose_2: "姿势 02",
  pose_3: "姿势 03",
};

const POSE_SLOT_KEYS: SlotKey[] = ["pose_1", "pose_2", "pose_3"];

export default function TableLookupModal({
  open,
  initialSku = "",
  onClose,
  onLookupHdProduct,
}: Props) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sessions, setSessions] = useState<SavedTableSession[]>([]);
  const [activeTableId, setActiveTableId] = useState("");
  const [uploadBusy, setUploadBusy] = useState(false);
  const [onlineUrl, setOnlineUrl] = useState("");
  const [showOnlineInput, setShowOnlineInput] = useState(false);
  const [onlineError, setOnlineError] = useState<{
    error: string;
    fallbackHint?: string;
  } | null>(null);

  // WPS / 金山文档外链跳转与最近下载一键导入
  const [showWpsPanel, setShowWpsPanel] = useState(false);
  const [wpsBusy, setWpsBusy] = useState(false);
  const [wpsNotice, setWpsNotice] = useState("");
  const [recentFiles, setRecentFiles] = useState<LocalRecentSpreadsheet[]>([]);
  const [downloadingFiles, setDownloadingFiles] = useState<LocalDownloadingSpreadsheet[]>([]);

  // 工作表与列映射设置
  const [showMapping, setShowMapping] = useState(false);
  const [mappingBusy, setMappingBusy] = useState(false);
  const [draftSheet, setDraftSheet] = useState("");
  const [draftHeaderRow, setDraftHeaderRow] = useState(1);
  const [draftMapping, setDraftMapping] = useState<TableColumnMapping>({
    productImgCols: [],
    modelImgCols: [],
    refImgCols: [],
    colorImgCols: [],
  });

  // 货号搜索与结果
  const [querySku, setQuerySku] = useState(initialSku);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchResult, setSearchResult] = useState<TableSkuSearchResult | null>(null);

  // 槽位与候选池
  const [slots, setSlots] = useState<Record<SlotKey, TableCandidateImage | null>>({
    product: null,
    model: null,
    pose_1: null,
    pose_2: null,
    pose_3: null,
  });
  const [colorRefImage, setColorRefImage] = useState<TableCandidateImage | null>(null);
  const [candidates, setCandidates] = useState<TableCandidateImage[]>([]);
  const [failedItems, setFailedItems] = useState<
    Array<{ label: string; originUrl?: string; error: string }>
  >([]);
  const [replaceSlots, setReplaceSlots] = useState<Record<SlotKey, boolean>>({
    product: false,
    model: false,
    pose_1: false,
    pose_2: false,
    pose_3: false,
  });
  const [draggedImageId, setDraggedImageId] = useState<string | null>(null);
  const [dragSourceSlot, setDragSourceSlot] = useState<SlotKey | "pool" | null>(null);

  // 补图面板（粘贴参考链接 / 姿势库 / SHEIN 找图）
  const [supplementTab, setSupplementTab] = useState<"links" | "pose_library" | "shein">("links");
  const [pasteLinksText, setPasteLinksText] = useState("");
  const [linksBusy, setLinksBusy] = useState(false);
  const [linksNotice, setLinksNotice] = useState("");

  const [poseGroups, setPoseGroups] = useState<PoseTemplateGroup[]>([]);
  const [poseGroupsLoaded, setPoseGroupsLoaded] = useState(false);
  const [poseGroupsBusy, setPoseGroupsBusy] = useState(false);

  const [sheinQuery, setSheinQuery] = useState("");
  const [sheinCategory, setSheinCategory] = useState<string>("套装");
  const [sheinBusy, setSheinBusy] = useState(false);
  const [sheinError, setSheinError] = useState("");
  const [sheinGroups, setSheinGroups] = useState<SheinCandidateGroup[]>([]);

  // 应用与保存状态
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyNotice, setApplyNotice] = useState("");
  const [applyError, setApplyError] = useState("");
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [slotUploadBusy, setSlotUploadBusy] = useState<SlotKey | null>(null);
  const [previewImage, setPreviewImage] = useState<TableCandidateImage | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeTableId) || null,
    [sessions, activeTableId],
  );

  // 打开时同步初始货号并加载历史表格
  useEffect(() => {
    if (!open) return;
    if (initialSku.trim()) setQuerySku(initialSku.trim());
    void (async () => {
      try {
        const res = await fetch("/api/table-lookup");
        if (!res.ok) return;
        const data = (await res.json()) as { sessions?: SavedTableSession[] };
        const list = data.sessions || [];
        setSessions(list);
        if (list.length > 0) {
          setActiveTableId((prev) => prev || list[0].id);
        }
      } catch {
        // 忽略首次读取异常
      }
    })();
  }, [open, initialSku]);

  // 切换表格时同步映射配置表单
  useEffect(() => {
    if (!activeSession) return;
    setDraftSheet(activeSession.activeSheet);
    setDraftHeaderRow(activeSession.headerRow || 1);
    setDraftMapping(activeSession.mapping);
  }, [activeSession]);

  // 加载本地「下载/桌面」最近表格与下载中文件
  const refreshWpsRecentFiles = useCallback(async () => {
    try {
      const res = await fetch("/api/table-lookup/wps");
      if (!res.ok) return;
      const data = (await res.json()) as {
        readyFiles?: LocalRecentSpreadsheet[];
        downloadingFiles?: LocalDownloadingSpreadsheet[];
      };
      setRecentFiles(data.readyFiles || []);
      setDownloadingFiles(data.downloadingFiles || []);
    } catch {
      // ignore
    }
  }, []);

  // 打开 WPS 接收区时自动刷新，回到工作台窗口时立即检测新下载好的表格
  useEffect(() => {
    if (!open || !showWpsPanel) return;
    void refreshWpsRecentFiles();
    const onFocus = () => void refreshWpsRecentFiles();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => void refreshWpsRecentFiles(), 3000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [open, showWpsPanel, refreshWpsRecentFiles]);

  const handleOpenWpsApp = async (action: "open_wps" | "open_kdocs") => {
    setWpsBusy(true);
    setShowWpsPanel(true);
    setWpsNotice("");
    try {
      const res = await fetch("/api/table-lookup/wps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "跳转失败");
      if (data.openUrl) window.open(data.openUrl, "_blank", "noopener,noreferrer");
      setWpsNotice(data.message || "已打开外部表格软件，导出 .xlsx 后回到这里一键导入即可。");
      void refreshWpsRecentFiles();
    } catch (err) {
      setWpsNotice(err instanceof Error ? err.message : "打开 WPS 失败");
    } finally {
      setWpsBusy(false);
    }
  };

  const handleImportRecentLocalFile = async (file: LocalRecentSpreadsheet) => {
    setUploadBusy(true);
    setSearchError("");
    try {
      const res = await fetch("/api/table-lookup/wps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import_local_file", filePath: file.filePath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "导入表格失败");
      const session = data.session as SavedTableSession;
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
      setActiveTableId(session.id);
      setSearchResult(null);
      setWpsNotice(`已成功导入「${file.fileName}」，可直接输入货号查图！`);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "一键导入失败");
    } finally {
      setUploadBusy(false);
    }
  };

  // 加载姿势库
  useEffect(() => {
    if (!open || supplementTab !== "pose_library" || poseGroupsLoaded) return;
    setPoseGroupsBusy(true);
    void (async () => {
      try {
        const res = await fetch("/api/pose-library");
        if (res.ok) {
          const data = (await res.json()) as PoseTemplateGroup[];
          setPoseGroups(Array.isArray(data) ? data : []);
        }
      } finally {
        setPoseGroupsLoaded(true);
        setPoseGroupsBusy(false);
      }
    })();
  }, [open, supplementTab, poseGroupsLoaded]);

  // 根据搜索结果分配初始槽位与候选池
  const hydrateFromSearchResult = useCallback((result: TableSkuSearchResult) => {
    setSearchResult(result);
    setFailedItems(result.failedItems || []);
    setApplyError("");
    setApplyNotice("");
    setSavedProjectId(null);

    const nextSlots: Record<SlotKey, TableCandidateImage | null> = {
      product: null,
      model: null,
      pose_1: null,
      pose_2: null,
      pose_3: null,
    };
    let nextColor: TableCandidateImage | null = null;
    const pool: TableCandidateImage[] = [];

    for (const img of result.images) {
      if (img.suggestedRole === "product" && !nextSlots.product) {
        nextSlots.product = img;
      } else if (img.suggestedRole === "model" && !nextSlots.model) {
        nextSlots.model = img;
      } else if (img.suggestedRole === "pose_1" && !nextSlots.pose_1) {
        nextSlots.pose_1 = img;
      } else if (img.suggestedRole === "pose_2" && !nextSlots.pose_2) {
        nextSlots.pose_2 = img;
      } else if (img.suggestedRole === "pose_3" && !nextSlots.pose_3) {
        nextSlots.pose_3 = img;
      } else if (img.suggestedRole === "color" && !nextColor) {
        nextColor = img;
      } else {
        pool.push(img);
      }
    }

    setSlots(nextSlots);
    setColorRefImage(nextColor);
    setCandidates(pool);
    // 默认保护已有项目中已确认的槽位（不勾选覆盖）
    setReplaceSlots({
      product: false,
      model: false,
      pose_1: false,
      pose_2: false,
      pose_3: false,
    });
    if (result.matchedRow?.productName) {
      setSheinQuery(result.matchedRow.productName);
    }
  }, []);

  const handleUploadFile = async (file: File) => {
    setUploadBusy(true);
    setSearchError("");
    setOnlineError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/table-lookup", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "表格上传失败");
      const session = data.session as SavedTableSession;
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
      setActiveTableId(session.id);
      setSearchResult(null);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "表格上传失败");
    } finally {
      setUploadBusy(false);
    }
  };

  const handleImportOnlineSheet = async () => {
    const url = onlineUrl.trim();
    if (!url) return;
    setUploadBusy(true);
    setOnlineError(null);
    setSearchError("");
    try {
      const res = await fetch("/api/table-lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ onlineUrl: url }),
      });
      const data = await res.json();
      if (!res.ok) {
        setOnlineError({
          error: data.error || "无法直接读取该在线表格",
          fallbackHint: data.fallbackHint,
        });
        return;
      }
      const session = data.session as SavedTableSession;
      setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
      setActiveTableId(session.id);
      setShowOnlineInput(false);
      setOnlineUrl("");
    } catch (err) {
      setOnlineError({
        error: err instanceof Error ? err.message : "在线表格链接访问失败",
        fallbackHint: "请导出为 .xlsx 文件后上传本地表格。",
      });
    } finally {
      setUploadBusy(false);
    }
  };

  const handleSaveMapping = async () => {
    if (!activeTableId) return;
    setMappingBusy(true);
    setSearchError("");
    try {
      const res = await fetch(`/api/table-lookup/${activeTableId}/search`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sheetName: draftSheet,
          headerRow: draftHeaderRow,
          mapping: draftMapping,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "更新列映射失败");
      const updated = data.session as SavedTableSession;
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setShowMapping(false);
      if (querySku.trim()) {
        void handleSearchSku(querySku.trim());
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "更新列映射失败");
    } finally {
      setMappingBusy(false);
    }
  };

  const handleSearchSku = async (overrideSku?: string, selectedRowNumber?: number) => {
    const targetSku = (overrideSku ?? querySku).trim();
    if (!activeTableId) {
      setSearchError("请先上传或选择一个 WPS / Excel 表格");
      return;
    }
    if (!targetSku && !selectedRowNumber) {
      setSearchError("请输入要查找的货号或完整 SKU");
      return;
    }
    setSearchBusy(true);
    setSearchError("");
    try {
      const res = await fetch(`/api/table-lookup/${activeTableId}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: targetSku,
          selectedRowNumber,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "表格查图失败");
      hydrateFromSearchResult(data as TableSkuSearchResult);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "表格查图失败");
    } finally {
      setSearchBusy(false);
    }
  };

  // 将某张图片指派到指定槽位（原槽位图退回候选池）
  const assignImageToSlot = (img: TableCandidateImage, targetSlot: SlotKey) => {
    setSlots((prev) => {
      const next = { ...prev };
      const displaced = next[targetSlot];
      // 如果 img 当前已在别的槽位，先清掉原槽位
      (Object.keys(next) as SlotKey[]).forEach((k) => {
        if (next[k]?.id === img.id) next[k] = null;
      });
      next[targetSlot] = img;
      setCandidates((pool) => {
        const filtered = pool.filter((item) => item.id !== img.id);
        if (displaced && displaced.id !== img.id && !filtered.some((x) => x.id === displaced.id)) {
          return [...filtered, displaced];
        }
        return filtered;
      });
      return next;
    });
  };

  // 从槽位移除图片（退回候选池）
  const removeSlotImage = (slotKey: SlotKey) => {
    setSlots((prev) => {
      const current = prev[slotKey];
      if (!current) return prev;
      setCandidates((pool) =>
        pool.some((x) => x.id === current.id) ? pool : [...pool, current],
      );
      return { ...prev, [slotKey]: null };
    });
  };

  // 姿势 01 / 02 / 03 左右换位
  const swapPoseSlots = (a: SlotKey, b: SlotKey) => {
    setSlots((prev) => ({ ...prev, [a]: prev[b], [b]: prev[a] }));
  };

  // 自动补入空姿势槽
  const fillEmptyPoseSlots = (incoming: TableCandidateImage[]) => {
    setSlots((prev) => {
      const next = { ...prev };
      const remaining: TableCandidateImage[] = [];
      for (const img of incoming) {
        const emptySlot = POSE_SLOT_KEYS.find((k) => !next[k]);
        if (emptySlot) {
          next[emptySlot] = img;
        } else {
          remaining.push(img);
        }
      }
      if (remaining.length > 0) {
        setCandidates((pool) => {
          const existingIds = new Set(pool.map((p) => p.id));
          return [...pool, ...remaining.filter((r) => !existingIds.has(r.id))];
        });
      }
      return next;
    });
  };

  // 粘贴参考链接 / SHEIN 商品页链接
  const handleFetchReferenceLinks = async () => {
    const raw = pasteLinksText.trim();
    if (!raw) return;
    setLinksBusy(true);
    setLinksNotice("");
    try {
      const res = await fetch("/api/table-lookup/fetch-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          links: raw,
          sku: searchResult?.matchedRow?.sku || querySku.trim() || "REF",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "参考链接拉取失败");
      const newImages = (data.images || []) as TableCandidateImage[];
      const newFailed = (data.failedItems || []) as Array<{
        label: string;
        originUrl?: string;
        error: string;
      }>;
      if (newFailed.length > 0) {
        setFailedItems((prev) => [...prev, ...newFailed]);
      }
      if (newImages.length > 0) {
        fillEmptyPoseSlots(newImages);
        setLinksNotice(
          `成功拉取 ${newImages.length} 张参考图${newFailed.length ? `（${newFailed.length} 条链接失效，已保留可用素材）` : ""}，已优先补入空姿势槽。`,
        );
      } else {
        setLinksNotice("未拉取到有效图片，请查看下方失败原因。");
      }
      setPasteLinksText("");
    } catch (err) {
      setLinksNotice(err instanceof Error ? err.message : "参考链接拉取失败");
    } finally {
      setLinksBusy(false);
    }
  };

  // 从姿势库补图（仅补空槽，或明确覆盖）
  const applyPoseLibraryGroup = (group: PoseTemplateGroup, mode: "fill_empty" | "replace_all") => {
    const groupImages: TableCandidateImage[] = group.images.map((url, idx) => ({
      id: `pose-lib:${group.id}:${idx}`,
      url,
      thumbnailUrl: url,
      sourceType: "pose_library",
      sourceLabel: `姿势库 · ${group.name} (${idx + 1})`,
      lowResolution: false,
      clarityNote: "姿势库正式素材",
      suggestedRole: `pose_${idx + 1}` as "pose_1" | "pose_2" | "pose_3",
    }));

    if (mode === "fill_empty") {
      fillEmptyPoseSlots(groupImages);
    } else {
      setSlots((prev) => ({
        ...prev,
        pose_1: groupImages[0],
        pose_2: groupImages[1],
        pose_3: groupImages[2],
      }));
    }
  };

  // 调用现有 SHEIN 找图能力
  const handleRunSheinFinder = async () => {
    const q = sheinQuery.trim();
    if (q.length < 3) {
      setSheinError("请输入至少 3 个字符的商品描述关键词（如 knit cardigan set）");
      return;
    }
    setSheinBusy(true);
    setSheinError("");
    try {
      const res = await fetch("/api/shein-references/find", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: q,
          category: sheinCategory,
          minimumReferenceImages: 3,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "SHEIN 找图失败");
      const groups: SheinCandidateGroup[] = Array.isArray(data.candidates)
        ? data.candidates
        : Array.isArray(data.products)
          ? data.products
          : data.selectedImages
            ? [{ title: data.title || q, url: data.url, images: data.selectedImages }]
            : [];
      setSheinGroups(groups);
      if (!groups.length) {
        setSheinError("未返回可用 SHEIN 候选图组，可直接在「粘贴参考链接」中粘贴 SHEIN 商品页或原图直链。");
      }
    } catch (err) {
      setSheinError(err instanceof Error ? err.message : "SHEIN 找图失败");
    } finally {
      setSheinBusy(false);
    }
  };

  // 选中 SHEIN 候选组后拉取为本地素材并补入空姿势槽
  const handleImportSheinGroup = async (group: SheinCandidateGroup) => {
    const urls = (group.selectedImages || group.images || []).slice(0, 4);
    if (!urls.length) return;
    setLinksBusy(true);
    try {
      const res = await fetch("/api/table-lookup/fetch-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          links: urls,
          sku: searchResult?.matchedRow?.sku || querySku.trim() || "SHEIN",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存 SHEIN 参考图失败");
      const imgs = ((data.images || []) as TableCandidateImage[]).map((img, idx) => ({
        ...img,
        sourceType: "shein" as const,
        sourceLabel: `SHEIN 参考图 ${idx + 1}`,
        originUrl: group.url || img.originUrl,
      }));
      fillEmptyPoseSlots(imgs);
      setLinksNotice(`已保存 ${imgs.length} 张 SHEIN 参考图并补入空姿势槽（已记录原商品链接）。`);
    } catch (err) {
      setSheinError(err instanceof Error ? err.message : "保存 SHEIN 参考图失败");
    } finally {
      setLinksBusy(false);
    }
  };

  // 拖拽排序与槽位指派
  const handleDropOnSlot = (targetSlot: SlotKey) => {
    if (!draggedImageId) return;
    let found: TableCandidateImage | null = null;
    if (dragSourceSlot === "pool") {
      found = candidates.find((c) => c.id === draggedImageId) || null;
    } else if (dragSourceSlot) {
      found = slots[dragSourceSlot];
    }
    if (found) {
      if (dragSourceSlot && dragSourceSlot !== "pool" && dragSourceSlot !== targetSlot) {
        swapPoseSlots(dragSourceSlot, targetSlot);
      } else {
        assignImageToSlot(found, targetSlot);
      }
    }
    setDraggedImageId(null);
    setDragSourceSlot(null);
  };

  // 直接上传本地图片到指定槽位（如换装模特图、商品图或姿势槽）
  const handleUploadSlotFile = async (slotKey: SlotKey, file: File) => {
    const sku = searchResult?.matchedRow?.sku || querySku.trim() || "UPLOAD";
    setSlotUploadBusy(slotKey);
    setApplyError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("sku", sku);
      form.append("name", `table-slot-${slotKey}`);
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok || !data.url) throw new Error(data.error || "图片上传失败");
      const uploaded: TableCandidateImage = {
        id: `local-upload:${slotKey}:${Date.now()}`,
        url: data.url as string,
        thumbnailUrl: `${data.url as string}?thumbnail=480`,
        sourceType: "existing",
        sourceLabel: "本地上传",
        lowResolution: false,
        clarityNote: "本地上传原图",
        suggestedRole: slotKey,
      };
      assignImageToSlot(uploaded, slotKey);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "上传本地图片失败");
    } finally {
      setSlotUploadBusy(null);
    }
  };

  // 保存正式素材并统一写入全部流程（商品资料 + 服装换装 + 三种姿势），可选直接跳转
  const handleApplyAndGo = async (targetStep: "all" | "details" | "tryon" | "pose") => {
    const sku = searchResult?.matchedRow?.sku || querySku.trim();
    if (!sku) {
      setApplyError("请先查找或输入有效货号（SKU）");
      return;
    }
    if (!slots.product && !slots.model && !slots.pose_1 && !slots.pose_2 && !slots.pose_3) {
      setApplyError("请至少分配一张商品图、换装模特图或姿势参考图");
      return;
    }
    setApplyBusy(true);
    setApplyError("");
    setApplyNotice("正在统一保存为正式素材（商品资料 + 服装换装 + 三种姿势）…");
    try {
      const enabledReplace = (Object.keys(replaceSlots) as SlotKey[]).filter(
        (k) => replaceSlots[k],
      );
      const res = await fetch("/api/table-lookup/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku,
          productName: searchResult?.matchedRow?.productName || sku,
          projectId: searchResult?.existingProject?.projectId,
          productImage: slots.product?.url,
          modelImage: slots.model?.url,
          poseImages: [slots.pose_1?.url, slots.pose_2?.url, slots.pose_3?.url],
          colorReferenceImage: colorRefImage?.url,
          replaceSlots: enabledReplace,
          tableSource: activeSession
            ? {
                tableId: activeSession.id,
                fileName: activeSession.fileName,
                sheetName: activeSession.activeSheet,
                rowNumber: searchResult?.matchedRow?.rowNumber,
              }
            : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存正式素材失败");
      setSavedProjectId(data.projectId as string);
      const skipped = (data.skippedConfirmedSlots || []) as string[];
      if (targetStep === "all") {
        setApplyNotice(
          skipped.length > 0
            ? `已统一保存到整个产品参考图（保留原有已确认槽位：${skipped.join("、")}），可直接点击下方按钮进入任意步骤。`
            : `已一键统一保存到项目「${sku}」：商品资料、服装换装、三种姿势参考图均已同步就绪！`,
        );
        return;
      }
      const nextUrl =
        targetStep === "details"
          ? `/projects/${data.projectId}/details?from=table-lookup`
          : targetStep === "tryon"
            ? `/projects/${data.projectId}/tryon?from=table-lookup`
            : `/projects/${data.projectId}/pose?from=table-lookup`;
      onClose();
      router.push(nextUrl);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "保存正式素材失败");
      setApplyNotice("");
    } finally {
      setApplyBusy(false);
    }
  };

  if (!open) return null;

  const assignedPoseCount = POSE_SLOT_KEYS.filter((k) => Boolean(slots[k])).length;
  const existing: ExistingProjectDiff | undefined = searchResult?.existingProject;

  const toggleMultiCol = (key: "productImgCols" | "modelImgCols" | "refImgCols", idx: number) => {
    setDraftMapping((prev) => {
      const current = prev[key] || [];
      const exists = current.includes(idx);
      return {
        ...prev,
        [key]: exists ? current.filter((c) => c !== idx) : [...current, idx].sort((a, b) => a - b),
      };
    });
  };

  return (
    <div className="table-lookup-backdrop" role="dialog" aria-modal="true" aria-label="从表格查找货号取图">
      <div className="table-lookup-modal">
        <header className="table-lookup-header">
          <div>
            <span className="section-kicker">表格取图做图 · 精准行绑定</span>
            <h3>从 WPS / Excel 表格查找货号并分配素材</h3>
          </div>
          <button type="button" className="secondary table-lookup-close" onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="table-lookup-body">
          {/* 1. 选择/上传表格 + 在线表格链接 + 货号搜索 */}
          <section className="table-lookup-toolbar">
            <div className="table-lookup-file-row">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xlsm,.xls,.csv"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadFile(f);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="secondary"
                disabled={uploadBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploadBusy ? "正在解析表格…" : "上传本地表格"}
              </button>

              <button
                type="button"
                className="secondary table-wps-jump-btn"
                disabled={wpsBusy}
                onClick={() => void handleOpenWpsApp("open_wps")}
              >
                跳转 WPS 表格
              </button>

              <button
                type="button"
                className="secondary table-wps-jump-btn"
                disabled={wpsBusy}
                onClick={() => void handleOpenWpsApp("open_kdocs")}
              >
                跳转金山文档
              </button>

              <button
                type="button"
                className="secondary"
                onClick={() => setShowWpsPanel((v) => !v)}
              >
                {showWpsPanel ? "收起最近下载" : "最近下载一键导入"}
              </button>

              {sessions.length > 0 && (
                <select
                  aria-label="选择已上传表格"
                  className="table-lookup-select"
                  value={activeTableId}
                  onChange={(e) => {
                    setActiveTableId(e.target.value);
                    setSearchResult(null);
                  }}
                >
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fileName}（{s.activeSheet} · 表头第 {s.headerRow} 行）
                    </option>
                  ))}
                </select>
              )}

              {activeSession && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setShowMapping((v) => !v)}
                >
                  {showMapping ? "收起列映射" : "工作表与列映射"}
                </button>
              )}

              <button
                type="button"
                className="secondary"
                onClick={() => setShowOnlineInput((v) => !v)}
              >
                {showOnlineInput ? "收起在线表格" : "在线表格链接"}
              </button>
            </div>

            {showWpsPanel && (
              <div className="table-wps-panel">
                <div className="table-wps-panel-head">
                  <strong>WPS / 金山文档联动接收区（自动扫描「下载」与「桌面」中的 .xlsx 表格）</strong>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void refreshWpsRecentFiles()}
                  >
                    刷新列表
                  </button>
                </div>
                {wpsNotice && <div className="table-wps-notice">{wpsNotice}</div>}
                {downloadingFiles.length > 0 && (
                  <div className="table-lookup-alert warn">
                    正在下载中（尚未完成）：
                    {downloadingFiles.map((f) => `${f.folderLabel}/${f.fileName}`).join("、")}
                    —— 下载完成变成 .xlsx 后会自动出现在下方，点击即可一键导入。
                  </div>
                )}
                {recentFiles.length === 0 ? (
                  <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                    暂未在「下载」或「桌面」发现已完成的 .xlsx 表格。点击上方「跳转 WPS 表格」或「跳转金山文档」导出 .xlsx 后，回到这里会自动出现。
                  </p>
                ) : (
                  <div className="table-wps-file-list">
                    {recentFiles.map((f) => (
                      <div key={f.filePath} className="table-wps-file-item">
                        <div className="table-wps-file-meta">
                          <span className="table-source-badge">{f.folderLabel}</span>
                          <strong title={f.fileName}>{f.fileName}</strong>
                          <small>{Math.max(1, Math.round(f.size / 1024))} KB</small>
                        </div>
                        <button
                          type="button"
                          className="primary"
                          disabled={uploadBusy}
                          onClick={() => void handleImportRecentLocalFile(f)}
                        >
                          一键导入
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {showOnlineInput && (
              <div className="table-lookup-online-box">
                <input
                  type="url"
                  value={onlineUrl}
                  onChange={(e) => setOnlineUrl(e.target.value)}
                  placeholder="粘贴飞书 / 腾讯文档 / WPS 云表 / Google Sheets 链接"
                />
                <button
                  type="button"
                  className="primary"
                  disabled={uploadBusy || !onlineUrl.trim()}
                  onClick={() => void handleImportOnlineSheet()}
                >
                  尝试读取
                </button>
                {onlineError && (
                  <div className="table-lookup-alert warn">
                    <strong>{onlineError.error}</strong>
                    {onlineError.fallbackHint && <span>{onlineError.fallbackHint}</span>}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      改用本地 .xlsx 上传
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 折叠式工作表与列映射 */}
            {showMapping && activeSession && (
              <div className="table-lookup-mapping-panel">
                <div className="table-lookup-mapping-grid">
                  <label>
                    <span>工作表</span>
                    <select
                      value={draftSheet}
                      onChange={(e) => setDraftSheet(e.target.value)}
                    >
                      {activeSession.sheets.map((sh) => (
                        <option key={sh} value={sh}>
                          {sh}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>表头行号（1起）</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={draftHeaderRow}
                      onChange={(e) => setDraftHeaderRow(Math.max(1, Number(e.target.value) || 1))}
                    />
                  </label>
                  <label>
                    <span>完整 SKU 列</span>
                    <select
                      value={draftMapping.skuCol ?? ""}
                      onChange={(e) =>
                        setDraftMapping((p) => ({
                          ...p,
                          skuCol: e.target.value === "" ? undefined : Number(e.target.value),
                        }))
                      }
                    >
                      <option value="">自动识别</option>
                      {activeSession.headers.map((h, i) => (
                        <option key={i} value={i}>
                          第 {i + 1} 列 · {h || "(空)"}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>款号列</span>
                    <select
                      value={draftMapping.styleCol ?? ""}
                      onChange={(e) =>
                        setDraftMapping((p) => ({
                          ...p,
                          styleCol: e.target.value === "" ? undefined : Number(e.target.value),
                        }))
                      }
                    >
                      <option value="">未指定</option>
                      {activeSession.headers.map((h, i) => (
                        <option key={i} value={i}>
                          第 {i + 1} 列 · {h || "(空)"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="table-lookup-col-chips">
                  <div>
                    <small>商品图列：</small>
                    {activeSession.headers.map((h, i) => (
                      <button
                        key={`prod-${i}`}
                        type="button"
                        className={`table-col-chip ${draftMapping.productImgCols.includes(i) ? "active" : ""}`}
                        onClick={() => toggleMultiCol("productImgCols", i)}
                      >
                        {h || `列${i + 1}`}
                      </button>
                    ))}
                  </div>
                  <div>
                    <small>模特图列：</small>
                    {activeSession.headers.map((h, i) => (
                      <button
                        key={`model-${i}`}
                        type="button"
                        className={`table-col-chip ${draftMapping.modelImgCols.includes(i) ? "active" : ""}`}
                        onClick={() => toggleMultiCol("modelImgCols", i)}
                      >
                        {h || `列${i + 1}`}
                      </button>
                    ))}
                  </div>
                  <div>
                    <small>参考图列（支持 1–6+ 列）：</small>
                    {activeSession.headers.map((h, i) => (
                      <button
                        key={`ref-${i}`}
                        type="button"
                        className={`table-col-chip ${draftMapping.refImgCols.includes(i) ? "active" : ""}`}
                        onClick={() => toggleMultiCol("refImgCols", i)}
                      >
                        {h || `列${i + 1}`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="table-lookup-mapping-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={mappingBusy}
                    onClick={() => void handleSaveMapping()}
                  >
                    {mappingBusy ? "正在保存映射…" : "应用工作表与列映射"}
                  </button>
                </div>
              </div>
            )}

            {/* 货号查找条 */}
            <div className="table-lookup-search-row">
              <input
                type="text"
                value={querySku}
                onChange={(e) => setQuerySku(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearchSku();
                }}
                placeholder="输入完整 SKU 或款号（如 TS17019、GYF24181）"
              />
              <button
                type="button"
                className="primary"
                disabled={searchBusy || !activeTableId}
                onClick={() => void handleSearchSku()}
              >
                {searchBusy ? "正在精准查行…" : "查找货号图片"}
              </button>
            </div>

            {searchError && <div className="table-lookup-alert error">{searchError}</div>}
            {searchResult &&
              !searchResult.matchedRow &&
              searchResult.ambiguousMatches.length === 0 &&
              searchResult.warnings.length > 0 && (
                <div className="table-lookup-alert warn">
                  {searchResult.warnings.map((w, idx) => (
                    <span key={idx}>{w}</span>
                  ))}
                </div>
              )}
          </section>

          {/* 2. 多变体命中提示（绝不猜行） */}
          {searchResult && searchResult.ambiguousMatches.length > 0 && (
            <section className="table-lookup-ambiguous">
              <h4>命中多行（请精确选择具体色款 / 尺码行，系统不会自动猜测或借用相邻行）</h4>
              <div className="table-lookup-ambiguous-list">
                {searchResult.ambiguousMatches.map((m) => (
                  <button
                    key={m.rowNumber}
                    type="button"
                    className="table-lookup-ambiguous-row"
                    onClick={() => void handleSearchSku(querySku, m.rowNumber)}
                  >
                    <strong>第 {m.rowNumber} 行</strong>
                    <span>{m.summary}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* 3. 命中行信息 + 已有项目差异保护 */}
          {searchResult?.matchedRow && (
            <section className="table-lookup-matched-bar">
              <div className="table-lookup-matched-meta">
                <span className="pill ok">
                  {searchResult.sheetName} · 第 {searchResult.matchedRow.rowNumber} 行
                </span>
                <strong>{searchResult.matchedRow.sku}</strong>
                {searchResult.matchedRow.styleCode &&
                  searchResult.matchedRow.styleCode !== searchResult.matchedRow.sku && (
                    <span>款号：{searchResult.matchedRow.styleCode}</span>
                  )}
                {searchResult.matchedRow.color && <span>颜色：{searchResult.matchedRow.color}</span>}
                {searchResult.matchedRow.productName && (
                  <span>品名：{searchResult.matchedRow.productName}</span>
                )}
              </div>
              {searchResult.warnings.length > 0 && (
                <div className="table-lookup-warnings">
                  {searchResult.warnings.map((w, i) => (
                    <div key={i} className="table-lookup-alert warn">
                      {w}
                    </div>
                  ))}
                </div>
              )}

              {existing && (
                <div className="table-lookup-existing-diff">
                  <div className="table-lookup-diff-title">
                    <strong>检测到已有项目「{existing.sku}」</strong>
                    <span>
                      默认仅补充空槽位，已确认的商品图、姿势与历史成片将被保留；如需覆盖请勾选对应槽位：
                    </span>
                  </div>
                  <div className="table-lookup-diff-checks">
                    {existing.confirmedGarmentLocked && (
                      <label>
                        <input
                          type="checkbox"
                          checked={replaceSlots.product}
                          onChange={(e) =>
                            setReplaceSlots((p) => ({ ...p, product: e.target.checked }))
                          }
                        />
                        <span>覆盖已确认商品图</span>
                      </label>
                    )}
                    {existing.confirmedTryonImage && (
                      <label>
                        <input
                          type="checkbox"
                          checked={replaceSlots.model}
                          onChange={(e) =>
                            setReplaceSlots((p) => ({ ...p, model: e.target.checked }))
                          }
                        />
                        <span>覆盖已确认换装图</span>
                      </label>
                    )}
                    {[0, 1, 2].map((idx) => {
                      const key = `pose_${idx + 1}` as SlotKey;
                      if (!existing.confirmedPoseImages[idx]) return null;
                      return (
                        <label key={key}>
                          <input
                            type="checkbox"
                            checked={replaceSlots[key]}
                            onChange={(e) =>
                              setReplaceSlots((p) => ({ ...p, [key]: e.target.checked }))
                            }
                          />
                          <span>覆盖已确认姿势 0{idx + 1}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 4. 正式生产槽位（商品图 + 模特图 + 姿势 01/02/03） */}
          <section className="table-lookup-slots-section">
            <div className="table-lookup-section-head">
              <h4>生产槽位分配（支持拖拽换位、左右调整顺序）</h4>
              <small>商品图负责服装版型颜色面料；模特/姿势参考图仅负责人物动作与场景</small>
            </div>
            <div className="table-lookup-slots-grid">
              {(["product", "model", "pose_1", "pose_2", "pose_3"] as SlotKey[]).map((slotKey) => {
                const img = slots[slotKey];
                const poseIdx = POSE_SLOT_KEYS.indexOf(slotKey);
                return (
                  <div
                    key={slotKey}
                    className={`table-slot-card ${img ? "filled" : "empty"} ${img?.lowResolution ? "low-res" : ""}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleDropOnSlot(slotKey)}
                  >
                    <div className="table-slot-head">
                      <strong>{SLOT_LABELS[slotKey]}</strong>
                      {img && (
                        <button
                          type="button"
                          className="table-slot-remove"
                          title="移回候选池"
                          onClick={() => removeSlotImage(slotKey)}
                        >
                          ×
                        </button>
                      )}
                    </div>

                    {img ? (
                      <div
                        className="table-slot-content"
                        draggable
                        onDragStart={() => {
                          setDraggedImageId(img.id);
                          setDragSourceSlot(slotKey);
                        }}
                      >
                        <div
                          className="table-slot-thumb"
                          onClick={() => setPreviewImage(img)}
                          title="点击查看大图"
                        >
                          <img src={img.thumbnailUrl} alt={img.sourceLabel} />
                        </div>
                        <div className="table-slot-meta">
                          <span className="table-source-badge">{img.sourceLabel}</span>
                          <span className={`table-clarity-badge ${img.lowResolution ? "warn" : "ok"}`}>
                            {img.width && img.height ? `${img.width}×${img.height}` : "尺寸未知"}
                            {img.lowResolution ? " · 原始素材分辨率不足" : ""}
                          </span>
                          {img.crossesRows && (
                            <span className="table-clarity-badge warn">跨行浮动图 · 请人工确认</span>
                          )}
                        </div>
                        {poseIdx >= 0 && (
                          <div className="table-slot-reorder">
                            <button
                              type="button"
                              disabled={poseIdx === 0}
                              onClick={() =>
                                swapPoseSlots(POSE_SLOT_KEYS[poseIdx], POSE_SLOT_KEYS[poseIdx - 1])
                              }
                            >
                              ← 左移
                            </button>
                            <button
                              type="button"
                              disabled={poseIdx === 2}
                              onClick={() =>
                                swapPoseSlots(POSE_SLOT_KEYS[poseIdx], POSE_SLOT_KEYS[poseIdx + 1])
                              }
                            >
                              右移 →
                            </button>
                          </div>
                        )}
                        {slotKey === "product" && img.lowResolution && onLookupHdProduct && (
                          <button
                            type="button"
                            className="secondary table-hd-fallback-btn"
                            onClick={() => {
                              const sku = searchResult?.matchedRow?.sku || querySku.trim();
                              onClose();
                              if (sku) onLookupHdProduct(sku);
                            }}
                          >
                            用货号系统查高清主图
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="table-slot-placeholder">
                        <span>暂未分配</span>
                        <small>从下方候选图点击或拖入</small>
                        <label className="table-slot-upload-btn">
                          <input
                            type="file"
                            accept="image/*"
                            hidden
                            disabled={slotUploadBusy === slotKey}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadSlotFile(slotKey, f);
                              e.target.value = "";
                            }}
                          />
                          {slotUploadBusy === slotKey ? "上传中…" : "+ 上传本地图"}
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* 5. 候选图池（超过 4 张参考图时全部展示） */}
          {candidates.length > 0 && (
            <section className="table-lookup-pool-section">
              <div className="table-lookup-section-head">
                <h4>候选图池（共 {candidates.length} 张可挑图与替换）</h4>
                <small>点击对应按钮即可指派到商品图、模特图或姿势 01–03</small>
              </div>
              <div className="table-lookup-pool-grid">
                {candidates.map((img) => (
                  <div
                    key={img.id}
                    className={`table-pool-card ${img.lowResolution ? "low-res" : ""}`}
                    draggable
                    onDragStart={() => {
                      setDraggedImageId(img.id);
                      setDragSourceSlot("pool");
                    }}
                  >
                    <div className="table-pool-thumb" onClick={() => setPreviewImage(img)}>
                      <img src={img.thumbnailUrl} alt={img.sourceLabel} />
                    </div>
                    <div className="table-pool-info">
                      <span className="table-source-badge">{img.sourceLabel}</span>
                      <span className={`table-clarity-badge ${img.lowResolution ? "warn" : "ok"}`}>
                        {img.width && img.height ? `${img.width}×${img.height}` : "尺寸未知"}
                        {img.lowResolution ? " · 分辨率不足" : ""}
                      </span>
                      {img.crossesRows && (
                        <span className="table-clarity-badge warn">跨行浮动图</span>
                      )}
                    </div>
                    <div className="table-pool-actions">
                      <button type="button" onClick={() => assignImageToSlot(img, "product")}>
                        商品图
                      </button>
                      <button type="button" onClick={() => assignImageToSlot(img, "model")}>
                        模特
                      </button>
                      <button type="button" onClick={() => assignImageToSlot(img, "pose_1")}>
                        姿1
                      </button>
                      <button type="button" onClick={() => assignImageToSlot(img, "pose_2")}>
                        姿2
                      </button>
                      <button type="button" onClick={() => assignImageToSlot(img, "pose_3")}>
                        姿3
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 失效链接 / 错误隔离提示 */}
          {failedItems.length > 0 && (
            <section className="table-lookup-failed-section">
              <h4>部分链接/图片未成功读取（已自动保留其他可用素材）</h4>
              <ul>
                {failedItems.map((item, idx) => (
                  <li key={idx}>
                    <strong>{item.label}</strong>：{item.error}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 6. 接通参考链接、姿势库和 SHEIN 补图 */}
          <section className="table-lookup-supplement">
            <div className="table-lookup-tabs">
              <button
                type="button"
                className={supplementTab === "links" ? "active" : ""}
                onClick={() => setSupplementTab("links")}
              >
                粘贴参考链接 / SHEIN 商品页
              </button>
              <button
                type="button"
                className={supplementTab === "pose_library" ? "active" : ""}
                onClick={() => setSupplementTab("pose_library")}
              >
                从姿势库补空槽
              </button>
              <button
                type="button"
                className={supplementTab === "shein" ? "active" : ""}
                onClick={() => setSupplementTab("shein")}
              >
                SHEIN 找图补参考
              </button>
            </div>

            {supplementTab === "links" && (
              <div className="table-lookup-tab-body">
                <textarea
                  rows={3}
                  value={pasteLinksText}
                  onChange={(e) => setPasteLinksText(e.target.value)}
                  placeholder="粘贴一条或多条原图直链，或 SHEIN 商品页链接（每行一条）。失效链接会单独提示，不会丢掉其他成功下载的图片。"
                />
                <div className="table-lookup-tab-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={linksBusy || !pasteLinksText.trim()}
                    onClick={() => void handleFetchReferenceLinks()}
                  >
                    {linksBusy ? "正在拉取参考图…" : "拉取并补入空槽"}
                  </button>
                  {linksNotice && <span className="table-lookup-inline-note">{linksNotice}</span>}
                </div>
              </div>
            )}

            {supplementTab === "pose_library" && (
              <div className="table-lookup-tab-body">
                {poseGroupsBusy ? (
                  <p className="muted">正在加载姿势库…</p>
                ) : poseGroups.length === 0 ? (
                  <p className="muted">姿势库暂无模板组，可先在姿势库保存常用三姿组合。</p>
                ) : (
                  <div className="table-pose-lib-grid">
                    {poseGroups.slice(0, 8).map((g) => (
                      <div key={g.id} className="table-pose-lib-card">
                        <div className="table-pose-lib-thumbs">
                          {g.images.map((u, idx) => (
                            <img key={idx} src={u} alt={g.poseNames[idx] || `姿势${idx + 1}`} />
                          ))}
                        </div>
                        <div className="table-pose-lib-meta">
                          <strong>{g.name}</strong>
                          <div className="table-pose-lib-btns">
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => applyPoseLibraryGroup(g, "fill_empty")}
                            >
                              仅补空姿势槽
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => applyPoseLibraryGroup(g, "replace_all")}
                            >
                              替换三姿
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {supplementTab === "shein" && (
              <div className="table-lookup-tab-body">
                <div className="table-shein-search-row">
                  <input
                    type="text"
                    value={sheinQuery}
                    onChange={(e) => setSheinQuery(e.target.value)}
                    placeholder="输入商品英文或中文关键词（如 knit vest wide leg pants set）"
                  />
                  <select value={sheinCategory} onChange={(e) => setSheinCategory(e.target.value)}>
                    {["套装", "上衣", "裤装", "连衣裙", "半身裙", "外套"].map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="secondary"
                    disabled={sheinBusy}
                    onClick={() => void handleRunSheinFinder()}
                  >
                    {sheinBusy ? "SHEIN 查找中…" : "查找 SHEIN 候选"}
                  </button>
                </div>
                {sheinError && <div className="table-lookup-alert warn">{sheinError}</div>}
                {sheinGroups.length > 0 && (
                  <div className="table-pose-lib-grid">
                    {sheinGroups.map((g, idx) => (
                      <div key={g.productId || idx} className="table-pose-lib-card">
                        <div className="table-pose-lib-thumbs">
                          {(g.selectedImages || g.images || []).slice(0, 3).map((u, i) => (
                            <img key={i} src={u} alt={`SHEIN 候选 ${i + 1}`} />
                          ))}
                        </div>
                        <div className="table-pose-lib-meta">
                          <strong>{g.title || `SHEIN 候选组 ${idx + 1}`}</strong>
                          <button
                            type="button"
                            className="secondary"
                            disabled={linksBusy}
                            onClick={() => void handleImportSheinGroup(g)}
                          >
                            保存参考并补空槽
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* 底部确认与进入流程栏 */}
        <footer className="table-lookup-footer">
          <div className="table-lookup-summary">
            <span>商品图：{slots.product ? "已选" : "未选"}</span>
            <span>模特图：{slots.model ? "已选" : "未选"}</span>
            <span>姿势参考：{assignedPoseCount}/3 张</span>
            {!slots.product && <em className="warn-text">缺少商品图</em>}
            {assignedPoseCount < 3 && (
              <em className="muted">还差 {3 - assignedPoseCount} 张姿势图（可用上方补图）</em>
            )}
            {applyError && <em className="err-text">{applyError}</em>}
            {applyNotice && <em className="ok-text">{applyNotice}</em>}
          </div>
          <div className="table-lookup-footer-actions">
            <button
              type="button"
              className="primary"
              disabled={applyBusy}
              onClick={() => void handleApplyAndGo("all")}
            >
              {applyBusy ? "正在统一保存…" : "一键统一保存到全部流程"}
            </button>
            {savedProjectId ? (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    onClose();
                    router.push(`/projects/${savedProjectId}/details?from=table-lookup`);
                  }}
                >
                  进入商品资料
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    onClose();
                    router.push(`/projects/${savedProjectId}/tryon?from=table-lookup`);
                  }}
                >
                  进入服装换装
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    onClose();
                    router.push(`/projects/${savedProjectId}/pose?from=table-lookup`);
                  }}
                >
                  进入三种姿势
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="secondary"
                  disabled={applyBusy}
                  onClick={() => void handleApplyAndGo("tryon")}
                >
                  保存并去服装换装
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={applyBusy}
                  onClick={() => void handleApplyAndGo("pose")}
                >
                  保存并去三种姿势
                </button>
              </>
            )}
          </div>
        </footer>

        {/* 原图放大预览 */}
        {previewImage && (
          <div className="table-preview-lightbox" onClick={() => setPreviewImage(null)}>
            <div className="table-preview-inner" onClick={(e) => e.stopPropagation()}>
              <img src={previewImage.url} alt={previewImage.sourceLabel} />
              <div className="table-preview-caption">
                <span>
                  {previewImage.sourceLabel} ·{" "}
                  {previewImage.width && previewImage.height
                    ? `${previewImage.width}×${previewImage.height}`
                    : "原始图"}{" "}
                  · {previewImage.clarityNote}
                </span>
                <button type="button" className="secondary" onClick={() => setPreviewImage(null)}>
                  关闭预览
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
