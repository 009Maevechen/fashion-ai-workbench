"use client";

import { canManuallyConfirmJob } from "@/lib/tryon-confirmation";
import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Job, PoseBaseMode, PoseReferenceAnalysis, PoseTemplateGroup } from "@/lib/db";
import type { PanelProps } from "./types";
import AssetUploadCard, { type LocalAsset } from "./AssetUploadCard";
import ResultCard from "./ResultCard";
import { useInpaint } from "./useInpaint";
import ConsistencyCheck from "./ConsistencyCheck";
import ImagePreviewDialog, {
  type ImagePreviewDialogProps,
} from "./ImagePreviewDialog";
import ClearAssetsButton from "./ClearAssetsButton";
import ClearResultsButton from "./ClearResultsButton";
import { POSE_PRESETS } from "@/lib/ai/pose-presets";
import { hasClearableSourceAssets } from "@/lib/asset-cleanup";
import { hasWorkflowResults } from "@/lib/result-cleanup";
import { poseLibrarySourceAvailability } from "@/lib/pose-library-utils";
import { useProjectDraftAutosave } from "./useProjectDraftAutosave";
import { buildProductProtectionPrompt } from "@/lib/product-structure";
import { thumbnailUrl } from "@/lib/image-url";
import GenerationControls from "./GenerationControls";
import PoseSkeletonControlPanel from "./PoseSkeletonControlPanel";
import LazyThumbnail from "./LazyThumbnail";
import ColorCropper, { type CropRegion } from "./ColorCropper";
import { modelAccessLabel, workflowModelBlockReason } from "@/lib/ai/provider-model-status";
import { normalizePoseFaceSlots, updatePoseFaceSlot } from "@/lib/pose-face-slots";
import { editablePoseDetailRequirements } from "@/lib/tryon-detail-requirements";
import { POSE_ANALYSIS_VERSION } from "@/lib/pose-analysis-version";
import { NEUTRAL_POSE_INSTRUCTION } from "@/lib/pose-reference-refresh";
import { detectPoseSettingConflicts } from "@/lib/ai/pose-reference-result";

const DETAILS =
  "保持服装领口、袖口、肩部、下摆、纽扣、印花、面料纹理和服装长度，不得改变商品设计。";
const UPPER_BODY_DETAILS =
  "本次为上半身景别：重点保持领口、肩线、袖型、袖口、前襟、纽扣、胸前图案、上身面料纹理与车线；下摆和下半身不作为重点展示。";
const POSE_ANGLE_KEYS = [
  "productFrontImage",
  "productBackImage",
  "productSideImage",
  "productDetailImage",
  "printCloseupImage",
  "buttonCloseupImage",
  "pocketCloseupImage",
  "necklineCloseupImage",
  "sleeveCloseupImage",
  "hemCloseupImage",
  "stitchingCloseupImage",
  "fabricTextureImage",
] as const;
const POSE_ANGLE_LABELS: Record<(typeof POSE_ANGLE_KEYS)[number], string> = {
  productFrontImage: "正面图",
  productBackImage: "背面图",
  productSideImage: "侧面图",
  productDetailImage: "综合细节",
  printCloseupImage: "印花/刺绣",
  buttonCloseupImage: "纽扣",
  pocketCloseupImage: "口袋",
  necklineCloseupImage: "领口",
  sleeveCloseupImage: "袖口",
  hemCloseupImage: "下摆/裤脚",
  stitchingCloseupImage: "车线/拼接",
  fabricTextureImage: "面料纹理",
};
const PRODUCT_POSE_SOURCES = [
  { key: "garmentImage", label: "产品主图" },
  { key: "productFrontImage", label: "产品正面图" },
  { key: "productSideImage", label: "产品侧面图" },
  { key: "productBackImage", label: "产品背面图" },
] as const;
type ProductPoseSource = (typeof PRODUCT_POSE_SOURCES)[number] & { image: string };
const SHOT_LABEL: Record<string, string> = {
  full_body: "全身",
  half_body: "半身",
  upper_body: "上半身",
  lower_body: "下半身",
};

export function relatedPoseHistoryJobs(selected: Job | undefined, jobs: Job[]) {
  if (!selected) return [];
  if (selected.batchId)
    return jobs.filter((job) => job.batchId === selected.batchId);
  const selectedTime = new Date(selected.startedAt).getTime();
  const compatible = jobs.filter(
    (job) =>
      !job.batchId &&
      (!selected.sourceModelImage ||
        job.sourceModelImage === selected.sourceModelImage) &&
      Math.abs(new Date(job.startedAt).getTime() - selectedTime) <=
        10 * 60 * 1000,
  );
  return [1, 2, 3]
    .map(
      (slot) =>
        compatible
          .filter((job) => job.slot === slot)
          .sort(
            (a, b) =>
              Math.abs(new Date(a.startedAt).getTime() - selectedTime) -
              Math.abs(new Date(b.startedAt).getTime() - selectedTime),
          )[0],
    )
    .filter((job): job is Job => Boolean(job));
}

export default function PosePanel({
  p,
  jobs,
  historyJobs,
  health,
  modelRouting,
  busy,
  run,
  refreshProject,
  persistAsset,
  deleteAsset,
  clearSourceAssets,
  clearWorkflowResults,
  cancelGeneration,
  clearWorkflowErrors,
  saveProject,
  post,
  confirmFlow,
}: PanelProps & { historyJobs: Job[] }) {
  const saved = p.settings.pose,
    savedMatchesProduct = saved?.productType === p.productType;
  const productProtection = buildProductProtectionPrompt(
    p.productType,
    p.profile,
    p.garmentProfile,
  );
  const inheritedReferenceGroup = p.sheinPoseReference?.templateType === "production_4"
    ? p.sheinPoseReference
    : undefined;
  const preset =
    savedMatchesProduct && saved?.poseInstructions?.length === 3
      ? saved.poseInstructions
      : POSE_PRESETS[p.productType];
  const [mode, setMode] = useState<"fast" | "standard" | "quality">(
      saved?.mode || "standard",
    ),
    [shot, setShot] = useState(saved?.shotType || "全身"),
    [focus, setFocus] = useState<"" | "upper" | "lower">(saved?.focus || ""),
    [face] = useState(saved?.face || false),
    [faceSlots, setFaceSlots] = useState(() =>
      normalizePoseFaceSlots(saved?.faces, saved?.face ?? false),
    ),
    [background, setBackground] = useState(saved?.background ?? true),
    [sceneSource, setSceneSource] = useState<"reference" | "base">(saved?.sceneSource ?? "reference"),
    [poseBaseMode, setPoseBaseMode] = useState<PoseBaseMode>(
      saved?.poseBaseMode ?? ((saved?.sceneSource ?? "reference") === "reference" ? "reference_tryon" : "keep_model_identity"),
    ),
    [details, setDetails] = useState(() =>
      editablePoseDetailRequirements(
        saved?.detailRequirements || "",
        productProtection,
        p.settings.tryon?.detailRequirements || DETAILS,
      ),
    ),
    [instructions, setInstructions] = useState(preset),
    [referenceAnalyses, setReferenceAnalyses] = useState<
      PoseReferenceAnalysis[]
    >(saved?.referenceAnalyses || []),
    [analyzingReferences, setAnalyzingReferences] = useState(false),
    [sourceMode, setSourceMode] = useState<"confirmed" | "standalone">(
      inheritedReferenceGroup?.confirmedAt && p.confirmedTryonImage
        ? "confirmed"
        : saved?.sourceMode || (p.confirmedTryonImage ? "confirmed" : "standalone"),
    ),
    [referenceMode, setReferenceMode] = useState<"library" | "upload">(
      inheritedReferenceGroup ? "upload" : saved?.referenceMode || "library",
    ),
    [source, setSource] = useState<LocalAsset>({
      url: p.assets.standalonePoseInputImage,
      name: "独立姿势输入图",
      status: p.assets.standalonePoseInputImage ? "saved" : "idle",
    }),
    [references, setReferences] = useState<LocalAsset[]>(() =>
      Array.from({ length: 3 }, (_, index) => ({
        url: p.assets.poseReferenceImages?.[index],
        name: `姿势参考图${index + 1}`,
        status: p.assets.poseReferenceImages?.[index] ? "saved" : "idle",
      })),
    ),
    [groups, setGroups] = useState<PoseTemplateGroup[]>([]),
    [libraryQuery, setLibraryQuery] = useState(""),
    [selectedGroup, setSelectedGroup] = useState(
      p.selectedPoseTemplateGroupId || "",
    ),
    [selected, setSelected] = useState<string[]>(
      p.confirmedPoseImages ||
        saved?.selectedResultImages ||
        jobs.flatMap((j) => j.outputImages),
    ),
    [preview, setPreview] = useState<
      Omit<ImagePreviewDialogProps, "onClose"> | null
    >(null),
    [saveLibrary, setSaveLibrary] = useState(false),
    [libraryName, setLibraryName] = useState(`${p.productType}常用三姿势`),
    [libraryMessage, setLibraryMessage] = useState("");
  const [librarySource, setLibrarySource] = useState<"references" | "results">(
    "references",
  );
  const [historyJobId, setHistoryJobId] = useState("");
  // 与换装页共用同一个框选结果（项目级 garmentCropImage），三姿势生成时作为服装第一依据。
  const [garmentCropUrl, setGarmentCropUrl] = useState(p.assets.garmentCropImage || "");
  const [garmentCropOpen, setGarmentCropOpen] = useState(false),
    [garmentCropDraft, setGarmentCropDraft] = useState<CropRegion | undefined>(
      p.assets.garmentCropRegion,
    );
  // 各角度的框选：和换装页共用 detail-assets 接口，三姿势生成时会读取已框选的正面/背面图。
  const [angleCropKey, setAngleCropKey] = useState<
    (typeof POSE_ANGLE_KEYS)[number] | null
  >(null);
  const [angleCropDraft, setAngleCropDraft] = useState<CropRegion | undefined>();
  const [productPoseCrop, setProductPoseCrop] = useState<{
    index: number;
    source: ProductPoseSource;
    region?: CropRegion;
  } | null>(null);
  const productPoseSources = PRODUCT_POSE_SOURCES.flatMap(source => {
    const image = p.assets[source.key];
    return image?.startsWith("/api/files/") ? [{ ...source, image }] : [];
  });
  const router = useRouter(),
    searchParams = useSearchParams();
  const inventoryGroupId = searchParams.get("groupId");
  useEffect(() => {
    if (!inventoryGroupId) return;
    const apply = async () => {
      try {
        await post(`/api/projects/${p.id}/pose-inventory-apply`, {
          groupId: inventoryGroupId,
        });
        setReferenceMode("upload");
        setSelectedGroup("");
        await refreshProject();
        router.replace(`/projects/${p.id}/pose`, { scroll: false });
      } catch (error) {
        console.error(
          error instanceof Error ? error.message : "应用姿势组失败",
        );
      }
    };
    void apply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inventoryGroupId, p.id]);
  useEffect(() => {
    fetch("/api/pose-library", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => setGroups(Array.isArray(data) ? data : []))
      .catch(() => setGroups([]));
  }, []);
  useEffect(() => {
    setReferences(
      Array.from({ length: 3 }, (_, index) => ({
        url: p.assets.poseReferenceImages?.[index],
        name: `姿势参考图${index + 1}`,
        status: p.assets.poseReferenceImages?.[index] ? "saved" : "idle",
      })),
    );
    setSelectedGroup(p.selectedPoseTemplateGroupId || "");
  }, [p.assets.poseReferenceImages, p.selectedPoseTemplateGroupId]);
  useEffect(() => {
    if (shot !== "上半身") return;
    setFocus("upper");
    setDetails((current) =>
      current === DETAILS ? UPPER_BODY_DETAILS : current,
    );
  }, [shot]);
  useEffect(() => {
    const currentImages = jobs
      .filter(
        (job) =>
          canManuallyConfirmJob(job),
      )
      .flatMap((job) => job.outputImages);
    setSelected((value) =>
      value.filter((image) => currentImages.includes(image)),
    );
  }, [jobs]);
  const sourceUrl =
      sourceMode === "confirmed" ? p.confirmedTryonImage : source.url,
    referenceUrls = references.map((item) => item.url || ""),
    route = modelRouting.pose,
    routed = route.primary.source === "stored";
  const legacyConfigured =
    health.poseProvider === "volcengine"
      ? health.volcengine
      : mode === "standard"
        ? health.volcengine
        : mode === "fast"
          ? health.fluxKlein
          : health.fluxPro;
  const configured = routed
    ? Boolean(route.primary.configured && (route.primary.usable ?? true))
    : legacyConfigured;
  const modelBlockReason = routed
    ? workflowModelBlockReason(route.primary, "请先配置三种姿势模型")
    : !legacyConfigured
      ? "请先配置三种姿势模型"
      : "";
  // 识别规则升级后，旧识别结果可能把大半身构图写成“全身、头到脚”，必须重新识别。
  const analysesCurrent =
      referenceAnalyses.length === 3 &&
      referenceAnalyses.every(
        (analysis, index) =>
          analysis.referenceImage === referenceUrls[index] &&
          analysis.analysisVersion === POSE_ANALYSIS_VERSION,
      );
  const historyItems = historyJobs.filter((job) =>
      canManuallyConfirmJob(job),
    ),
    historyJob = historyItems.find((job) => job.id === historyJobId),
    historyBatch = relatedPoseHistoryJobs(historyJob, historyItems),
    historyBatchBySlot = new Map(historyBatch.map((job) => [job.slot, job]));
  const images = historyItems.flatMap((j) => j.outputImages),
    modelLabel = routed
      ? route.primary.model
      : health.poseProvider === "volcengine"
        ? "Seedream 5.0"
        : "FLUX",
    reviews = p.poseReviewStates || {};
  const visibleGroups = useMemo(
    () =>
      groups
        .filter(
          (group) =>
            !group.archived &&
            `${group.name} ${group.description || ""} ${group.styleTags.join(" ")}`
              .toLowerCase()
              .includes(libraryQuery.toLowerCase()),
        )
        .sort(
          (a, b) =>
            Number(b.productTypes.includes(p.productType)) -
              Number(a.productTypes.includes(p.productType)) ||
            Number(b.favorite) - Number(a.favorite) ||
            b.usageCount - a.usageCount,
        ),
    [groups, libraryQuery, p.productType],
  );
  const resultImages = [1, 2, 3].map(
    (slot) => jobs.find((job) => job.slot === slot)?.outputImages[0] || "",
  ) as [string, string, string];
  const libraryAvailability = poseLibrarySourceAvailability(
    referenceUrls,
    resultImages,
    reviews,
  );
  // 使用当前任务优先，避免重新生成后结果已更新但历史任务列表尚未同步，导致确认按钮被误禁用。
  const selectedJobs = selected
    .map(
      (image) =>
        jobs.find((job) => job.outputImages.includes(image)) ||
        historyJobs.find((job) => job.outputImages.includes(image)),
    )
    .filter((job): job is Job => Boolean(job));
  const selectedSlots = [
    ...new Set(
      selectedJobs
        .map((job) => job.slot)
        .filter((slot): slot is number => Boolean(slot)),
    ),
  ];
  const selectedReviewed =
    selected.length >= 1 &&
    selected.length <= 3 &&
    selectedSlots.length === selected.length &&
    selectedSlots.every((slot) => reviews[String(slot)] === "approved");
  const selectedCurrent =
    selectedJobs.length === selected.length &&
    selectedJobs.every(
      (job) =>
        canManuallyConfirmJob(job),
    );
  const draftSettings = useMemo(
    () => ({
      settings: {
        ...p.settings,
        pose: {
          mode,
          productType: p.productType,
          shotType: shot,
          face,
          faces: faceSlots,
          background,
          sceneSource,
          poseBaseMode,
          detailRequirements: details,
          poseInstructions: instructions,
          referenceAnalyses,
          sourceMode,
          referenceMode,
          selectedResultImages: selected,
          focus,
        },
      },
    }),
    [
      background,
      sceneSource,
      poseBaseMode,
      details,
      face,
      faceSlots,
      focus,
      instructions,
      mode,
      p.productType,
      p.settings,
      referenceMode,
      referenceAnalyses,
      selected,
      shot,
      sourceMode,
    ],
  );
  useProjectDraftAutosave(p.id, draftSettings);

  async function persistSource(a: LocalAsset) {
    setSource({ ...a, status: "uploading" });
    try {
      const url = await persistAsset(
        a.file,
        "standalonePoseInputImage",
        "pose-source",
      );
      setSource({ ...a, url, file: undefined, status: "saved" });
    } catch (e) {
      setSource({
        ...a,
        status: "failed",
        error: e instanceof Error ? e.message : "上传失败",
      });
      throw e;
    }
  }
  async function persistReference(index: number, a: LocalAsset) {
    if (inheritedReferenceGroup?.slotLocks?.[index + 1])
      throw new Error(`姿势参考图 ${index + 1} 已锁定，请先解锁`);
    setReferences((current) =>
      current.map((item, itemIndex) =>
        itemIndex === index ? { ...a, status: "uploading" } : item,
      ),
    );
    try {
      const url = await persistAsset(
        a.file,
        "poseReferenceImages",
        `pose-reference-${index + 1}`,
        index,
      );
      setReferenceMode("upload");
      setSelectedGroup("");
      setReferences((current) =>
        current.map((item, itemIndex) =>
          itemIndex === index
            ? { ...a, url, file: undefined, status: "saved" }
            : item,
        ),
      );
      if (inheritedReferenceGroup) {
        const response = await fetch(`/api/projects/${p.id}/shein-references`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "syncSlot", slotIndex: index + 1, imagePath: url }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "继承参考组同步失败");
        await refreshProject();
      }
    } catch (e) {
      setReferences((current) =>
        current.map((item, itemIndex) =>
          itemIndex === index
            ? {
                ...a,
                status: "failed",
                error: e instanceof Error ? e.message : "上传失败",
              }
            : item,
        ),
      );
      throw e;
    }
  }
  async function saveProductPoseCrop() {
    if (!productPoseCrop?.region) throw new Error("请先框选一位真人的姿势区域");
    const { index, source: cropSource, region } = productPoseCrop;
    if (inheritedReferenceGroup?.slotLocks?.[index + 1])
      throw new Error(`姿势参考图 ${index + 1} 已锁定，请先解锁`);
    const { url } = (await post(`/api/projects/${p.id}/pose-references/crop`, {
      poseIndex: index + 1,
      sourceAssetKey: cropSource.key,
      sourceImage: cropSource.image,
      region,
    })) as { url: string };
    const previous = references[index]?.url;
    if (previous && !references.some((item, otherIndex) => otherIndex !== index && item.url === previous))
      setReferenceAnalyses(current => current.filter(analysis => analysis.referenceImage !== previous));
    setInstructions(current => current.map((instruction, otherIndex) => otherIndex === index ? NEUTRAL_POSE_INSTRUCTION : instruction));
    setReferences(current => current.map((item, otherIndex) => otherIndex === index
      ? { url, name: `姿势参考图${index + 1}`, status: "saved" } : item));
    setReferenceMode("upload");
    setSelectedGroup("");
    setProductPoseCrop(null);
    await refreshProject();
  }
  async function setReferenceLock(index: number, locked: boolean) {
    const response = await fetch(`/api/projects/${p.id}/shein-references`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setLock", slotIndex: index + 1, locked }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "参考图锁定状态更新失败");
    await refreshProject();
  }
  async function saveSettings() {
    await saveProject(draftSettings);
  }
  async function analyzeReferences() {
    if (referenceUrls.some((url) => !url))
      throw new Error("请先准备完整的3张姿势参考图");
    setAnalyzingReferences(true);
    try {
      // 识别前先保存草稿，服务端才可在每张成功后合并保存，不构造不完整的姿势设置。
      await saveProject(draftSettings);
      const response = await fetch(`/api/projects/${p.id}/pose-analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poseReferenceImages: referenceUrls }),
      });
      const data = (await response.json()) as {
        analyses?: PoseReferenceAnalysis[];
        error?: string;
      };
      // 失败时也保留服务端逐张保存的成功结果；下次只补未完成的参考图。
      if (data.analyses?.length) {
        setReferenceAnalyses(data.analyses);
        setInstructions((current) => current.map((instruction, index) =>
          data.analyses?.[index]?.instruction || instruction));
      }
      if (!response.ok || data.analyses?.length !== 3)
        throw new Error(data.error || "姿势参考图识别失败");
      const nextInstructions = data.analyses.map(
        (analysis) => analysis.instruction,
      );
      setReferenceAnalyses(data.analyses);
      setInstructions(nextInstructions);
      return { analyses: data.analyses, instructions: nextInstructions };
    } finally {
      setAnalyzingReferences(false);
    }
  }
  async function saveGarmentCrop() {
    if (!p.assets.garmentImage || !garmentCropDraft)
      throw new Error("请先框选完整的整套服装区域");
    const result = (await post(`/api/projects/${p.id}/tryon-garment-crop`, {
      region: garmentCropDraft,
    })) as { url: string; region: CropRegion };
    setGarmentCropUrl(result.url);
    setGarmentCropDraft(result.region);
    setGarmentCropOpen(false);
    await refreshProject();
  }
  async function saveAngleCrop() {
    if (!angleCropKey || !angleCropDraft)
      throw new Error("请先在产品图上框选这个角度的区域");
    await post(`/api/projects/${p.id}/detail-assets`, {
      assetKey: angleCropKey,
      boundingBox: angleCropDraft,
    });
    setAngleCropKey(null);
    setAngleCropDraft(undefined);
    await refreshProject();
  }
  async function clearAllAssets() {
    await clearSourceAssets();
    setSource({ status: "idle" });
    setReferences(Array.from({ length: 3 }, () => ({ status: "idle" })));
    setSelectedGroup("");
    setReferenceAnalyses([]);
    setPreview(null);
  }
  async function clearResults() {
    await clearWorkflowResults("pose");
    setSelected([]);
    setHistoryJobId("");
    setPreview(null);
  }
  async function applyGroup(id: string) {
    await post(`/api/pose-library/${id}/use`, { projectId: p.id });
    setReferenceMode("library");
    setSelectedGroup(id);
    await refreshProject();
  }
  async function start(
    slot?: number,
    modelPreference: "primary" | "fallback" = "primary",
  ) {
    if (!sourceUrl)
      throw new Error("请选择已确认换装图或独立上传一张模特商品图");
    if (referenceUrls.some((url) => !url))
      throw new Error(
        "请先从姿势库选择一组模板，或上传姿势01、02、03三张参考图",
      );
    const recognized = analysesCurrent
      ? { analyses: referenceAnalyses, instructions }
      : await analyzeReferences();
    await saveProject({
      settings: {
        ...p.settings,
        pose: {
          ...draftSettings.settings.pose,
          poseInstructions: recognized.instructions,
          referenceAnalyses: recognized.analyses,
        },
      },
    });
    await post("/api/pose", {
      projectId: p.id,
      sourceImage: sourceUrl,
      poseReferenceImages: referenceUrls,
      referenceMode,
      mode,
      shotType: shot,
      face,
      faces: faceSlots,
      background,
      sceneSource,
      poseBaseMode,
      detailRequirements: details,
      poseInstructions: recognized.instructions,
      focus: focus || undefined,
      modelPreference,
      ...(slot ? { slot } : {}),
    });
  }
  async function review(slot: number, state: "approved" | "redo") {
    await saveProject({
      poseReviewStates: { ...reviews, [String(slot)]: state },
    });
  }
  async function checkConsistency(jobId: string, scope?: "garment" | "pose_anatomy" | "pose_skeleton") {
    await post(`/api/projects/${p.id}/consistency-check`, scope ? { jobId, scope } : { jobId });
  }
  async function checkAllConsistency() {
    const checkable = jobs
      .filter((job) => job.outputImages[0] && job.dependencyStatus !== "stale")
      .sort((a, b) => (a.slot || 0) - (b.slot || 0));
    if (!checkable.length) throw new Error("当前没有可检测的姿势结果");
    for (const job of checkable)
      await post(`/api/projects/${p.id}/consistency-check`, { jobId: job.id });
  }
  async function saveToLibrary() {
    setLibraryMessage("");
    const usingReferences = librarySource === "references";
    if (usingReferences && !libraryAvailability.references)
      throw new Error("请先准备完整的三张姿势参考图");
    if (!usingReferences && !libraryAvailability.results)
      throw new Error("使用生成结果保存时，三张结果都必须生成并审核通过");
    const libraryImages = (usingReferences ? referenceUrls : resultImages) as [
      string,
      string,
      string,
    ];
    const response = await fetch("/api/pose-library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: libraryName,
          description: `来自 ${p.sku} ${p.productName} · ${usingReferences ? "姿势参考图" : "已审核生成结果"}`,
          productTypes: [p.productType],
          shotType:
            shot === "上半身"
              ? "upper_body"
              : shot === "下半身"
                ? "lower_body"
                : "full_body",
          faceMode: face ? "visible" : "hidden",
          styleTags: ["电商展示"],
          platformTags: [],
          displayFocus: [],
          favorite: false,
          sourceProjectId: p.id,
          images: libraryImages,
          poseNames: ["姿势01", "姿势02", "姿势03"],
          poseDescriptions: instructions as [string, string, string],
        }),
      }),
      data = await response.json();
    if (!response.ok) throw new Error(data.error || "保存姿势库失败");
    setLibraryMessage(
      data.created
        ? "已保存到姿势库"
        : `检测到相同姿势，已使用现有模板“${data.group.name}”，没有重复保存`,
    );
    setGroups(
      await fetch("/api/pose-library", { cache: "no-store" }).then((r) =>
        r.json(),
      ),
    );
    setSaveLibrary(false);
  }

  const inpaint = useInpaint({ project: p, sourceStep: "pose", submit: post });
  return (
    <>
      <div className="workbench-grid">
        <section className="card pose-input-panel">
          <div className="panel-head">
            <h2>输入素材与姿势参考</h2>
            <div className="panel-actions">
              <span className="badge">一一对应</span>
              <ClearAssetsButton
                disabled={busy || !hasClearableSourceAssets(p)}
                onConfirm={clearAllAssets}
              />
            </div>
          </div>
          <h3>商品模特图</h3>
          <div className="segment">
            <button
              className={sourceMode === "confirmed" ? "active" : ""}
              disabled={!p.confirmedTryonImage}
              onClick={() => setSourceMode("confirmed")}
            >
              使用已确认换装图
            </button>
            <button
              className={sourceMode === "standalone" ? "active" : ""}
              onClick={() => setSourceMode("standalone")}
            >
              独立上传图片
            </button>
          </div>
          {sourceMode === "confirmed" && p.confirmedTryonImage ? (
            <button
              className="image-button source-image-button"
              onClick={() =>
                setPreview({ images: [p.confirmedTryonImage!], index: 0 })
              }
            >
              <LazyThumbnail
                className="result-image"
                src={thumbnailUrl(p.confirmedTryonImage, 720)}
                alt="已确认换装图"
              />
            </button>
          ) : (
            <AssetUploadCard
              label="模特商品图"
              description="不经过换装也可以直接上传"
              value={source}
              onChange={(a) => run(() => persistSource(a))}
              onDelete={() =>
                run(async () => {
                  await deleteAsset("standalonePoseInputImage");
                  setSource({ status: "idle" });
                })
              }
              onPreview={() =>
                source.url && setPreview({ images: [source.url], index: 0 })
              }
            />
          )}
          <div className="tryon-garment-crop-control tryon-garment-crop-start" id="pose-garment-crop-start">
            <div className="tryon-garment-crop-text">
              <h3>框选本次服装</h3>
              <small>
                产品图含多件或多个颜色款时，只框选其中一件完整服装；三种姿势会以框选的这一件为准，不混入其他件。与换装页共用同一个框选结果。
              </small>
            </div>
            {p.assets.garmentImage && (
              <button
                type="button"
                className="image-button source-image-button"
                onClick={() =>
                  setPreview({
                    images: [garmentCropUrl || p.assets.garmentImage!],
                    index: 0,
                  })
                }
              >
                <LazyThumbnail
                  className="result-image"
                  src={thumbnailUrl(garmentCropUrl || p.assets.garmentImage, 720)}
                  alt={garmentCropUrl ? "已框选的服装" : "服装产品图"}
                />
              </button>
            )}
            <button
              type="button"
              className={garmentCropUrl ? "secondary tryon-garment-crop-button" : "primary tryon-garment-crop-button"}
              disabled={!p.assets.garmentImage || busy}
              title={p.assets.garmentImage ? undefined : "请先在换装页上传服装产品图"}
              onClick={() => {
                setGarmentCropOpen(true);
              }}
            >
              {garmentCropUrl ? "重新框选服装" : "开始框选服装"}
            </button>
            <div className="tryon-detail-crop-row">
              <b>框选各角度与服装部位</b>
              <small>
                在产品图里逐处框选正面、背面，以及口袋、领口、袖口、下摆/裤脚等部位；已框选的会随三种姿势一起送给模型，每张姿势按自己露出的朝向和部位去找对应的框选图复刻。已框选的会打勾，可重新框选覆盖，也可点右侧 × 取消。
              </small>
              <div className="tryon-detail-crop-chips">
                {POSE_ANGLE_KEYS.map((key) => {
                  const done = Boolean(p.assets[key]);
                  return (
                    <span key={key} className="tryon-detail-crop-chip">
                      <button
                        type="button"
                        className={done ? "secondary done" : "secondary"}
                        disabled={!p.assets.garmentImage || busy}
                        onClick={() => {
                          setAngleCropKey(key);
                          setAngleCropDraft(p.assetEvidence?.[key]?.boundingBox);
                        }}
                      >
                        {done ? "✓ " : "＋ "}
                        {POSE_ANGLE_LABELS[key]}
                      </button>
                      {done && (
                        <button
                          type="button"
                          className="secondary tryon-detail-crop-cancel"
                          aria-label={`取消${POSE_ANGLE_LABELS[key]}框选`}
                          title="取消这个角度的框选"
                          disabled={busy}
                          onClick={() => run(() => deleteAsset(key))}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
            {garmentCropUrl ? (
              <div className="notice">
                已锁定用户框选的单件服装；三种姿势以它为准，框外其他件、人物、背景和文字全部忽略。
              </div>
            ) : (
              <div className="notice">
                {p.assets.garmentImage
                  ? "若产品图同时有多件或多色，请先框选其中一件完整服装；没框选时三种姿势会以整张产品图为准。"
                  : "当前项目没有服装产品图（独立上传的模特图不需要）；需要时请先在换装页上传服装产品图。"}
              </div>
            )}
          </div>
          {angleCropKey && p.assets.garmentImage && (
            <div className="reference-crop-dialog-backdrop">
              <section
                className="reference-crop-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={`框选${POSE_ANGLE_LABELS[angleCropKey]}`}
              >
                <div className="panel-head">
                  <div>
                    <h2>框选{POSE_ANGLE_LABELS[angleCropKey]}</h2>
                    <small>
                      只框选要做的那一件服装的这个角度或部位，不要把别的角度、第二件服装或其他颜色款框进来。
                    </small>
                  </div>
                  <button
                    type="button"
                    className="settings-dialog-close compact-close"
                    onClick={() => {
                      setAngleCropKey(null);
                      setAngleCropDraft(undefined);
                    }}
                  >
                    ×
                  </button>
                </div>
                <ColorCropper
                  key={angleCropKey}
                  src={p.assets.garmentImage}
                  region={angleCropDraft}
                  onChange={setAngleCropDraft}
                  label={`产品图中的${POSE_ANGLE_LABELS[angleCropKey]}选择区域`}
                />
                <div className="reference-crop-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setAngleCropKey(null);
                      setAngleCropDraft(undefined);
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!angleCropDraft || busy}
                    onClick={() => run(saveAngleCrop)}
                  >
                    保存这个角度
                  </button>
                </div>
              </section>
            </div>
          )}
          {garmentCropOpen && p.assets.garmentImage && (
            <div className="reference-crop-dialog-backdrop">
              <section
                className="reference-crop-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="框选整套服装区域"
              >
                <div className="panel-head">
                  <div>
                    <h2>框选要用于三种姿势的一件完整服装</h2>
                    <small>
                      多件或多色产品图只选其中一件；不要把第二件服装或其他颜色款框进来。
                    </small>
                  </div>
                  <button
                    type="button"
                    className="settings-dialog-close compact-close"
                    onClick={() => setGarmentCropOpen(false)}
                  >
                    ×
                  </button>
                </div>
                <ColorCropper
                  src={p.assets.garmentImage}
                  region={garmentCropDraft}
                  onChange={setGarmentCropDraft}
                  label="服装产品图中的单件服装选择区域"
                />
                <div className="reference-crop-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setGarmentCropOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!garmentCropDraft || busy}
                    onClick={() => run(saveGarmentCrop)}
                  >
                    保存这一件服装
                  </button>
                </div>
              </section>
            </div>
          )}
          {inheritedReferenceGroup && (
            <div className="inherited-reference-banner">
              <div>
                <b>已继承换装参考组</b>
                <small>
                  SKU {p.sku} · 组 ID {inheritedReferenceGroup.groupId || "旧版参考组"} · 版本 {inheritedReferenceGroup.version || 1}
                </small>
              </div>
              {inheritedReferenceGroup.productUrl ? (
                <a href={inheritedReferenceGroup.productUrl} target="_blank" rel="noreferrer">查看 SHEIN 来源</a>
              ) : (
                <span>手动上传参考组</span>
              )}
            </div>
          )}
          <div className="pose-reference-heading">
            <div>
              <h3>{sceneSource === "reference" ? "姿势与场景参考" : "姿势参考（严格复刻）"}</h3>
              <small>
                每张参考图只用于对应槽位，参考图姿势优先于文字描述。选三种明显不同的动作，例如正面站定、侧身迈步、转身或换支撑腿。留意双脚落点、重心和手臂动作，尽量选择这些部位清晰可见的照片。
              </small>
            </div>
            <div className="panel-actions">
              <a
                href={`/inventory/poses?select=1&projectId=${p.id}`}
                className="text-button"
              >
                从姿势库存选择 →
              </a>
              <a href="/libraries/poses" className="text-button">
                管理姿势库 →
              </a>
            </div>
          </div>
          <div className="segment">
            <button
              className={referenceMode === "library" ? "active" : ""}
              onClick={() => setReferenceMode("library")}
            >
              从姿势库选择
            </button>
            <button
              className={referenceMode === "upload" ? "active" : ""}
              onClick={() => setReferenceMode("upload")}
            >
              {inheritedReferenceGroup ? "已继承 / 手动替换" : "上传或从产品图框选"}
            </button>
          </div>
          {referenceMode === "library" ? (
            <div className="pose-library-picker">
              <input
                className="library-search"
                placeholder="搜索模板名称或标签"
                value={libraryQuery}
                onChange={(event) => setLibraryQuery(event.target.value)}
              />
              <div className="pose-library-mini-list">
                {visibleGroups.length ? (
                  visibleGroups.slice(0, 6).map((group) => (
                    <button
                      key={group.id}
                      className={`pose-library-mini-card ${selectedGroup === group.id ? "active" : ""}`}
                      onClick={() => run(() => applyGroup(group.id))}
                    >
                      <span className="pose-library-thumbs">
                        {group.poses.map((pose) => (
                          <img
                            key={pose.id}
                            src={pose.thumbnailPath || pose.referenceImagePath}
                            alt={pose.name}
                          />
                        ))}
                      </span>
                      <b>{group.name}</b>
                      <small>
                        {group.productTypes.join("、")} ·{" "}
                        {SHOT_LABEL[group.shotType]} · 使用{group.usageCount}次
                      </small>
                    </button>
                  ))
                ) : (
                  <div className="empty-state compact">
                    姿势库还没有模板，可以上传参考图、从产品图框选或前往新建。
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="pose-reference-grid">
                {references.map((asset, index) => {
                  const locked = Boolean(inheritedReferenceGroup?.slotLocks?.[index + 1]);
                  return <div className={`inherited-pose-slot${locked ? " is-locked" : ""}`} key={index}>
                    <AssetUploadCard
                      label={`姿势参考图 ${String(index + 1).padStart(2, "0")}`}
                      description={`对应生成姿势${index + 1}`}
                      value={asset}
                      disabled={locked}
                      onChange={(a) => run(() => persistReference(index, a))}
                      onDelete={inheritedReferenceGroup ? undefined : () =>
                        run(async () => {
                          await deleteAsset("poseReferenceImages", index);
                          setReferences((current) => current.map((item, itemIndex) => itemIndex === index ? { status: "idle" } : item));
                        })
                      }
                      onPreview={() => asset.url && setPreview({ images: referenceUrls.filter(Boolean), index: referenceUrls.filter(Boolean).indexOf(asset.url) })}
                    />
                    {productPoseSources.length > 0 && <button
                      type="button"
                      className="reference-crop-trigger"
                      aria-label={`从产品图框选姿势 ${index + 1} 的人物`}
                      disabled={busy || locked}
                      title={locked ? "请先解锁这个姿势参考位" : undefined}
                      onClick={() => setProductPoseCrop({ index, source: productPoseSources[0] })}
                    >
                      从产品图框选人物
                    </button>}
                    {inheritedReferenceGroup && <div className="production-slot-footer">
                      <small>{inheritedReferenceGroup.slotSources?.[index + 1]?.kind === "manual" ? "手动选择的参考图" : "继承自 SHEIN 四图组"}</small>
                      <button type="button" className={locked ? "secondary" : "text-button"} disabled={busy || !asset.url} onClick={() => run(() => setReferenceLock(index, !locked))}>{locked ? "解除锁定" : "锁定此图"}</button>
                    </div>}
                  </div>;
                })}
              </div>
              {!referenceUrls.some((url) => !url) && <div className="selected-template-note">三张参考图已准备完成；每张仍可单独预览和替换，不会影响另外两张。</div>}
              {productPoseCrop && (
                <div className="reference-crop-dialog-backdrop">
                  <section
                    className="reference-crop-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`从产品图框选姿势 ${String(productPoseCrop.index + 1).padStart(2, "0")}`}
                    onKeyDown={event => { if (event.key === "Escape" && !busy) setProductPoseCrop(null); }}
                  >
                    <div className="panel-head">
                      <div>
                        <h2>框选姿势 {String(productPoseCrop.index + 1).padStart(2, "0")}</h2>
                        <small>拖出选区，只框住一位真人，保留原图中可见的手臂、双腿和脚。选区提供本槽的姿势，服装细节仍以已确认的商品资料为准。</small>
                      </div>
                      <button type="button" className="settings-dialog-close compact-close" aria-label="关闭人物框选" disabled={busy} onClick={() => setProductPoseCrop(null)}>×</button>
                    </div>
                    <label className="field">
                      来源图片
                      <select value={productPoseCrop.source.key} disabled={busy} onChange={event => {
                        const source = productPoseSources.find(item => item.key === event.target.value);
                        if (source) setProductPoseCrop({ index: productPoseCrop.index, source });
                      }}>
                        {productPoseSources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}
                      </select>
                    </label>
                    <ColorCropper
                      key={`${productPoseCrop.source.key}:${productPoseCrop.source.image}`}
                      src={productPoseCrop.source.image}
                      region={productPoseCrop.region}
                      onChange={region => setProductPoseCrop(current => current ? { ...current, region } : null)}
                      label={`${productPoseCrop.source.label}中的人物姿势选区`}
                    />
                    <div className="reference-crop-actions">
                      <button type="button" className="secondary" disabled={busy} onClick={() => setProductPoseCrop(null)}>取消</button>
                      <button type="button" className="primary" disabled={busy || !productPoseCrop.region || productPoseCrop.region.width < .01 || productPoseCrop.region.height < .01} onClick={() => run(saveProductPoseCrop)}>
                        使用此人物作为姿势参考
                      </button>
                    </div>
                  </section>
                </div>
              )}
            </>
          )}
          {referenceMode === "library" && selectedGroup && (
            <div className="selected-template-note">
              已选择：
              {p.poseTemplateSnapshot?.name ||
                groups.find((group) => group.id === selectedGroup)?.name}
              。项目已保存模板快照，原模板以后修改不会悄悄改变本项目。
            </div>
          )}
          <div className="selected-template-note">
            <button
              type="button"
              className="secondary"
              disabled={busy || analyzingReferences || referenceUrls.some((url) => !url)}
              title={referenceUrls.some((url) => !url) ? "请先准备完整的3张姿势参考图" : undefined}
              onClick={() => run(async () => { await analyzeReferences(); })}
            >
              {analyzingReferences ? "识别中…" : analysesCurrent ? "参考图已识别 · 重新识别" : "单独识别参考图（正面/背面、姿势、景别）"}
            </button>
            <small>
              {" "}识别后再点生成不会重复识别；已识别成功的图片重试时只补失败的那张。参考图里人物的衣服不会被采用，只取姿势。
            </small>
          </div>
          <section
            className="process-history pose-process-history"
            aria-labelledby="pose-process-history-title"
          >
            <div className="process-history-head">
              <div>
                <h3 id="pose-process-history-title">历史生成记录</h3>
                <small>点击小图完整预览；可在预览窗回到制作过程</small>
              </div>
              <div>
                {historyJob && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setHistoryJobId("")}
                  >
                    返回当前结果
                  </button>
                )}
                <span>{historyItems.length} 张</span>
              </div>
            </div>
            {historyItems.length ? (
              <div className="process-history-grid">
                {historyItems.map((job, index) => (
                  <button
                    type="button"
                    className={job.id === historyJobId ? "active" : ""}
                    key={job.id}
                    onClick={() =>
                      setPreview({
                        images: [job.outputImages[0]],
                        index: 0,
                        compact: true,
                        title: `姿势历史 · 姿势 ${String(job.slot || 1).padStart(2, "0")}`,
                        actionLabel: "回到此制作过程",
                        onAction: () => setHistoryJobId(job.id),
                      })
                    }
                    title={`完整查看姿势 ${String(job.slot || 1).padStart(2, "0")} · ${new Date(job.startedAt).toLocaleString("zh-CN")}`}
                    aria-label={`完整查看姿势历史生成图 ${index + 1}`}
                  >
                    <LazyThumbnail
                      src={thumbnailUrl(job.outputImages[0])}
                      alt={`姿势历史生成图 ${index + 1}`}
                    />
                    <span>姿势 {String(job.slot || 1).padStart(2, "0")}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="process-history-empty">
                生成过的三种姿势照片会保存在这里
              </div>
            )}
          </section>
          <details className="studio-disclosure"><summary><b>细节要求与保护规则</b><span>编辑说明</span></summary>
          <label className="field">
            重点细节要求（贯穿后续流程）
            <textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
            />
          </label>
          <details className="structure-prompt-preview">
            <summary>查看从产品图识别并自动锁定的商品细节</summary>
            <pre>{productProtection}</pre>
          </details>
          </details>
        </section>
        <section className="card">
          <div className="panel-head">
            <h2>三种姿势结果</h2>
            <div className="panel-actions">
              <span className="badge">
                {historyJob ? "正在查看历史批次" : "3个独立子任务"}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={
                  busy ||
                  !jobs.some(
                    (job) =>
                      job.outputImages[0] && job.dependencyStatus !== "stale",
                  )
                }
                onClick={() => run(checkAllConsistency)}
              >
                一键质检三姿势
              </button>
              <ClearResultsButton
                workflow="pose"
                disabled={busy || !hasWorkflowResults(p, jobs, "pose")}
                onConfirm={clearResults}
              />
            </div>
          </div>
          <div className="pose-result-grid">
            {[1, 2, 3].map((slot) => {
              const historicalJob = historyBatchBySlot.get(slot),
                job = historyJob
                  ? historicalJob
                  : jobs.find((item) => item.slot === slot),
                url = job?.outputImages[0],
                reviewState = reviews[String(slot)] || "pending",
                referenceUrl =
                  historicalJob?.poseReferenceImage || referenceUrls[slot - 1],
                instruction =
                  historicalJob?.poseInstruction || instructions[slot - 1];
              return (
                <div
                  className="pose-result-column"
                  key={`${slot}:${job?.id || "empty"}`}
                >
                  <div className="pose-reference-pair">
                    {referenceUrl ? (
                      <LazyThumbnail
                        src={thumbnailUrl(referenceUrl, 480)}
                        alt={`姿势${slot}参考图`}
                      />
                    ) : (
                      <span>缺少参考图</span>
                    )}
                    <small>
                      {historicalJob ? "历史批次姿势参考" : sceneSource === "reference" ? "姿势与场景参考" : "姿势强制参考"}
                    </small>
                  </div>
                  <ResultCard
                    busy={busy}
                    job={job}
                    pending={!job && p.stepStatuses?.["3"] === "generating"}
                    label={`${historicalJob ? "历史 · " : ""}姿势 ${String(slot).padStart(2, "0")}`}
                    selected={!!url && selected.includes(url)}
                    onSelect={
                      url
                        ? () =>
                            setSelected((value) =>
                              value.includes(url)
                                ? value.filter((item) => item !== url)
                                : [...value, url],
                            )
                        : undefined
                    }
                    onPreview={
                      url
                        ? () =>
                            setPreview({ images, index: images.indexOf(url) })
                        : undefined
                    }
                    onRetry={
                      job
                        ? () => run(() => post(`/api/jobs/${job.id}/retry`, {}))
                        : undefined
                    }
                    onFallbackRetry={
                      job && route.fallback.configured
                        ? () => run(() => post(`/api/jobs/${job.id}/retry`, {
                            modelPreference: "fallback",
                          }))
                        : undefined
                    }
                    onCorrect={
                      job
                        ? (request, correctionPlan) =>
                            run(() =>
                              post(`/api/jobs/${job.id}/retry`, {
                                correctionRequest: request,
                                correctionPlan,
                              }),
                            )
                        : undefined
                    }
                    onInpaint={job ? () => inpaint.openInpaint(job) : undefined}
                    correctionBusy={busy}
                  />
                  <ConsistencyCheck
                    job={job}
                    busy={busy}
                    onCheck={() => job && run(() => checkConsistency(job.id))}
                    onCheckItem={(scope) => job && run(() => checkConsistency(job.id, scope))}
                    onApplyPoseCorrection={(correction) => {
                      setInstructions((current) =>
                        current.map((item, idx) =>
                          idx === slot - 1
                            ? item.includes(correction)
                              ? item
                              : [item, correction].filter(Boolean).join("；")
                            : item,
                        ),
                      );
                    }}
                  />
                  {url && (
                    <div className="pose-review-actions">
                      <button
                        className={
                          reviewState === "approved" ? "review-approved" : ""
                        }
                        disabled={
                          !canManuallyConfirmJob(job, url)
                        }
                        title={job?.consistencyCheck?.poseAnatomy?.status === "failed"
                          ? "人工通过会保留 AI 记录的姿势差异" : undefined}
                        onClick={() => run(() => review(slot, "approved"))}
                      >
                        {job?.consistencyCheck?.poseAnatomy?.status === "failed" && canManuallyConfirmJob(job, url)
                          ? "✓ 人工审核通过" : "✓ 审核通过"}
                      </button>
                      <button
                        className={reviewState === "redo" ? "review-redo" : ""}
                        onClick={() => run(() => review(slot, "redo"))}
                      >
                        ↻ 需要重做
                      </button>
                    </div>
                  )}
                  {instruction && (
                    <details className="pose-instruction-collapse">
                      <summary>
                        <span>查看姿势、景别与构图说明</span>
                        <span className="pose-instruction-toggle" aria-hidden="true">
                          <span className="collapsed">展开</span>
                          <span className="expanded">收起</span>
                          <span className="chevron">⌄</span>
                        </span>
                      </summary>
                      <small>{instruction}</small>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
          <details className="pose-ai-note-collapse">
            <summary>
              <span>查看 AI 人物与服装检测说明</span>
              <span className="pose-instruction-toggle" aria-hidden="true">
                <span className="collapsed">展开</span>
                <span className="expanded">收起</span>
                <span className="chevron">⌄</span>
              </span>
            </summary>
            <div className="notice">
              AI检测会同时核对人物底图与原产品：允许姿势动作变化，但模特身份、脸部、发型、肤色、体型、配饰及服装设计必须保持一致；复制姿势参考图人物或生成新模特会标记失败。AI结论用于辅助，最终仍由你人工审核。
            </div>
          </details>
          {libraryMessage && (
            <div className="notice success-note">{libraryMessage}</div>
          )}
          <div className="confirm-block pose-confirm-actions">
            <button
              className="secondary"
              disabled={
                !libraryAvailability.references && !libraryAvailability.results
              }
              onClick={() => {
                setLibrarySource(
                  libraryAvailability.references ? "references" : "results",
                );
                setSaveLibrary(true);
              }}
            >
              保存为姿势库模板
            </button>
            <button
              className="primary"
              disabled={!selectedReviewed || !selectedCurrent || busy}
              onClick={() => run(() => confirmFlow("pose", selected))}
            >
              {p.confirmedPoseImages?.length
                ? `确认并替换已选姿势（${selected.length}张）`
                : `确认已选姿势图（${selected.length}张）`}
            </button>
            <small>
              已确认过姿势时，可只选择并审核新生成的一张进行替换；未改动姿势会自动保留。姿势变更后，旧复色结果会标记为过期。
            </small>
          </div>
        </section>
        <section className="card settings-panel pose-settings-panel">
          <div className="panel-head">
            <h2>姿势设置</h2>
            <span className="pose-template-badge">{p.productType}模板</span>
          </div>
          <div className="notice pose-settings-note">
            严格参考模式已开启：参考图决定姿势骨架和构图，文字只作辅助。
          </div>
          <div className="pose-settings-footer">
            <details className="studio-disclosure"><summary><b>模型详情</b><span>{configured?"已配置":"需要配置"}</span></summary><div className="model-card pose-model-card">
              <div className="model-row">
                <div>
                  <small>当前生成模型</small>
                  <strong>
                    {routed
                      ? route.primary.model
                      : health.poseProvider === "volcengine"
                        ? "Doubao Seedream 5.0"
                        : mode === "standard"
                          ? "Seedream 5.0"
                          : mode === "fast"
                            ? "FLUX.2 Klein"
                            : "FLUX.2 Pro"}
                  </strong>
                </div>
                <span className={`badge ${configured ? "success" : "failed"}`}>
                  {routed
                    ? modelAccessLabel(route.primary)
                    : configured
                      ? "可用"
                      : "未配置"}
                </span>
              </div>
              <small>提供商：{route.primary.providerName}</small>
              {routed && !route.primary.usable && route.primary.accessError && (
                <small>{route.primary.accessError}</small>
              )}
              <small>要求：支持商品图＋姿势参考图的多图编辑</small>
              <small>
                备用模型：
                {route.fallback.configured
                  ? `${route.fallback.providerName} / ${route.fallback.model}`
                  : "未配置"}
              </small>
            </div></details>
            <div className="pose-settings-actions">
              <button className="secondary" onClick={() => run(saveSettings)}>
                保存姿势设置
              </button>
              <div className="generate-footer">
                <button
                  className="primary"
                  disabled={
                    busy ||
                    !sourceUrl ||
                    referenceUrls.some((url) => !url) ||
                    !configured
                  }
                  title={modelBlockReason || undefined}
                  onClick={() => run(() => start())}
                >
                  严格按3张参考生成姿势
                </button>
                <GenerationControls
                  workflow="pose"
                  jobs={historyJobs}
                  cancelGeneration={cancelGeneration}
                  clearWorkflowErrors={clearWorkflowErrors}
                  run={run}
                />
                {!sourceUrl ? (
                  <small>请先准备商品模特图</small>
                ) : referenceUrls.some((url) => !url) ? (
                  <small>请准备完整的3张姿势参考图</small>
                ) : modelBlockReason ? (
                  <small className="danger-text">{modelBlockReason}</small>
                ) : null}
              </div>
            </div>
          </div>
          <div className="pose-settings-overview">
            <details className="pose-setting-group pose-quality-group studio-disclosure"><summary><b>生成质量</b><span>{mode==="standard"?"标准":mode==="fast"?"快速":"精细"} · 展开</span></summary>
              <div className="pose-setting-heading">
                <h3>生成质量</h3>
                <small>标准模式兼顾速度与细节</small>
              </div>
              <div className="mode-grid">
                {[
                  ["fast", "快速", modelLabel],
                  ["standard", "标准", modelLabel],
                  ["quality", "精细", modelLabel],
                ].map(([key, name, model]) => (
                  <button
                    className={`mode-card ${mode === key ? "active" : ""}`}
                    key={key}
                    onClick={() => setMode(key as typeof mode)}
                  >
                    <b>{name}</b>
                    <small>{model}</small>
                  </button>
                ))}
              </div>
            </details>
            <div className="pose-setting-group pose-frame-group">
              <div className="pose-setting-heading">
                <h3>画面设置</h3>
                <small>姿势与构图始终以三张参考图为准</small>
              </div>
              <div className="pose-frame-fields">
                <label className="field">
                  景别
                  <select value={shot} onChange={(e) => setShot(e.target.value)}>
                    <option>全身</option>
                    <option>上半身</option>
                    <option>下半身</option>
                  </select>
                </label>
                <label className="field">
                  侧重展示
                  <select
                    value={focus}
                    onChange={(e) =>
                      setFocus(e.target.value as "" | "upper" | "lower")
                    }
                  >
                    <option value="">无侧重（按商品模特图景别）</option>
                    <option value="upper">侧重上半身</option>
                    <option value="lower">侧重下半身</option>
                  </select>
                </label>
              </div>
              <div className="pose-preserve-row">
                <div className="face-slot-list">
                  {[1, 2, 3].map((slot) => (
                    <label className="check-item" key={`pose-face-${slot}`}>
                      <input
                        type="checkbox"
                        checked={faceSlots[slot - 1] ?? face}
                        onChange={(e) =>
                          setFaceSlots((current) =>
                            updatePoseFaceSlot(current, face, slot, e.target.checked),
                          )
                        }
                      />
                      姿势{slot} 露出脸部
                    </label>
                  ))}
                </div>
                <div className="face-slot-bulk">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setFaceSlots([true, true, true])}
                  >
                    全选露脸
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setFaceSlots([false, false, false])}
                  >
                    全选不露脸
                  </button>
                </div>
                <label className="field">生成底图模式
                  <select
                    value={poseBaseMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as PoseBaseMode;
                      setPoseBaseMode(nextMode);
                      if (nextMode === "reference_tryon") setSceneSource("reference");
                    }}
                  >
                    <option value="reference_tryon">以姿势参考图为底图直接换装（推荐 · 锁定复杂机位/透视/参考人物）</option>
                    <option value="keep_model_identity">保留换装模特身份（复用已确认模特脸型身材，重绘新姿势）</option>
                  </select>
                </label>
                {poseBaseMode === "keep_model_identity" && (
                  <label className="field">场景来源
                    <select value={sceneSource} onChange={e => setSceneSource(e.target.value as "reference" | "base")}>
                      <option value="reference">跟随每张姿势参考图</option>
                      <option value="base">沿用商品模特图</option>
                    </select>
                  </label>
                )}
                {poseBaseMode === "keep_model_identity" && sceneSource === "base" && <label className="check-item">
                  <input
                    type="checkbox"
                    checked={background}
                    onChange={(e) => setBackground(e.target.checked)}
                  />
                  保持背景
                </label>}
                <small className="setting-help">
                  {poseBaseMode === "reference_tryon"
                    ? "直接以每张姿势参考图为第 1 张待编辑底图替换目标服装，保留参考图的人物姿态、高机位俯拍、透视缩短、出画手臂、持物与场景；不把平视换装图作为底图。"
                    : "严格保留已确认换装模特的人物身份（绝不静默换人），按参考图重绘动作；遇到极端俯拍/近距出画姿态时，模型还原度可能弱于“直接换装”模式。"}
                </small>
                {(() => {
                  const slotConflicts = referenceUrls.flatMap((url, idx) => {
                    const analysis = referenceAnalyses.find((item) => item.referenceImage === url);
                    return detectPoseSettingConflicts(analysis, {
                      shotType: shot,
                      face: faceSlots[idx] ?? face,
                    }).map((msg) => `姿势 0${idx + 1}：${msg}`);
                  });
                  if (!slotConflicts.length) return null;
                  return (
                    <div className="notice" style={{ marginTop: 8 }}>
                      <strong>参考图与页面设置冲突提示（系统将以参考图实际机位与裁切为准）：</strong>
                      <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
                        {slotConflicts.map((item, i) => (
                          <li key={i}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
          <details className="pose-instruction-editor studio-disclosure"><summary><b>辅助姿势描述</b><span>识别与编辑</span></summary>
            <div className="panel-head">
              <div>
                <h3>辅助姿势描述</h3>
                <small>
                  AI先识别姿势、景别、镜头和构图，你可再手动调整。
                </small>
              </div>
              <button
                className="secondary"
                disabled={
                  busy ||
                  analyzingReferences ||
                  referenceUrls.some((url) => !url)
                }
                onClick={() =>
                  run(async () => {
                    await analyzeReferences();
                  })
                }
              >
                {analyzingReferences
                  ? "识别中…"
                  : analysesCurrent
                    ? "重新识别参考图"
                    : "识别姿势与景别"}
              </button>
            </div>
            <div className="pose-instruction-grid">
              {instructions.map((value, index) => (
                <label className="field pose-instruction-field" key={index}>
                  <span>姿势 {index + 1}</span>
                  <textarea
                    value={value}
                    onChange={(e) =>
                      setInstructions((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index ? e.target.value : item,
                        ),
                      )
                    }
                  />
                  <small>
                    {referenceAnalyses[index]
                      ? `已识别景别：${referenceAnalyses[index].shotType}`
                      : "尚未识别参考图"}
                    <br />文字与参考图冲突时，以参考图为准。
                  </small>
                </label>
              ))}
            </div>
          </details>
          <PoseSkeletonControlPanel
            projectId={p.id}
            referenceUrls={referenceUrls}
            initialSkeletons={saved?.referenceSkeletons}
            providerType={route.primary.providerType}
            providerName={route.primary.providerName || modelLabel}
            onPreview={(src, title) =>
              setPreview({ images: [src], index: 0, title })
            }
          />
        </section>
      </div>
      {preview && (
        <ImagePreviewDialog {...preview} onClose={() => setPreview(null)} />
      )}
      {saveLibrary && (
        <div
          className="dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.currentTarget === event.target) setSaveLibrary(false);
          }}
        >
          <div className="simple-dialog" role="dialog" aria-modal="true">
            <div className="panel-head">
              <h2>保存到姿势库</h2>
              <button
                className="icon-button"
                onClick={() => setSaveLibrary(false)}
              >
                ×
              </button>
            </div>
            <p>
              建议保存不带当前商品特征的姿势参考图。系统会检查图片哈希、视觉指纹和姿势说明，相同姿势不会重复占用硬盘。
            </p>
            <div className="library-source-options">
              <label className={librarySource === "references" ? "active" : ""}>
                <input
                  type="radio"
                  name="library-source"
                  checked={librarySource === "references"}
                  disabled={!libraryAvailability.references}
                  onChange={() => setLibrarySource("references")}
                />
                <b>保存三张姿势参考图（推荐）</b>
                <small>
                  {libraryAvailability.references
                    ? "可以保存"
                    : "需要完整三张参考图"}
                </small>
              </label>
              <label className={librarySource === "results" ? "active" : ""}>
                <input
                  type="radio"
                  name="library-source"
                  checked={librarySource === "results"}
                  disabled={!libraryAvailability.results}
                  onChange={() => setLibrarySource("results")}
                />
                <b>保存三张生成结果</b>
                <small>
                  {libraryAvailability.results
                    ? "三张均已审核通过"
                    : "需要三张生成结果全部审核通过"}
                </small>
              </label>
            </div>
            <label className="field">
              模板组名称
              <input
                value={libraryName}
                onChange={(event) => setLibraryName(event.target.value)}
              />
            </label>
            <div className="dialog-actions">
              <button
                className="secondary"
                onClick={() => setSaveLibrary(false)}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={
                  busy ||
                  (librarySource === "references"
                    ? !libraryAvailability.references
                    : !libraryAvailability.results)
                }
                onClick={() => run(saveToLibrary)}
              >
                保存模板组
              </button>
            </div>
          </div>
        </div>
      )}
      {inpaint.dialog}
    </>
  );
}
