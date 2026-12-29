"use client";

import { DEFAULT_RECOLOR_REQUIREMENTS, normalizeRecolorRequirements } from "@/lib/recolor-task";
import { resolveConfirmedRecolorSources } from "@/lib/recolor-sources";
import { colorwaySwatchHex, mergeSharedBaseColors, sampledStripeColorPatch, stripeColorPatch, stripeVariantReviewDecision, stripeVariantName, updateSharedStripeBase } from "@/lib/color-shared-base";
import { activeIndependentReference } from "@/lib/recolor-reference-source";
import { canManuallyConfirmJob } from "@/lib/tryon-confirmation";
import {
  canManuallyConfirmRecolorJob,
  confirmableRecolorImagesForColor,
  confirmedColorResults,
  displayRecolorResultForSlot,
} from "@/lib/recolor-collection";
import {
  orderedRetryPlans,
  pickSiblingAnchorForRetry,
  toggleRetrySlotSelection,
  totalRetrySlotCount,
  type CrossColorRetrySelection,
} from "@/lib/recolor-retry-selection";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Job, TargetColor } from "@/lib/db";
import type { PanelProps } from "./types";
import AssetUploadCard, { type LocalAsset } from "./AssetUploadCard";
import ResultCard from "./ResultCard";
import { useInpaint } from "./useInpaint";
import ConsistencyCheck from "./ConsistencyCheck";
import ImagePreviewDialog, {
  type ImagePreviewDialogProps,
} from "./ImagePreviewDialog";
import ColorCropper, { type CropRegion } from "./ColorCropper";
import ClearAssetsButton from "./ClearAssetsButton";
import ClearResultsButton from "./ClearResultsButton";
import ColorAdjustmentPanel from "./ColorAdjustmentPanel";
import ReferenceColorSampler from "./ReferenceColorSampler";
import StripeColorPicker from "./StripeColorPicker";
import RecolorCalibrationStudio from "./RecolorCalibrationStudio";
import { useProjectDraftAutosave } from "./useProjectDraftAutosave";
import { hasClearableSourceAssets } from "@/lib/asset-cleanup";
import { originalImageUrl, previewUrl, thumbnailUrl } from "@/lib/image-url";
import GenerationControls from "./GenerationControls";
import LazyThumbnail from "./LazyThumbnail";
import ColorVariantReferences from "./ColorVariantReferences";
import PartColorEditor from "./PartColorEditor";
import RecolorButtonControl from "./RecolorButtonControl";
import { describePartOverride, usesPartRecolor } from "@/lib/part-recolor";
import { hasWorkflowResults } from "@/lib/result-cleanup";
import { modelAccessLabel, workflowModelBlockReason } from "@/lib/ai/provider-model-status";
import {
  analyzedColorName,
  canAutoAcceptPartialColorReference,
  colorReferenceReviewMessage,
  colorResultCount,
  colorSetIssue,
  duplicateColorNames,
  expectedColorResultCount,
  isComplexColorway,
  normalizedColorName,
  recolorColorName,
  recolorGenerationTrim,
  userSelectedMainColorPatch,
} from "@/lib/color-sets";
import { colorDistance, readableColorName } from "@/lib/color-palette";
import { DEFAULT_COLOR_ADJUSTMENT } from "@/lib/color-adjustment";
import {
  resolveRecolorArea,
  RECOLOR_SCOPES,
  recolorScopeAreaForDisplay,
} from "@/lib/recolor-scope";
import { parseColorName } from "@/lib/color-name-semantics";
import { jobInRecolorRound } from "@/lib/recolor-round";

const PROTECTED = [
  "白色包边",
  "黑色包边",
  "印花",
  "图案",
  "纽扣",
  "拉链",
  "腰带",
  "口袋",
  "模特皮肤",
  "头发",
  "鞋子",
  "背景",
  "服装结构",
  "服装纹理和褶皱",
];
const EXTRA = DEFAULT_RECOLOR_REQUIREMENTS;
const VALID_HEX = /^#[0-9A-Fa-f]{6}$/;

export default function RecolorPanel({
  p,
  jobs: allJobs,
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
  enqueue,
}: PanelProps & { historyJobs: Job[] }) {
  const jobs = allJobs.filter(job => jobInRecolorRound(job, p.recolorRound?.id));
  const saved = p.settings.recolor;
  const [sourceMode, setSourceMode] = useState<"confirmed" | "standalone">(
    saved?.sourceMode ||
      ((p.confirmedPoseImages?.length || 0) >= 2 ? "confirmed" : "standalone"),
  );
  const [withModelImage, setWithModelImage] = useState(
    saved?.withModelImage ?? false,
  );
  // 已确认姿势里被取消选择的图：不参与复色，随项目草稿保存。
  const [excludedPoseImages, setExcludedPoseImages] = useState<string[]>(
    saved?.excludedPoseImages ?? [],
  );
  const [manual, setManual] = useState<LocalAsset[]>(
    (p.assets.standaloneRecolorPoseImages || []).map((url, i) => ({
      url,
      name: `独立姿势${i + 1}`,
      status: "saved",
    })),
  );
  const [reference, setReference] = useState<LocalAsset>({
    url:
      p.assets.colorReferenceCropImage ||
      p.assets.colorReferenceImage ||
      p.assets.garmentImage,
    name: p.assets.colorReferenceCropImage
      ? "已框选的颜色参考图"
      : p.assets.colorReferenceImage
        ? "多颜色参考图"
        : "产品主图（自动作为颜色参考）",
    status:
      p.assets.colorReferenceCropImage ||
      p.assets.colorReferenceImage ||
      p.assets.garmentImage
        ? "saved"
        : "idle",
  });
  const [referenceSourceUrl, setReferenceSourceUrl] = useState(
    p.assets.colorReferenceImage || p.assets.garmentImage || "",
  );
  const [referenceCropOpen, setReferenceCropOpen] = useState(false);
  // 条纹吸色框：记录当前为哪个色款取条纹色。
  const [stripePickerFor, setStripePickerFor] = useState<string | null>(null);
  const [referenceCropDraft, setReferenceCropDraft] = useState<
    CropRegion | undefined
  >(p.assets.colorReferenceCropRegion);
  const [colors, setColors] = useState<TargetColor[]>(p.targetColors || []);
  const [activeId, setActiveId] = useState(
    saved?.activeColorId || p.targetColors?.[0]?.id || "",
  );
  const [mode, setMode] = useState<"fast" | "standard" | "quality">(
    saved?.mode || "fast",
  );
  const recolorMode = "perVariant" as const;
  const [face] = useState(saved?.face ?? false);
  // 所有类型都可由用户选上半身/下半身/全身并随草稿保存；未选择时按商品类型给默认区域。
  const [area, setArea] = useState<string>(
    resolveRecolorArea(p.productType, saved?.garmentArea),
  );
  const [protectedAreas, setProtected] = useState(
    saved?.protectedAreas?.length ? saved.protectedAreas : PROTECTED,
  );
  const [extra, setExtra] = useState(normalizeRecolorRequirements(saved?.extraRequirements || EXTRA));
  const [batchColorIds, setBatchColorIds] = useState<string[]>(() => {
    const allIds = (p.targetColors || []).map((color) => color.id);
    if (saved?.selectedBatchColorIds !== undefined) {
      const valid = new Set(allIds);
      return saved.selectedBatchColorIds.filter((id) => valid.has(id));
    }
    return allIds;
  });
  const knownColorIdsRef = useRef<Set<string>>(
    new Set((p.targetColors || []).map((color) => color.id)),
  );
  const [roundOpsByColor, setRoundOpsByColor] = useState<
    Record<
      string,
      {
        state: "none" | "active" | "pre_submission_failed" | "submitted_or_completed";
        operationId?: string;
        status?: string;
        reason?: string;
        uncertainSubmission?: boolean;
        jobCount?: number;
        runtimeVersion?: string;
        updatedAt?: string;
      }
    >
  >({});
  const [colorsLocked, setColorsLocked] = useState(
    saved?.colorsLocked ?? false,
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisNotice, setAnalysisNotice] = useState("");
  const [partRecolorVisible, setPartRecolorVisible] = useState(false);
  const [paletteVisible, setPaletteVisible] = useState(false);
  const [palettePosition, setPalettePosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const paletteDrag = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  // 支持跨不同颜色款勾选需要重试的单张姿势，切换色签不清空已选重试项。
  const [retrySelection, setRetrySelection] = useState<CrossColorRetrySelection>({});
  const retryTotalCount = totalRetrySlotCount(retrySelection);
  const retryColorCount = Object.keys(retrySelection).length;
  const [confirmingJobIds, setConfirmingJobIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<
    Omit<ImagePreviewDialogProps, "onClose"> | null
  >(null);
  const [historyJobId, setHistoryJobId] = useState("");
  useEffect(() => { setHistoryJobId(""); setRetrySelection({}); setMode("fast"); setColorsLocked(false); }, [p.recolorRound?.id]);
  async function beginRound() {
    await post(`/api/projects/${p.id}/recolor-round`, {});
    await refreshProject();
    setMode("fast"); setColorsLocked(false); setHistoryJobId(""); setRetrySelection({});
  }
  useEffect(() => setColors(p.targetColors || []), [p.targetColors]);
  // 只自动勾选“真正新增”的色款 ID，严格保留现有色款的手动取消勾选状态（包括全部取消 []），并移除已删除的 ID。
  useEffect(() => {
    const colorIds = (p.targetColors || []).map((color) => color.id);
    const currentSet = new Set(colorIds);
    const previousKnown = knownColorIdsRef.current;
    const genuinelyAdded = colorIds.filter((id) => !previousKnown.has(id));
    knownColorIdsRef.current = currentSet;
    setBatchColorIds((ids) => {
      const kept = ids.filter((id) => currentSet.has(id));
      if (!genuinelyAdded.length && kept.length === ids.length) return ids;
      const merged = [...kept];
      for (const id of genuinelyAdded) {
        if (!merged.includes(id)) merged.push(id);
      }
      return merged;
    });
  }, [p.targetColors]);
  const refreshRoundOperations = useCallback(async () => {
    if (!p.recolorRound?.id) {
      setRoundOpsByColor({});
      return;
    }
    try {
      const res = await fetch(`/api/projects/${p.id}/recolor-round/operations`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        byColor?: typeof roundOpsByColor;
      };
      if (data.byColor) setRoundOpsByColor(data.byColor);
    } catch {
      // 忽略网络抖动，下次刷新同步
    }
  }, [p.id, p.recolorRound?.id]);
  useEffect(() => {
    void refreshRoundOperations();
  }, [refreshRoundOperations, jobs.length, p.targetColors]);
  useEffect(
    () => setArea((current) => resolveRecolorArea(p.productType, current)),
    [p.productType],
  );
  // 切换色签时保留其他颜色已勾选的“选择重试”槽位，仅自动清理已被删除色款的记录。
  useEffect(() => {
    const validIds = new Set(colors.map((c) => c.id));
    setRetrySelection((current) => {
      const keys = Object.keys(current);
      if (keys.every((id) => validIds.has(id))) return current;
      const next: CrossColorRetrySelection = {};
      for (const id of keys) {
        if (validIds.has(id) && current[id]?.length) next[id] = current[id];
      }
      return next;
    });
  }, [colors]);
  const generatingKey = colors
    .filter((color) => color.status === "generating")
    .map((color) => color.id)
    .join(":");
  useEffect(() => {
    if (!generatingKey) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshProject();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [generatingKey, refreshProject]);
  const active = colors.find((c) => c.id === activeId);
  const activeStripe=Boolean(active?.sampledStripe || (active?.sharedBase && stripeVariantName(active)));
  const stripePickerSource = (color: TargetColor) =>
    activeIndependentReference(color)?.path || color.cropImage || reference.url || "";
  // 框选该颜色款颜色参考时，优先使用该颜色款独立参考图，其次直接展示已框选的多色参考图（避免回到未裁剪的整张拼图）。
  const activePrimaryRef =
    (active?.referenceImages || []).find((img) => img.isPrimary) ||
    (active?.referenceImages || [])[0];
  const cropSource =
    activePrimaryRef?.path || reference.url || referenceSourceUrl;
  const duplicateNames = duplicateColorNames(colors),
    activeName = active ? recolorColorName(active) : "",
    activeNameDuplicate = Boolean(
      activeName && duplicateNames.has(activeName.toLocaleLowerCase()),
    );
  const generatedColors = colors.filter((color) =>
    color.poseResults?.some(Boolean),
  ).length;
  const hasTargetColor = (color?: TargetColor) =>
    Boolean(
      color &&
        (color.sampledStripe ||
          color.cropImage ||
          (color.referenceImages?.length || 0) > 0 ||
          (!isComplexColorway(color) &&
            (color.userConfirmedHex ||
              color.hex ||
              color.baseHex ||
              normalizedColorName(color)))),
    );
  // 已确认姿势模式下的全部候选图（含被取消选择的），画廊据此显示并允许恢复。
  const confirmedCandidates = resolveConfirmedRecolorSources({
    confirmedPoseImages: p.confirmedPoseImages,
    confirmedTryonImage: p.confirmedTryonImage,
    withModelImage,
  });
  const sources =
    sourceMode === "confirmed"
      ? resolveConfirmedRecolorSources({
          confirmedPoseImages: p.confirmedPoseImages,
          confirmedTryonImage: p.confirmedTryonImage,
          withModelImage,
          excludedPoseImages,
        })
      : (manual.map((x) => x.url).filter(Boolean) as string[]);
  const modelImageSlot =
    sourceMode === "confirmed" &&
    withModelImage &&
    p.confirmedTryonImage &&
    !excludedPoseImages.includes(p.confirmedTryonImage)
      ? sources.length
      : 0;
  function toggleSourceImage(url: string) {
    setExcludedPoseImages((current) =>
      current.includes(url)
        ? current.filter((item) => item !== url)
        : [...current, url],
    );
  }
  const expectedCount =
    active?.sourceCount && active.sourceCount >= 2 && active.sourceCount <= 4
      ? active.sourceCount
      : sources.length >= 2 && sources.length <= 4
        ? sources.length
        : 3;
  const colorJobs = jobs.filter(
    (j) =>
      j.targetColorId === activeId &&
      (!active?.generationStartedAt ||
        j.startedAt >= active.generationStartedAt),
  );
  const activeGeneratedImages = Array.from(
    { length: expectedCount },
    (_, index) => active
      ? displayRecolorResultForSlot(active,jobs,index+1).url
      : "",
  ).filter(Boolean);
  const historyItems = historyJobs.filter((job) => canManuallyConfirmJob(job)),
    historyJob = historyItems.find((job) => job.id === historyJobId);
  const route = modelRouting.recolor,
    routed = route.primary.source === "stored";
  const legacyConfigured =
    health.recolorProvider === "custom"
      ? health.custom
      : health.recolorProvider === "volcengine"
        ? health.volcengine
        : mode === "quality"
          ? health.fluxPro
          : health.volcengine;
  const configured = routed
    ? Boolean(route.primary.configured && (route.primary.usable ?? true))
    : legacyConfigured;
  const modelBlockReason = routed
    ? workflowModelBlockReason(route.primary, "请先配置复色模型")
    : !legacyConfigured
      ? "请先配置复色模型"
      : "";
  function assertRecolorModelReady(
    modelPreference: "primary" | "fallback" = "primary",
  ) {
    const runtime = route[modelPreference];
    if (!runtime.configured)
      throw new Error(
        modelPreference === "fallback"
          ? "服装复色尚未配置备用模型"
          : "当前复色模型尚未配置",
      );
    if (!runtime.usable)
      throw new Error(
        `${runtime.providerName} / ${runtime.model} 当前不可用：${runtime.accessError || runtime.error || "请先到“API与模型设置”检查余额、权限并重新测试"}`,
      );
  }
  const draftSettings = useMemo(
    () => ({
      settings: {
        ...p.settings,
        recolor: {
          mode,
          garmentArea: area,
          protectedAreas,
          extraRequirements: extra,
          activeColorId: activeId,
          sourceMode,
          face,
          colorsLocked,
          withModelImage,
          excludedPoseImages,
          recolorMode,
          selectedBatchColorIds: batchColorIds,
        },
      },
    }),
    [
      activeId,
      area,
      batchColorIds,
      colorsLocked,
      extra,
      face,
      mode,
      p.settings,
      protectedAreas,
      recolorMode,
      sourceMode,
      withModelImage,
      excludedPoseImages,
    ],
  );
  useProjectDraftAutosave(p.id, draftSettings);

  async function persist(
    asset: LocalAsset,
    key: "colorReferenceImage" | "standaloneRecolorPoseImages",
    name: string,
    index?: number,
  ) {
    if (key === "colorReferenceImage")
      setReference({ ...asset, status: "uploading" });
    else
      setManual((v) => {
        const next = [...v];
        next[index!] = { ...asset, status: "uploading" };
        return next;
      });
    const url = await persistAsset(asset.file, key, name, index);
    if (key === "colorReferenceImage") {
      await fetch(`/api/projects/${p.id}/colors/reference-crop`, {
        method: "DELETE",
      });
      setReference({ ...asset, url, file: undefined, status: "saved" });
      setReferenceSourceUrl(url);
      setReferenceCropDraft(undefined);
      setReferenceCropOpen(false);
    } else
      setManual((v) => {
        const next = [...v];
        next[index!] = { ...asset, url, file: undefined, status: "saved" };
        return next;
      });
  }
  async function persistColors(
    next: TargetColor[],
    nextActive = activeId,
    nextLocked = colorsLocked,
  ) {
    next = next.map(color => ({ ...color, recolorRoundId: p.recolorRound?.id }));
    setColors(next);
    await saveProject({
      targetColors: next,
      settings: {
        ...p.settings,
        recolor: {
          mode,
          garmentArea: area,
          protectedAreas,
          extraRequirements: extra,
          activeColorId: nextActive,
          sourceMode,
          face,
          colorsLocked: nextLocked,
          withModelImage,
          excludedPoseImages,
          recolorMode,
        },
      },
    });
  }
  async function clearAllAssets() {
    const project = await clearSourceAssets();
    setReference({ status: "idle" });
    setManual([]);
    setColors(project.targetColors || []);
    setPreview(null);
  }
  async function clearResults() {
    const project = await clearWorkflowResults("recolor");
    setColors(project.targetColors || []);
    setHistoryJobId("");
    setPreview(null);
  }
  async function addColor() {
    const color: TargetColor = {
        id: crypto.randomUUID(),
        name: "",
        structureMode: "same_style",
        styleRelation: "same",
        status: "draft",
      },
      next = [...colors, color];
    setActiveId(color.id);
    setBatchColorIds((ids) => [...ids, color.id]);
    await persistColors(next, color.id);
  }
  async function updateColor(patch: Partial<TargetColor>) {
    if (!active) return;
    await persistColors(
      colors.map((c) => (c.id === active.id ? { ...c, ...patch } : c)),
    );
  }
  async function updateColorById(id: string, patch: Partial<TargetColor>) {
    if (colorsLocked) return;
    await persistColors(
      colors.map((color) => (color.id === id ? { ...color, ...patch } : color)),
      id,
    );
  }
  async function analyzeReference(force = false, wholeImage = false) {
    setAnalyzing(true);
    try {
      const response = await fetch(`/api/projects/${p.id}/colors/analyze`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force, wholeImage }),
        }),
        data = (await response.json()) as {
          colors?: Array<{
            name: string;
            generationName?: string;
            hex: string;
            trimColorName?: string;
            trimHex?: string;
            trimPart?: string;
            confidence?: number;
            designDetails?: string[];
            materialFeatures?: string;
            colorRegions?: TargetColor["colorRegions"];
            isUniformColor?: boolean;
            uniformColorConfidence?: number;
            occlusion?: TargetColor["occlusion"];
            occlusionPolicy?: TargetColor["occlusionPolicy"];
            occlusionReason?: string;
            styleRelation?: TargetColor["styleRelation"];
            structureMode?: TargetColor["structureMode"];
            structureDifferenceConfidence?: number;
            structureDifferences?: string[];
            needsReview?: boolean;
            reviewReason?: string;
            manualReviewConfirmed?: boolean;
            cropImage?: string;
            cropRegion?: CropRegion;
            sampledStripe?: TargetColor["sampledStripe"];
            stripeNeedsReview?: boolean;
          }>;
          needsReview?: boolean;
          reviewReason?: string;
          analysisDurationMs?: number;
          summary?: string;
          error?: string;
        };
      if (!response.ok || !data.colors)
        throw new Error(data.error || "颜色分析失败");
      // 重新识别颜色时清空旧的颜色任务队列，从零重新计算，不再与旧色卡合并。
      // 同款不同色：底色一致时只归并一次，不再逐款取色、逐款确认底色。
      const sharedBases = new Map(
        mergeSharedBaseColors(
          data.colors.map((color, index) => ({ id: String(index), name: color.name, hex: color.hex })),
        ).map((result) => [result.id, result]),
      );
      const next = data.colors.map((color, colorIndex) => {
        const shared = sharedBases.get(String(colorIndex));
        const sameNameCount = data.colors!.filter((other) => other.name.trim() === color.name.trim()).length;
        const baseShared = Boolean(shared && sameNameCount > 1);
        const baseHex = baseShared && shared ? shared.hex : color.hex;
        const candidate={
          ...color,
          hex: baseHex,
          designConfidence:color.confidence,
          referenceNeedsReview: color.stripeNeedsReview,
          structureMode:color.structureMode||("same_style" as const),
        };
        const stripeDecision = stripeVariantReviewDecision(
          {
            cropImage: color.cropImage,
            occlusion: color.occlusion,
            structureMode: candidate.structureMode,
            structureDifferences: color.structureDifferences,
            referenceNeedsReview: color.stripeNeedsReview,
            trimColorName: color.trimColorName,
            trimHex: color.trimHex,
            colorRegions: color.colorRegions,
          },
          baseShared,
        );
        const acceptedByStripe = stripeDecision.accept && !color.manualReviewConfirmed;
        const safePartialReference=canAutoAcceptPartialColorReference(candidate) || acceptedByStripe;
        return ({
        id: crypto.randomUUID(),
        name: color.name,
        outputName: color.sampledStripe ? `${color.sampledStripe.name}条纹` : (baseShared ? stripeVariantName(color) : undefined) || analyzedColorName(color),
        baseHex,
        hex: baseHex,
        sharedBase: baseShared && shared
          ? { hex: shared.hex, originalHex: shared.originalHex, merged: shared.merged, acceptedByStripe }
          : undefined,
        trimColorName: color.trimColorName,
        trimHex: color.trimHex,
        trimPart: color.trimPart,
        sampledStripe: color.sampledStripe,
        stripeBaseHex: color.sampledStripe?.hex,
        referenceNeedsReview: color.stripeNeedsReview,
        designDetails: color.designDetails,
        materialFeatures: color.materialFeatures,
        colorRegions: color.colorRegions,
        isUniformColor: color.isUniformColor,
        uniformColorConfidence: color.uniformColorConfidence,
        occlusion: color.occlusion,
        occlusionPolicy: safePartialReference
          ? ("extend_uniform" as const)
          : color.occlusionPolicy,
        occlusionReason: color.occlusionReason,
        styleRelation: color.styleRelation || ("same" as const),
        structureMode: color.structureMode || ("same_style" as const),
        structureDifferenceConfidence: color.structureDifferenceConfidence ?? 0,
        structureDifferences: color.structureDifferences || [],
        designConfidence: color.confidence,
        // 条纹色可靠、底色已归并放行的，底色遮挡/平铺的旧提示不再成立，不带进色卡。
        designReviewReason: acceptedByStripe ? undefined : color.reviewReason,
        designNeedsReview: color.sampledStripe || color.manualReviewConfirmed || safePartialReference
          ? false
          : Boolean(
              color.needsReview ||
              (color.confidence ?? 1) < 0.65 ||
              !color.cropImage,
            ),
        manualReviewConfirmed: Boolean(color.manualReviewConfirmed),
        cropImage: color.cropImage,
        cropRegion: color.cropRegion,
        status: color.cropImage ? ("ready" as const) : ("draft" as const),
        });
      });
      if (!next.length)
        throw new Error("没有从参考图中识别到有效颜色，请更换清晰的产品平铺图");
      const nextActive = next[0].id;
      setColorsLocked(false);
      setBatchColorIds(next.map((color) => color.id));
      setActiveId(nextActive);
      await persistColors(next, nextActive, false);
      // 说明由服务端按真实情况生成：来源（视觉模型/仅本地像素/沿用缓存）、色款数、已定位数、待确认数。
      setAnalysisNotice(data.summary || "");
    } finally {
      setAnalyzing(false);
    }
  }
  async function saveReferenceCrop() {
    if (!referenceCropDraft)
      throw new Error("请先在图片上拖动框选需要识别的服装部位");
    const result = (await post(`/api/projects/${p.id}/colors/reference-crop`, {
      region: referenceCropDraft,
    })) as { url: string };
    setReference({
      url: result.url,
      name: "已框选的颜色参考图",
      status: "saved",
    });
    setReferenceCropOpen(false);
    await analyzeReference();
  }
  async function addSampledColor(sample: { name: string; hex: string }) {
    if (
      colors.some(
        (color) => color.hex && colorDistance(color.hex, sample.hex) < 10,
      )
    )
      throw new Error("这个色块与已有色卡非常接近，请点击另一件衣服的主体区域");
    const colorBase: TargetColor = {
        id: crypto.randomUUID(),
        name: sample.name,
        baseHex: sample.hex,
        hex: sample.hex,
        structureMode: "same_style",
        styleRelation: "same",
        status: "ready",
      },
      color: TargetColor = {
        ...colorBase,
        ...userSelectedMainColorPatch(colorBase, {
          name: sample.name,
          baseHex: sample.hex,
          hex: sample.hex,
          colorAdjustment: DEFAULT_COLOR_ADJUSTMENT,
        }),
      },
      next = [...colors, color];
    setActiveId(color.id);
    setBatchColorIds((ids) => [...ids, color.id]);
    await persistColors(next, color.id);
  }
  async function saveSelectedMainColor(
    colorId: string,
    selection: Pick<
      TargetColor,
      "name" | "baseHex" | "hex" | "colorAdjustment"
    >,
  ) {
    if (colorsLocked)
      throw new Error("请先解除颜色锁定，再修改当前色款的主体颜色");
    const target = colors.find((color) => color.id === colorId);
    if (!target) throw new Error("没有找到当前色款，请重新选择后再试");
    const sharedUpdate=updateSharedStripeBase(colors,colorId,selection);
    if(sharedUpdate&&!sharedUpdate.changed)return;
    const selectedPatch = userSelectedMainColorPatch(target, selection);
    const changed = sharedUpdate ? sharedUpdate.changed :
        target.hex !== selectedPatch.hex ||
        normalizedColorName(target) !== selectedPatch.userConfirmedName ||
        target.colorSelectionMode !== "uniform_override" ||
        isComplexColorway(target),
      hasOldResults = Boolean(
        target.poseResults?.length || target.confirmedPoseResults?.some(Boolean),
      ),
      stale = sharedUpdate ? sharedUpdate.stale : changed && hasOldResults;
    const next = sharedUpdate?.colors || colors.map((color) =>
      color.id === colorId
        ? {
            ...color,
            ...selectedPatch,
            status: stale
              ? ("stale" as const)
              : hasOldResults
                ? color.status
                : ("ready" as const),
          }
        : color,
    );
    setColors(next);
    // 页面顶部那条识别说明是针对旧识别结果写的，颜色一改就不再成立。
    if (changed) setAnalysisNotice("");
    await saveProject({
      targetColors: next,
      settings: {
        ...p.settings,
        recolor: {
          mode,
          garmentArea: area,
          protectedAreas,
          extraRequirements: extra,
          activeColorId: colorId,
          sourceMode,
          face,
          colorsLocked,
          withModelImage,
          excludedPoseImages,
          recolorMode,
          selectedBatchColorIds: batchColorIds,
        },
      },
      ...(stale
        ? {
            status: "需要重新审核",
            dependencyStatus: "needs_review",
            stepStatuses: { ...p.stepStatuses, "4": "stale", "5": "stale" },
          }
        : {}),
    });
  }
  async function applySampledColorToCurrent(sample: {
    name: string;
    hex: string;
  }) {
    if (!active) throw new Error("请先选择要修改的颜色款");
    if(activeStripe)return saveStripeColor(active,{name:sample.name,hex:sample.hex,baseHex:sample.hex,colorAdjustment:DEFAULT_COLOR_ADJUSTMENT});
    await saveSelectedMainColor(active.id, {
      name: sample.name,
      baseHex: sample.hex,
      hex: sample.hex,
      colorAdjustment: DEFAULT_COLOR_ADJUSTMENT,
    });
  }
  async function applyPickedStripe(
    color: TargetColor,
    sample: { name: string; hex: string },
  ) {
    await saveStripeColor(color, { ...sample, baseHex: sample.hex, colorAdjustment: DEFAULT_COLOR_ADJUSTMENT }, true);
  }
  async function renameCurrentMainColor(color: TargetColor, name: string) {
    const hex = color.userConfirmedHex || color.hex || color.baseHex;
    if (!hex || !VALID_HEX.test(hex)) {
      await updateColorById(color.id, {
        name,
        userConfirmedName: name || undefined,
        outputName: name || undefined,
      });
      return;
    }
    await saveSelectedMainColor(color.id, {
      name,
      baseHex: color.baseHex || hex,
      hex,
      colorAdjustment: color.colorAdjustment,
    });
  }
  async function applyHexToCurrentColor(color: TargetColor, value: string) {
    const hex = value.trim().toUpperCase();
    if (!VALID_HEX.test(hex))
      throw new Error("请输入 # 开头的 6 位 HEX 颜色，例如 #234B36");
    await saveSelectedMainColor(color.id, {
      name: readableColorName(
        hex,
        (color.sharedBase&&stripeVariantName(color)?[]:colors)
          .filter((candidate) => candidate.id !== color.id)
          .map(normalizedColorName),
      ),
      baseHex: hex,
      hex,
      colorAdjustment: DEFAULT_COLOR_ADJUSTMENT,
    });
  }
  async function applyColorAdjustment(
    patch: Pick<TargetColor, "baseHex" | "hex" | "colorAdjustment">,
  ) {
    if (!active) throw new Error("请先选择要修改的颜色款");
    if(activeStripe)return saveStripeColor(active,{
      name:patch.hex?.toUpperCase()===colorwaySwatchHex(active)
        ?active.sampledStripe?.name || active.trimColorName || stripeVariantName(active)?.replace(/条纹$/u,"") || "条纹色"
        :readableColorName(patch.hex||"#000000",[]),
      ...patch,
    });
    // 色值没变就沿用当前名字：吸色时已经命名，应用微调板不能再按色值重新起名（还会加“（2）”）。
    const currentName = normalizedColorName(active);
    const sameColor =
      Boolean(currentName) &&
      (patch.hex || "").toUpperCase() === (active.hex || "").toUpperCase();
    await saveSelectedMainColor(active.id, {
      name: sameColor
        ? currentName
        : readableColorName(
            patch.hex || "#000000",
            (active.sharedBase&&stripeVariantName(active)?[]:colors)
              .filter((color) => color.id !== active.id)
              .map(normalizedColorName),
          ),
      ...patch,
    });
  }
  async function saveStripeColor(color:TargetColor,selection:Pick<TargetColor,"name"|"hex"|"baseHex"|"colorAdjustment">,fromPicker=false){
    if(colorsLocked)throw new Error("请先解除颜色锁定，再修改条纹颜色");
    const patch=fromPicker || color.sampledStripe ? sampledStripeColorPatch(color,selection,fromPicker) : stripeColorPatch(color,selection);
    const next=colors.map(item=>item.id===color.id?{...item,...patch}:item);
    await saveProject({targetColors:next,...(patch.status==="stale"?{
      status:"需要重新审核" as const,dependencyStatus:"needs_review" as const,
      stepStatuses:{...p.stepStatuses,"4":"stale" as const,"5":"stale" as const},
    }:{})});
    setColors(next);
  }
  async function crop(region: CropRegion) {
    if (!active) return;
    const result = (await post(`/api/projects/${p.id}/colors/crop`, {
      colorId: active.id,
      region,
    })) as { url: string; stripe?: { name: string; hex: string } };
    const missingExplicitDetails =
      active.structureMode === "explicit_variant" &&
      !active.structureDifferences?.length;
    await updateColor({
      cropRegion: region,
      cropImage: result.url,
      ...(result.stripe && (!active.sampledStripe || active.sampledStripe.source === "automatic")
        ? {
            trimColorName: result.stripe.name,
            trimHex: result.stripe.hex,
            trimPart: active.trimPart || "条纹",
          }
        : {}),
      status: "ready",
      manualReviewConfirmed: !missingExplicitDetails,
      designNeedsReview: missingExplicitDetails,
    });
  }
  async function autoCropColor(targetColorId?: string) {
    const target = colors.find((c) => c.id === (targetColorId || active?.id));
    if (!target) return;
    const result = (await post(`/api/projects/${p.id}/colors/crop`, {
      colorId: target.id,
      auto: true,
    })) as {
      url: string;
      region: CropRegion;
      sampledHex?: string;
      stripe?: { name: string; hex: string };
    };
    const missingExplicitDetails =
      target.structureMode === "explicit_variant" &&
      !target.structureDifferences?.length;
    await updateColorById(target.id, {
      cropRegion: result.region,
      cropImage: result.url,
      ...(result.stripe && (!target.sampledStripe || target.sampledStripe.source === "automatic")
        ? {
            trimColorName: result.stripe.name,
            trimHex: result.stripe.hex,
            trimPart: target.trimPart || "条纹",
          }
        : {}),
      status: "ready",
      manualReviewConfirmed: !missingExplicitDetails,
      designNeedsReview: missingExplicitDetails,
    });
  }
  async function autoCropAllColors() {
    const result = (await post(`/api/projects/${p.id}/colors/crop`, {
      autoAll: true,
      force: true,
    })) as { colors?: TargetColor[] };
    if (result.colors?.length) {
      setColors(result.colors);
      await refreshProject();
    }
  }
  async function detectPartDifferencesBatch() {
    setAnalyzing(true);
    try {
      const result = (await post(`/api/projects/${p.id}/part-recolor-batch`, {
        mode: "detect_and_enable",
      })) as {
        targetColors?: TargetColor[];
        summaryMessage?: string;
      };
      if (result.targetColors?.length) {
        setColors(result.targetColors);
        const firstPartColor = result.targetColors.find((item) => usesPartRecolor(item));
        if (firstPartColor) setActiveId(firstPartColor.id);
      }
      await refreshProject();
      setPartRecolorVisible(true);
      if (result.summaryMessage) {
        setAnalysisNotice(result.summaryMessage);
      }
    } finally {
      setAnalyzing(false);
    }
  }
  async function confirmReferenceRule(color: TargetColor) {
    if (
      color.structureMode === "explicit_variant" &&
      !color.structureDifferences?.length
    )
      throw new Error(
        "请先填写该颜色款与原款相比的明确设计差异；没有明确差异时请选择“同款结构锁定”",
      );
    await updateColorById(color.id, {
      manualReviewConfirmed: true,
      designNeedsReview: false,
      userConfirmedName: color.userConfirmedName || color.name,
      userConfirmedHex: color.userConfirmedHex || color.hex || color.baseHex,
    });
  }
  async function submitColor(
    target: TargetColor,
    slot?: number,
    modelPreference: "primary" | "fallback" = "primary",
    approvedResultImage?: string,
  ) {
    if (!p.recolorRound) throw new Error("请先点击“开始新一轮复色”");
    assertRecolorModelReady(modelPreference);
    const colorName = recolorColorName(target);
    const trim = recolorGenerationTrim(target);
    if (!colorName)
      throw new Error("请先为每一款颜色命名，例如黑色、米白色或卡其色");
    if (duplicateNames.has(colorName.toLocaleLowerCase()))
      throw new Error("颜色名称不能重复，请为每一款颜色填写不同名称");
    if (sources.length < 2 || sources.length > 4)
      throw new Error("必须有两张至四张有效姿势输入图（建议三至四张）");
    if (!hasTargetColor(target))
      throw new Error(
        `“${colorName}”缺少该颜色款的整件服装设计参考，请先完整框选该色款`,
      );
    await enqueue("/api/recolor", {
      projectId: p.id,
      recolorRoundId: p.recolorRound.id,
      ...(reference.url ? { colorReferenceImage: reference.url } : {}),
      ...(target.cropImage ? { colorReferenceCrop: target.cropImage } : {}),
      targetColorId: target.id,
      colorName,
      hexColor: target.hex || "",
      ...trim,
      garmentArea: area,
      protectedAreas,
      extraRequirements: extra,
      face,
      mode,
      sourceMode,
      poseImages: sources,
      withModelImage: withModelImage && sourceMode === "confirmed",
      excludedPoseImages: sourceMode === "confirmed" ? excludedPoseImages : undefined,
      recolorMode,
      modelPreference,
      ...(approvedResultImage ? { approvedResultImage } : {}),
      ...(slot ? { slot } : {}),
    });
  }
  async function enqueueColor(target: TargetColor) {
    if (!p.recolorRound) throw new Error("请先点击“开始新一轮复色”");
    assertRecolorModelReady("primary");
    const colorName = recolorColorName(target);
    const trim = recolorGenerationTrim(target);
    if (!colorName)
      throw new Error("请先为每一款颜色命名，例如黑色、米白色或卡其色");
    if (duplicateNames.has(colorName.toLocaleLowerCase()))
      throw new Error("颜色名称不能重复，请为每一款颜色填写不同名称");
    if (sources.length < 2 || sources.length > 4)
      throw new Error("必须有两张至四张有效姿势输入图（建议三至四张）");
    if (!hasTargetColor(target))
      throw new Error(
        `“${colorName}”缺少该颜色款的整件服装设计参考，请先完整框选该色款`,
      );
    const response = await fetch("/api/recolor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: p.id,
        recolorRoundId: p.recolorRound.id,
        ...(reference.url ? { colorReferenceImage: reference.url } : {}),
        ...(target.cropImage ? { colorReferenceCrop: target.cropImage } : {}),
        targetColorId: target.id,
        colorName,
        hexColor: target.hex || "",
        ...trim,
        garmentArea: area,
        protectedAreas,
        extraRequirements: extra,
        face,
        mode,
        sourceMode,
        poseImages: sources,
        withModelImage: withModelImage && sourceMode === "confirmed",
      excludedPoseImages: sourceMode === "confirmed" ? excludedPoseImages : undefined,
        recolorMode,
        modelPreference: "primary",
      }),
    });
    const data = (await response.json()) as { jobId?: string; error?: string };
    if (!response.ok || !data.jobId)
      throw new Error(data.error || "复色任务提交失败");
    return data.jobId;
  }
  async function startColor(
    target: TargetColor,
    slot?: number,
    modelPreference: "primary" | "fallback" = "primary",
  ) {
    if (!p.recolorRound) throw new Error("请先点击“开始新一轮复色”");
    // 必须先校验模型，再把项目写成“生成中”；已知欠费或权限错误不能制造
    // 一个看似正在生成、实际没有任何服务商请求的空任务。
    assertRecolorModelReady(modelPreference);
    const generationStartedAt = new Date().toISOString();
    const nextColors = colors.map((color) =>
      color.id === target.id
        ? {
            ...color,
            status: "generating" as const,
            generationStartedAt,
            sourceCount: sources.length,
          }
        : color,
    );
    setColors(nextColors);
    await saveProject({
      status: "生成中",
      stepStatuses: { ...p.stepStatuses, "4": "generating" },
      targetColors: nextColors,
      settings: {
        ...p.settings,
        recolor: {
          mode,
          garmentArea: area,
          protectedAreas,
          extraRequirements: extra,
          activeColorId: target.id,
          sourceMode,
          face,
          colorsLocked,
          withModelImage,
          excludedPoseImages,
          recolorMode,
          selectedBatchColorIds: batchColorIds,
        },
      },
    });
    // 单张重做时，自动选取同色款未重做的最佳姿势成片作为设计/颜色锚定参考。
    const siblingAnchor =
      slot !== undefined
        ? pickSiblingAnchorForRetry(
            target,
            [slot],
            jobs,
            expectedColorResultCount(target),
          )
        : undefined;
    await submitColor(target, slot, modelPreference, siblingAnchor);
  }
  async function start(
    slot?: number,
    modelPreference: "primary" | "fallback" = "primary",
  ) {
    if (!active) throw new Error("请先添加一个目标颜色");
    await startColor(active, slot, modelPreference);
  }
  async function retrySelected(overrideSelection?: CrossColorRetrySelection) {
    assertRecolorModelReady("primary");
    const effectiveSelection = overrideSelection || retrySelection;
    const plans = orderedRetryPlans(colors, effectiveSelection);
    if (!plans.length)
      throw new Error("请先勾选需要重新生成的图片");
    const generationStartedAt = new Date().toISOString();
    const planIds = new Set(plans.map((plan) => plan.color.id));
    // 重试只替换选中的几张，网格张数沿用各色款原本的张数，保留未勾选重做的已生成图。
    const nextColors = colors.map((color) =>
      planIds.has(color.id)
        ? {
            ...color,
            status: "generating" as const,
            generationStartedAt,
            sourceCount: expectedColorResultCount(color),
          }
        : color,
    );
    setColors(nextColors);
    await saveProject({
      status: "生成中",
      stepStatuses: { ...p.stepStatuses, "4": "generating" },
      targetColors: nextColors,
    });
    // 只负责把选中姿势快速送入后台队列；按色款顺序 -> 槽位顺序依次入队，每款重做时自动引用该款“未勾选重做”的最佳成片作为设计/配色锚定参考。
    const failed: string[] = [];
    for (const plan of plans) {
      const siblingAnchor = pickSiblingAnchorForRetry(
        plan.color,
        plan.slots,
        jobs,
        expectedColorResultCount(plan.color),
      );
      for (const slot of plan.slots) {
        try {
          await submitColor(plan.color, slot, "primary", siblingAnchor);
        } catch (reason) {
          failed.push(
            `${recolorColorName(plan.color)}·姿势${slot}：${reason instanceof Error ? reason.message : "提交失败"}`,
          );
        }
      }
    }
    setRetrySelection({});
    if (failed.length)
      throw new Error(`部分图片重新生成提交失败：${failed.join("；")}`);
  }
  // 某一张复色已经准确时，以它为服装依据重做同色款的其余姿势。
  async function regenerateOthersFrom(approvedSlot: number, approvedUrl: string) {
    assertRecolorModelReady("primary");
    if (!active) throw new Error("请先添加一个目标颜色");
    const slots = Array.from({ length: sources.length }, (_, index) => index + 1)
      .filter((slot) => slot !== approvedSlot);
    if (!slots.length) throw new Error("没有其他姿势需要重做");
    const generationStartedAt = new Date().toISOString();
    // 同上：重做其余姿势时也不能改动这套颜色原本的张数。
    const expectedCount = expectedColorResultCount(active);
    const nextColors = colors.map((color) =>
      color.id === active.id
        ? {
            ...color,
            status: "generating" as const,
            generationStartedAt,
            sourceCount: expectedCount,
            poseResults: Array.from({ length: expectedCount }, (_, index) =>
              index + 1 === approvedSlot
                ? approvedUrl
                : color.poseResults?.[index] || "",
            ),
          }
        : color,
    );
    setColors(nextColors);
    await saveProject({
      status: "生成中",
      stepStatuses: { ...p.stepStatuses, "4": "generating" },
      targetColors: nextColors,
    });
    const results = await Promise.allSettled(
      slots.map((slot) => submitColor(active, slot, "primary", approvedUrl)),
    );
    const failed = results.flatMap((result, index) =>
      result.status === "rejected"
        ? [
            `姿势${slots[index]}：${result.reason instanceof Error ? result.reason.message : "提交失败"}`,
          ]
        : [],
    );
    setRetrySelection({});
    if (failed.length)
      throw new Error(`部分图片重新生成提交失败：${failed.join("；")}`);
  }
  async function confirmOne(job: Job, url: string) {
    if (confirmingJobIds.includes(job.id)) return;
    setConfirmingJobIds((ids) => [...ids, job.id]);
    try {
      await post(`/api/projects/${p.id}/confirm`, {
        workflow: "recolor",
        images: [url],
      });
      setHistoryJobId("");
      // 单张确认不应等待整套质检或页面上的其他长任务结束；提交成功后
      // 立即读取服务端真值，让按钮及时切换为“已确认”。
      await refreshProject();
    } finally {
      setConfirmingJobIds((ids) => ids.filter((id) => id !== job.id));
    }
  }
  async function confirmCurrentColor(color: TargetColor) {
    const images = confirmableRecolorImagesForColor(color, historyJobs);
    if (!images.length) throw new Error("当前颜色没有新的可确认图片");
    await post(`/api/projects/${p.id}/confirm`, {
      workflow: "recolor",
      images,
    });
    setHistoryJobId("");
  }
  async function confirmAllColors() {
    const plans = colors
      .map((color) => ({
        color,
        images: confirmableRecolorImagesForColor(color, historyJobs),
      }))
      .filter((plan) => plan.images.length);
    if (!plans.length) throw new Error("所有已生成图片均已确认，或暂时没有可确认图片");
    for (const plan of plans) {
      try {
        await post(`/api/projects/${p.id}/confirm`, {
          workflow: "recolor",
          images: plan.images,
        });
      } catch (error) {
        throw new Error(
          `${normalizedColorName(plan.color) || "未命名颜色"}确认失败：${error instanceof Error ? error.message : "未知错误"}`,
        );
      }
    }
    setHistoryJobId("");
  }
  async function startBatch() {
    if (!p.recolorRound) throw new Error("请先点击“开始新一轮复色”");
    assertRecolorModelReady("primary");
    const targets = colors.filter((color) => batchColorIds.includes(color.id));
    if (!targets.length) throw new Error("请至少勾选一款需要复色的颜色");
    if (!colorsLocked)
      throw new Error(
        "请先点击“锁定颜色”，确认每款颜色名称、颜色映射和款式锁定规则后再开始复色",
      );
    if (modelBlockReason) throw new Error(modelBlockReason);
    await saveProject(draftSettings);
    const preflight = await post(`/api/projects/${p.id}/recolor-round/check`, {
      recolorRoundId: p.recolorRound.id,
      colorIds: targets.map((color) => color.id),
      expectedSources: sources,
    }) as {
      ok: boolean;
      checks: Array<{ slot: number; passed: boolean; error?: string }>;
      colorChecks: Array<{ id: string; passed: boolean; error?: string }>;
      targetColors: TargetColor[];
    };
    await refreshProject();
    if (!preflight.ok) {
      const failures = [
        ...preflight.checks.filter((check) => !check.passed).map((check) => `底图 ${check.slot}：${check.error}`),
        ...preflight.colorChecks.filter((check) => !check.passed).map((check) => check.error || "色款识别未通过"),
      ];
      throw new Error(`整批复色预检未通过，尚未提交生图。${failures.join("；")}`);
    }
    const ready = targets.map((target) => preflight.targetColors.find((color) => color.id === target.id));
    if (ready.some((color) => !color)) throw new Error("预检后色款已变化，请刷新后再提交");
    setRetrySelection({});
    setActiveId(targets[0].id);
    // 按界面色款列表顺序逐个入队，确保复色任务严格从左到右按顺序执行（单次入队仅 ~10ms）。
    const failed: string[] = [];
    for (let index = 0; index < ready.length; index += 1) {
      try {
        await enqueueColor(ready[index]!);
      } catch (reason) {
        failed.push(
          `${normalizedColorName(targets[index])}：${reason instanceof Error ? reason.message : "提交失败"}`,
        );
      }
    }
    if (failed.length)
      throw new Error(
        `部分颜色提交失败（${failed.length}/${targets.length}）：${failed.join("；")}`,
      );
    void refreshProject();
    void refreshRoundOperations();
  }
  async function retryFailedBatchColor(target: TargetColor) {
    if (!p.recolorRound) throw new Error("请先点击“开始新一轮复色”");
    assertRecolorModelReady("primary");
    if (modelBlockReason) throw new Error(modelBlockReason);
    await saveProject(draftSettings);
    const preflight = (await post(`/api/projects/${p.id}/recolor-round/check`, {
      recolorRoundId: p.recolorRound.id,
      colorIds: [target.id],
      expectedSources: sources,
    })) as {
      ok: boolean;
      checks: Array<{ slot: number; passed: boolean; error?: string }>;
      colorChecks: Array<{ id: string; passed: boolean; error?: string }>;
      targetColors: TargetColor[];
    };
    await refreshProject();
    if (!preflight.ok) {
      const failures = [
        ...preflight.checks.filter((check) => !check.passed).map((check) => `底图 ${check.slot}：${check.error}`),
        ...preflight.colorChecks.filter((check) => !check.passed).map((check) => check.error || "色款识别未通过"),
      ];
      throw new Error(`重新提交预检未通过：${failures.join("；")}`);
    }
    const readyColor = preflight.targetColors.find((c) => c.id === target.id) || target;
    await enqueueColor(readyColor);
    void refreshProject();
    void refreshRoundOperations();
  }
  const canAutoTrustAiColor = (color: TargetColor) =>
    Boolean(
      normalizedColorName(color) &&
        hasTargetColor(color) &&
        !(
          color.structureMode === "explicit_variant" &&
          !color.structureDifferences?.length
        ),
    );
  async function toggleColorLock() {
    if (!colorsLocked) {
      const selectedTargets = colors.filter((color) =>
        batchColorIds.includes(color.id),
      );
      if (!selectedTargets.length)
        throw new Error("请至少勾选一款参与本轮复色的颜色后再锁定");
      const selectedDuplicateNames = duplicateColorNames(selectedTargets);
      if (selectedDuplicateNames.size)
        throw new Error("已选色款中存在重复颜色名称，请修改后再锁定");
      if (
        selectedTargets.some(
          (color) => !normalizedColorName(color) || !hasTargetColor(color),
        )
      )
        throw new Error("请先完成每个已选色款的名称，并确认或框选该色款颜色参考");
      if (
        selectedTargets.some(
          (color) =>
            color.structureMode === "explicit_variant" &&
            !color.structureDifferences?.length,
        )
      )
        throw new Error(
          "已选色款中存在未填写明确设计差异的颜色款；没有差异时请改回“同款结构锁定”",
        );
      const selectedIdSet = new Set(selectedTargets.map((c) => c.id));
      const reviewedColors = colors.map((color) =>
        selectedIdSet.has(color.id) &&
        (canAutoAcceptPartialColorReference(color) || canAutoTrustAiColor(color))
          ? {
              ...color,
              designNeedsReview: false,
              manualReviewConfirmed: true,
              occlusionPolicy: "extend_uniform" as const,
            }
          : color,
      );
      const pendingReview = reviewedColors.filter(
        (color) =>
          selectedIdSet.has(color.id) &&
          !color.sampledStripe &&
          color.designNeedsReview &&
          !color.manualReviewConfirmed,
      );
      if (pendingReview.length)
        throw new Error(
          `以下 ${pendingReview.length} 个已选颜色款需要确认：${pendingReview
            .map(colorReferenceReviewMessage)
            .join("；")}。请在对应色卡点击“人工确认参考规则”`,
        );
    }
    const next = !colorsLocked;
    const selectedIdSet = new Set(batchColorIds);
    const savedColors = next
      ? colors.map((color) =>
          selectedIdSet.has(color.id) &&
          (canAutoAcceptPartialColorReference(color) || canAutoTrustAiColor(color))
            ? {
                ...color,
                designNeedsReview: false,
                manualReviewConfirmed: true,
                occlusionPolicy: "extend_uniform" as const,
              }
            : color,
        )
      : colors;
    setColors(savedColors);
    setColorsLocked(next);
    await saveProject({
      settings: {
        ...p.settings,
        recolor: {
          mode,
          garmentArea: area,
          protectedAreas,
          extraRequirements: extra,
          activeColorId: activeId,
          sourceMode,
          face,
          colorsLocked: next,
          withModelImage,
          excludedPoseImages,
          recolorMode,
          selectedBatchColorIds: batchColorIds,
        },
      },
      targetColors: savedColors,
    });
  }
  async function removeManual(index: number) {
    await deleteAsset("standaloneRecolorPoseImages", index);
    setManual((v) => {
      const next = [...v];
      next[index] = { status: "idle" };
      return next;
    });
  }
  async function removeColor(target = active) {
    if (
      !target ||
      !confirm(`确认删除“${target.name}”颜色套装并将对应图片移入回收站？`)
    )
      return;
    const response = await fetch(`/api/projects/${p.id}/colors/${target.id}`, {
        method: "DELETE",
      }),
      data = await response.json();
    if (!response.ok) throw new Error(data.error);
    const next = data.targetColors as TargetColor[];
    setColors(next);
    setBatchColorIds((ids) => ids.filter((id) => id !== target.id));
    setActiveId(next[0]?.id || "");
  }
  async function removeVariant(colorId: string) {
    const color = colors.find((c) => c.id === colorId);
    if (!color) return;
    await removeColor(color);
  }
  async function removeCollectionImage(color: TargetColor, url: string) {
    if (
      !confirm(
        `确认从“${normalizedColorName(color) || "未命名颜色"}”集合中删除这张图片？\n其他复色结果会保留。`,
      )
    )
      return;
    const response = await fetch(
        `/api/projects/${p.id}/colors/${color.id}/images`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        },
      ),
      data = await response.json();
    if (!response.ok) throw new Error(data.error || "删除图片失败");
    const next = data.targetColors as TargetColor[];
    setColors(next);
    if (preview?.images.includes(url)) setPreview(null);
  }
  async function checkConsistency(jobId: string) {
    await post(`/api/projects/${p.id}/consistency-check`, { jobId });
  }
  async function checkActiveColorConsistency() {
    const checkable = colorJobs
      .filter((job) => job.outputImages[0] && job.dependencyStatus !== "stale")
      .sort((a, b) => (a.slot || 0) - (b.slot || 0));
    if (!checkable.length) throw new Error("当前颜色没有可检测的复色结果");
    for (const job of checkable)
      await post(`/api/projects/${p.id}/consistency-check`, { jobId: job.id });
  }
  function closePalette() {
    paletteDrag.current = null;
    setPalettePosition(null);
    setPaletteVisible(false);
  }
  function startPaletteDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button"))
      return;
    const panel = event.currentTarget.closest<HTMLElement>(
      ".recolor-control-card",
    );
    if (!panel) return;
    const bounds = panel.getBoundingClientRect();
    paletteDrag.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - bounds.left,
      offsetY: event.clientY - bounds.top,
    };
    setPalettePosition({ left: bounds.left, top: bounds.top });
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function movePalette(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = paletteDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const panel = event.currentTarget.closest<HTMLElement>(
      ".recolor-control-card",
    );
    if (!panel) return;
    const margin = 12;
    const maxLeft = Math.max(
      margin,
      window.innerWidth - panel.offsetWidth - margin,
    );
    const maxTop = Math.max(margin, window.innerHeight - 64);
    setPalettePosition({
      left: Math.min(maxLeft, Math.max(margin, event.clientX - drag.offsetX)),
      top: Math.min(maxTop, Math.max(margin, event.clientY - drag.offsetY)),
    });
  }
  function stopPaletteDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (paletteDrag.current?.pointerId !== event.pointerId) return;
    paletteDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  const selectedBatchColors = colors.filter((color) =>
    batchColorIds.includes(color.id),
  );
  const currentJobsFor = (color: TargetColor) =>
    jobs.filter(
      (job) =>
        job.targetColorId === color.id &&
        (!color.generationStartedAt ||
          job.startedAt >= color.generationStartedAt),
    );
  const collectionItems = colors.flatMap((color) =>
    (color.poseResults || [])
      .filter(Boolean)
      .map((url, index) => ({ color, url, index })),
  );
  const collectionImages = collectionItems.map((item) => item.url);
  const colorControlPanel = (
    <section
      className={`card recolor-control-card ${paletteVisible ? "palette-open" : ""}`}
      style={
        paletteVisible && palettePosition
          ? {
              left: palettePosition.left,
              top: palettePosition.top,
              transform: "none",
            }
          : undefined
      }
    >
      <div
        className="panel-head recolor-drag-handle"
        onPointerDown={startPaletteDrag}
        onPointerMove={movePalette}
        onPointerUp={stopPaletteDrag}
        onPointerCancel={stopPaletteDrag}
        onDoubleClick={() => setPalettePosition(null)}
        title="按住并拖动可移动色板，双击回到屏幕中央"
      >
        <div>
          <h2>当前颜色调整</h2>
          <small>{activeName || "点击色块开始调整"}</small>
          {paletteVisible && (
            <span className="recolor-drag-hint">拖动此处移动 · 双击居中</span>
          )}
        </div>
        <button
          className="settings-dialog-close compact-close"
          type="button"
          aria-label="收起色板"
          onClick={closePalette}
        >
          ×
        </button>
      </div>
      {active && paletteVisible ? (
        <>
          <ColorAdjustmentPanel
            key={`${active.id}:${activeStripe?"stripe":"body"}`}
            baseHex={activeStripe ? active.stripeBaseHex || colorwaySwatchHex(active) : active.baseHex || active.hex}
            adjustment={activeStripe ? active.stripeColorAdjustment : active.colorAdjustment}
            stripeColor={activeStripe}
            disabled={busy}
            onApply={applyColorAdjustment}
          />
          <div className="recolor-structure-editor">
            <label className="field">
              款式处理
              <select
                disabled={colorsLocked}
                value={active.structureMode || "same_style"}
                onChange={(event) =>
                  run(() =>
                    updateColor({
                      structureMode: event.target
                        .value as TargetColor["structureMode"],
                      styleRelation:
                        event.target.value === "explicit_variant"
                          ? "explicit_difference"
                          : "same",
                      structureDifferenceConfidence:
                        event.target.value === "explicit_variant" ? 1 : 0,
                      designNeedsReview:
                        event.target.value === "explicit_variant" &&
                        !active.structureDifferences?.length,
                      manualReviewConfirmed:
                        event.target.value === "same_style",
                    }),
                  )
                }
              >
                <option value="same_style">同款结构锁定（默认只改颜色）</option>
                <option value="explicit_variant">参考图明确存在设计差异</option>
              </select>
            </label>
            <label className="field">
              明确设计差异
              <textarea
                disabled={
                  colorsLocked || active.structureMode !== "explicit_variant"
                }
                defaultValue={active.structureDifferences?.join("；") || ""}
                placeholder="仅填写参考图明确可见的差异，例如：包边宽度不同；扣子由2颗变3颗"
                onBlur={(event) => {
                  const differences = event.target.value
                    .split(/[；;\\n]/)
                    .map((item) => item.trim())
                    .filter(Boolean);
                  run(() =>
                    updateColor({
                      structureDifferences: differences,
                      structureDifferenceConfidence: differences.length ? 1 : 0,
                      designNeedsReview:
                        active.structureMode === "explicit_variant" &&
                        !differences.length,
                      manualReviewConfirmed: Boolean(differences.length),
                    }),
                  );
                }}
              />
              <small>留空或看不清时，系统强制沿用三姿势底图的原款结构。</small>
            </label>
          </div>
          {reference.url && (
            <details
              className="recolor-crop-details"
              onToggle={(event) => {
                if (
                  event.currentTarget.open &&
                  !active.cropRegion &&
                  !busy
                ) {
                  void run(() => autoCropColor(active.id));
                }
              }}
            >
              <summary>
                {active.cropImage
                  ? "重新框选该颜色款颜色参考"
                  : "框选该颜色款颜色参考（支持自动框选）"}
              </summary>
              <div className="notice">
                已优先展示参考区并支持自动框选；如需微调，可直接在图上重新拖拽画框。
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  marginBottom: 8,
                }}
              >
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void run(() => autoCropColor(active.id))}
                >
                  ✨ 自动框选本款
                </button>
                {colors.length > 1 && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void run(autoCropAllColors)}
                  >
                    一键自动框选全部色款
                  </button>
                )}
                {active.cropRegion && (
                  <small style={{ color: "#64748b" }}>
                    已框选，可直接拖拽微调
                  </small>
                )}
              </div>
              <ColorCropper
                src={previewUrl(cropSource, 960)}
                region={active.cropRegion}
                onChange={(region) => run(() => crop(region))}
              />
            </details>
          )}
        </>
      ) : (
        <div className="notice">
          点击识别出的色块或“调整颜色”，这里才会显示色板。
        </div>
      )}
      <details className="recolor-advanced-details">
        <summary>高级生成设置</summary>
        <div className="notice recolor-face-lock-notice">
          人物露脸状态跟随上一流程已确认图片（有脸保留脸部，无脸不补脸），此设置不可覆盖输入图。
        </div>
        <h3 className="section-label">保护区域</h3>
        <div className="protection-grid">
          {PROTECTED.filter((item) => item !== "纽扣").map((item) => (
            <label className="check-item" key={item}>
              <input
                type="checkbox"
                checked={protectedAreas.includes(item)}
                onChange={() =>
                  setProtected((value) =>
                    value.includes(item)
                      ? value.filter((current) => current !== item)
                      : [...value, item],
                  )
                }
              />
              {item}
            </label>
          ))}
        </div>
        <label className="field">
          补充要求
          <textarea
            value={extra}
            onChange={(event) => setExtra(event.target.value)}
          />
        </label>
      </details>
      <div className="model-card">
        <div className="model-row">
          <span>
            {routed
              ? route.primary.model
              : health.recolorProvider === "volcengine"
                ? "Doubao Seedream 5.0"
                : mode === "quality"
                  ? "FLUX.2 Pro"
                  : "Seedream 5.0"}
          </span>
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
        <small>
          备用模型：
          {route.fallback.configured
            ? `${route.fallback.providerName} / ${route.fallback.model}`
            : "未配置"}
        </small>
      </div>
      <div className="generate-footer">
        <button
          className="primary"
          disabled={
            busy ||
            !active ||
            !activeName ||
            activeNameDuplicate ||
            sources.length < 2 ||
            sources.length > 4 ||
            !hasTargetColor(active) ||
            !configured ||
            Boolean(!active?.sampledStripe && active?.designNeedsReview && !active.manualReviewConfirmed && !canAutoAcceptPartialColorReference(active))
          }
          title={modelBlockReason || undefined}
          onClick={() => run(() => start())}
        >
          单独重试{activeName || "当前颜色"}（
          {sources.length >= 2 ? sources.length : "3–4"}张）
        </button>
      </div>
    </section>
  );
  const RECOLOR_COLOR_STATUS_ZH: Record<TargetColor["status"], string> = {
    draft: "草稿",
    ready: "待生成",
    generating: "生成中",
    partial_success: "部分完成",
    success: "已生成",
    failed: "生成失败",
    confirmed: "已确认",
    stale: "需复核",
  };
  const batchBlockReason = !p.recolorRound
    ? "请先点击顶部「开始新一轮复色」"
    : sources.length < 2
      ? "请至少保留 2 张复色底图"
      : sources.length > 4
        ? "复色底图最多选择 4 张"
        : selectedBatchColors.length === 0
          ? "请先勾选至少 1 款参与批量生成"
          : duplicateColorNames(selectedBatchColors).size > 0
            ? "已选色款中存在重复名称，请先修改"
            : selectedBatchColors.some(
                  (color) =>
                    !normalizedColorName(color) ||
                    !hasTargetColor(color) ||
                    Boolean(
                      !color.sampledStripe &&
                        !canAutoTrustAiColor(color) &&
                        color.designNeedsReview &&
                        !color.manualReviewConfirmed,
                    ),
                )
              ? "请先确认标有「待核对」的色款"
              : !colorsLocked
                ? "请先点击「锁定配色」"
                : modelBlockReason;
  const inpaint = useInpaint({
    project: p,
    sourceStep: "recolor",
    submit: post,
  });
  return (
    <>
      <section className="card recolor-round-bar" aria-label="复色轮次">
        <div className="recolor-round-bar-left">
          <span className="recolor-step-pill">步骤 4 · 服装复色</span>
          <h2>{p.recolorRound ? `第 ${p.recolorRound.number} 轮复色` : "独立复色轮次"}</h2>
          <span className={`badge ${generatedColors > 0 ? "success" : "wait"}`}>
            {generatedColors}/{colors.length} 款已有结果
          </span>
          <span className="recolor-round-meta">
            输出 {mode === "fast" ? "1K" : mode === "standard" ? "2K" : "4K"} · 货号 {p.sku}
          </span>
        </div>
        <div className="recolor-round-bar-actions">
          <ClearAssetsButton
            disabled={busy || !hasClearableSourceAssets(p)}
            onConfirm={clearAllAssets}
          />
          <button
            type="button"
            className="primary"
            disabled={
              busy ||
              allJobs.some((job) =>
                ["queued", "uploading", "generating"].includes(job.status),
              )
            }
            onClick={() => run(beginRound)}
          >
            开始新一轮复色
          </button>
        </div>
      </section>
      <section className="card recolor-flow-card">
        <div className="recolor-source-reference-grid">
          <div className="recolor-reference-column">
            <div className="recolor-section-title">
              <div>
                <h3>颜色参考图</h3>
                <small>
                  {p.assets.colorReferenceCropImage
                    ? "已框选服装参考区"
                    : p.assets.colorReferenceImage
                      ? "多色共用参考图"
                      : "默认使用产品主图，可更换多色参考图"}
                </small>
              </div>
            </div>
            <div className="recolor-reference-upload">
              <AssetUploadCard
                label="颜色参考图"
                description={
                  p.assets.colorReferenceImage
                    ? "可框选单款或识别整张参考图"
                    : "未单独上传时自动使用产品主图"
                }
                value={reference}
                onChange={(asset) =>
                  run(() =>
                    persist(asset, "colorReferenceImage", "color-reference"),
                  )
                }
                onDelete={() =>
                  run(async () => {
                    await fetch(`/api/projects/${p.id}/colors/reference-crop`, {
                      method: "DELETE",
                    });
                    await deleteAsset("colorReferenceImage");
                    const fallback = p.assets.garmentImage;
                    setReference(
                      fallback
                        ? {
                            url: fallback,
                            name: "产品主图（自动作为颜色参考）",
                            status: "saved",
                          }
                        : { status: "idle" },
                    );
                    setReferenceSourceUrl(fallback || "");
                    setReferenceCropOpen(false);
                  })
                }
                onPreview={() =>
                  reference.url &&
                  setPreview({ images: [reference.url], index: 0 })
                }
              />
            </div>
            <div className="recolor-ref-actions">
              {referenceSourceUrl && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setReferenceCropOpen(true)}
                >
                  ▣ {p.assets.colorReferenceCropImage ? "重新框选" : "框选部位"}
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={!reference.url || analyzing || busy}
                onClick={() => run(() => analyzeReference(false, true))}
              >
                {analyzing ? "估色中…" : "▶ 自动估色"}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!reference.url || analyzing || busy}
                onClick={() => run(() => analyzeReference(true, true))}
              >
                重新分析
              </button>
            </div>
          </div>
          <div className="recolor-source-column">
            <div className="recolor-section-title">
              <div>
                <h3>复色图片（建议3–4张）</h3>
                <small>这里只显示缩略图；点击可查看大图。</small>
              </div>
              <div className="segment compact">
                <button
                  className={sourceMode === "confirmed" ? "active" : ""}
                  disabled={(p.confirmedPoseImages?.length || 0) < 2}
                  onClick={() => setSourceMode("confirmed")}
                >
                  已确认姿势
                </button>
                <button
                  className={sourceMode === "standalone" ? "active" : ""}
                  onClick={() => setSourceMode("standalone")}
                >
                  独立上传
                </button>
              </div>
            </div>
            {sourceMode === "confirmed" && p.confirmedTryonImage && (
              <label className="check-item recolor-model-include">
                <input
                  type="checkbox"
                  checked={withModelImage}
                  onChange={(event) => setWithModelImage(event.target.checked)}
                />
                同时复色商品模特图（已确认换装图）
              </label>
            )}
            {sourceMode === "confirmed" ? (
              <div className="recolor-source-gallery">
                {confirmedCandidates.map((url, index) => {
                  const isModel =
                    withModelImage &&
                    Boolean(p.confirmedTryonImage) &&
                    index === confirmedCandidates.length - 1;
                  const excluded = excludedPoseImages.includes(url);
                  const previewIndex = sources.indexOf(url);
                  return (
                    <div
                      className={`recolor-source-item${excluded ? " excluded" : ""}`}
                      key={url}
                    >
                      <button
                        className="recolor-source-tile"
                        type="button"
                        disabled={excluded}
                        onClick={() =>
                          setPreview({ images: sources, index: previewIndex })
                        }
                      >
                        <span>{excluded ? "已取消" : "复色专用"}</span>
                        <LazyThumbnail
                          src={thumbnailUrl(url, 480)}
                          alt={`模特原图${index + 1}`}
                        />
                        <small>
                          {isModel ? "商品模特图" : `姿势 ${index + 1}`} ·
                          {excluded ? " 不参与复色" : " 查看大图"}
                        </small>
                      </button>
                      <button
                        type="button"
                        className="secondary recolor-source-toggle"
                        disabled={
                          busy || (!excluded && sources.length <= 2)
                        }
                        title={
                          !excluded && sources.length <= 2
                            ? "复色至少需要保留两张图"
                            : undefined
                        }
                        onClick={() => toggleSourceImage(url)}
                      >
                        {excluded ? "恢复选择" : "取消选择"}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="recolor-upload-gallery">
                {[0, 1, 2, 3].map((index) => (
                  <AssetUploadCard
                    key={index}
                    label={`模特图 ${index + 1}${index === 3 ? "（可选）" : ""}`}
                    value={manual[index] || { status: "idle" }}
                    onChange={(asset) =>
                      run(() =>
                        persist(
                          asset,
                          "standaloneRecolorPoseImages",
                          `recolor-pose-${index + 1}`,
                          index,
                        ),
                      )
                    }
                    onDelete={() => run(() => removeManual(index))}
                    onPreview={() =>
                      manual[index]?.url &&
                      setPreview({ images: sources, index })
                    }
                  />
                ))}
              </div>
            )}
          </div>
        </div>
        {referenceCropOpen && referenceSourceUrl && (
          <div className="reference-crop-dialog-backdrop">
            <section
              className="reference-crop-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="框选颜色识别部位"
            >
              <div className="panel-head">
                <div>
                  <h2>框选需要识别的服装部位</h2>
                  <small>
                    在图片上拖动画框，避开模特、背景、文字和其他服饰。
                  </small>
                </div>
                <button
                  type="button"
                  className="settings-dialog-close compact-close"
                  onClick={() => setReferenceCropOpen(false)}
                >
                  ×
                </button>
              </div>
              <ColorCropper
                src={previewUrl(referenceSourceUrl, 960)}
                region={referenceCropDraft}
                onChange={setReferenceCropDraft}
              />
              <div className="reference-crop-actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setReferenceCropOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!referenceCropDraft || busy}
                  onClick={() => run(saveReferenceCrop)}
                >
                  保存框选并识别颜色
                </button>
              </div>
            </section>
          </div>
        )}
        {stripePickerFor && (() => {
          const picking = colors.find((color) => color.id === stripePickerFor);
          if (!picking) return null;
          const source = stripePickerSource(picking);
          if (!source) return null;
          return (
            <StripeColorPicker
              src={originalImageUrl(source)}
              colorName={recolorColorName(picking)}
              existingNames={colors
                .filter((color) => color.id !== picking.id)
                .map((color) => color.name)}
              hasStripe
              onApplyStripe={(sample) => applyPickedStripe(picking, sample)}
              onApplyBody={(sample) =>
                saveSelectedMainColor(picking.id, {
                  name: sample.name,
                  baseHex: sample.hex,
                  hex: sample.hex,
                  colorAdjustment: DEFAULT_COLOR_ADJUSTMENT,
                })
              }
              onClose={() => setStripePickerFor(null)}
            />
          );
        })()}
        {reference.url && (
          <div className="recolor-sampler-settings-grid">
            <div className="recolor-sampler-left">
              <details className="studio-disclosure recolor-clean-disclosure">
                <summary>
                  <b>🎯 实拍点图吸色（高级取色）</b>
                  <span>需要手动点图吸色时展开</span>
                </summary>
                <div className="recolor-clean-disclosure-body">
                  <ReferenceColorSampler
                    src={previewUrl(reference.url, 960)}
                    existingNames={colors
                      .filter((color) => color.id !== active?.id)
                      .map((color) => color.name)}
                    activeColorName={active ? normalizedColorName(active) : ""}
                    disabled={busy || colorsLocked}
                    extracting={analyzing}
                    autoApplyCurrent
                    onExtractAll={() => run(() => analyzeReference())}
                    onApplyCurrent={applySampledColorToCurrent}
                    onAdd={addSampledColor}
                  />
                </div>
              </details>
              <section className="card recolor-analysis-card">
                <div className="panel-head">
                  <div>
                    <h2>颜色识别与色卡管理</h2>
                    <small>
                      服装类型：{p.productType}{" "}
                      {p.profile?.attributes?.fit
                        ? `· 版型：${p.profile.attributes.fit}`
                        : ""}
                    </small>
                  </div>
                  <div className="panel-actions">
                    <button
                      type="button"
                      className="recolor-analyze-button"
                      disabled={!reference.url || analyzing || busy}
                      onClick={() => run(() => analyzeReference(false, true))}
                    >
                      {analyzing ? "正在识别…" : "▶ 自动识别整张图"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!reference.url || analyzing || busy}
                      onClick={() => run(() => analyzeReference(true, true))}
                    >
                      重新分析颜色
                    </button>
                    {colors.length > 0 && reference.url && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={colorsLocked || analyzing || busy}
                        onClick={() => run(autoCropAllColors)}
                      >
                        ✨ 自动识别条纹色
                      </button>
                    )}
                    {colors.length > 0 &&
                      (reference.url ||
                        colors.some(
                          (item) => activeIndependentReference(item) || item.cropImage,
                        )) && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            colorsLocked ||
                            analyzing ||
                            busy ||
                            !(
                              p.confirmedPoseImages?.some(Boolean) ||
                              p.assets.standaloneRecolorPoseImages?.some(Boolean)
                            )
                          }
                          title={
                            p.confirmedPoseImages?.some(Boolean) ||
                            p.assets.standaloneRecolorPoseImages?.some(Boolean)
                              ? "对比底图与各色款参考图，只识别领口、袖口、下摆、条纹等局部差异部位并开启局部改色"
                              : "请先确认三姿势底图，再识别局部差异色"
                          }
                          onClick={() => run(detectPartDifferencesBatch)}
                        >
                          {analyzing ? "正在比对局部差异…" : "🎯 智能精准复色识别"}
                        </button>
                      )}
                    <button
                      type="button"
                      className="secondary"
                      disabled={colorsLocked}
                      onClick={() => run(addColor)}
                    >
                      ＋ 手动添加颜色
                    </button>
                  </div>
                </div>
                {analysisNotice && (
                  <div className="notice">{analysisNotice}</div>
                )}
                {colors.length ? (
                  <div className="recolor-color-editor-list">
                    {colors.map((color, index) => {
                      const count = colorResultCount(color),
                        issue = count
                          ? `已收集 ${count} 张`
                          : colorSetIssue(color, duplicateNames),
                        required = expectedColorResultCount(color),
                        checked = batchColorIds.includes(color.id),
                        skuHasComplexColorway = colors.some(
                          (item) => isComplexColorway(item) || Boolean(item.sampledStripe),
                        ),
                        complexColorway =
                          isComplexColorway(color) ||
                          Boolean(color.sampledStripe) ||
                          skuHasComplexColorway,
                        sharedStripe = Boolean(color.sharedBase && stripeVariantName(color)),
                        stripeTarget = sharedStripe || Boolean(color.sampledStripe),
                        profileRegions = Object.entries(color.colorMap || {})
                          .filter(([part]) => part !== "mainBody")
                          .map(([part, value]) => `${part}=${value}`),
                        variantDesignDetails =
                          color.colorProfile?.designDifferences ||
                          color.designDetails ||
                          [],
                        variantMaterial =
                          color.colorProfile?.fabricAppearance ||
                          color.materialFeatures ||
                          "";
                      return (
                        <div
                          className={`recolor-color-editor ${color.id === activeId ? "active" : ""}`}
                          key={color.id}
                        >
                          <label className="recolor-batch-check">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setBatchColorIds((ids) =>
                                  checked
                                    ? ids.filter((id) => id !== color.id)
                                    : [...ids, color.id],
                                )
                              }
                            />
                          </label>
                          <button
                            className="recolor-swatch-input"
                            type="button"
                            disabled={colorsLocked}
                            title={stripeTarget ? "只调整当前款条纹颜色，底色保持不变" : undefined}
                            style={{
                              background: VALID_HEX.test(colorwaySwatchHex(color) || "")
                                ? colorwaySwatchHex(color)
                                : "#C8A06A",
                            }}
                            aria-label={`调整${recolorColorName(color) || `颜色${index + 1}`}`}
                            onClick={() => {
                              setActiveId(color.id);
                              setPaletteVisible(true);
                            }}
                          />
                          <div className="recolor-color-fields">
                            {stripeTarget && <b className="recolor-colorway-name">{recolorColorName(color)}</b>}
                            <label>
                              {sharedStripe ? "共同底色" : color.sampledStripe ? "衣身底色" : "基本色（主体强制）"}
                              <input
                                key={`${color.id}-name-${color.name}-${color.userConfirmedName || ""}`}
                                disabled={colorsLocked}
                                defaultValue={color.name}
                                placeholder={`颜色 ${index + 1}`}
                                onBlur={(event) =>
                                  run(() =>
                                    renameCurrentMainColor(
                                      color,
                                      event.target.value.trim(),
                                    ),
                                  )
                                }
                              />
                            </label>
                            <label>
                              {sharedStripe ? "共同底色 HEX" : color.sampledStripe ? "衣身底色 HEX" : "基本色 HEX（主体强制）"}
                              <input
                                key={`${color.id}-hex-${color.hex || ""}-${color.userConfirmedHex || ""}`}
                                disabled={colorsLocked}
                                defaultValue={color.hex || ""}
                                placeholder="#C8A06A"
                                onBlur={(event) =>
                                  run(() =>
                                    applyHexToCurrentColor(
                                      color,
                                      event.target.value,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <small className="recolor-main-color-lock">
                              {color.sampledStripe ? "点击色块可微调条纹色，其余部位保留底图原色。" : sharedStripe ? "色块代表本款条纹色；点击仅调整条纹，底色保持一致。" : "你选择的基本色优先于照片色差；参考图只补充局部配色与位置。"}
                            </small>
                            {complexColorway && (
                              <>
                                <label>
                                  {stripeTarget ? "条纹颜色" : "复杂款局部颜色"}
                                  <input
                                    key={`${color.id}-stripe-name-${color.sampledStripe?.name || color.trimColorName || ""}`}
                                    disabled={colorsLocked}
                                    defaultValue={color.sampledStripe?.name || color.trimColorName || ""}
                                    placeholder="例如：白色条纹 / 黑色包边"
                                    onBlur={(event) =>
                                      run(() =>
                                        stripeTarget ? saveStripeColor(color,{name:event.target.value,hex:colorwaySwatchHex(color),baseHex:colorwaySwatchHex(color),colorAdjustment:DEFAULT_COLOR_ADJUSTMENT}) : updateColorById(color.id, {
                                          trimColorName: event.target.value,
                                          outputName: undefined,
                                        }),
                                      )
                                    }
                                  />
                                </label>
                                <label>
                                  {stripeTarget ? "条纹颜色 HEX" : "局部颜色 HEX"}
                                  <input
                                    key={`${color.id}-stripe-hex-${color.sampledStripe?.hex || color.trimHex || ""}`}
                                    disabled={colorsLocked}
                                    defaultValue={color.sampledStripe?.hex || color.trimHex || ""}
                                    placeholder="可选"
                                    onBlur={(event) =>
                                      run(() =>
                                        stripeTarget ? saveStripeColor(color,{name:event.target.value.trim().toUpperCase()===colorwaySwatchHex(color)?color.sampledStripe?.name||color.trimColorName||"条纹色":readableColorName(event.target.value,[]),hex:event.target.value,baseHex:event.target.value,colorAdjustment:DEFAULT_COLOR_ADJUSTMENT}) : updateColorById(color.id, {
                                          trimHex:
                                            event.target.value.toUpperCase(),
                                        }),
                                      )
                                    }
                                  />
                                  <button
                                    type="button"
                                    className="stripe-pick-trigger"
                                    disabled={colorsLocked || !stripePickerSource(color)}
                                    title={
                                      stripePickerSource(color)
                                        ? "在颜色参考图上框选条纹，单独读出条纹颜色"
                                        : "请先上传颜色参考图"
                                    }
                                    onClick={() => {
                                      setActiveId(color.id);
                                      setStripePickerFor(color.id);
                                    }}
                                  >
                                    🎯 框选条纹吸色
                                  </button>
                                </label>
                              </>
                            )}
                            <label className="recolor-output-name">
                              颜色名称（仅辅助命名）
                              <input
                                key={`${color.id}-${recolorColorName(color)}`}
                                disabled={colorsLocked}
                                defaultValue={recolorColorName(color)}
                                placeholder={
                                  complexColorway
                                    ? sharedStripe ? "例如：深蓝色条纹" : "例如：黑色白条纹"
                                    : "例如：米白色"
                                }
                                onBlur={(event) =>
                                  run(() => {
                                    const outputName =
                                        event.target.value.trim(),
                                      trim = recolorGenerationTrim({
                                        ...color,
                                        outputName,
                                      });
                                    return updateColorById(color.id, {
                                      outputName,
                                      ...trim,
                                    });
                                  })
                                }
                              />
                            </label>
                          </div>
                          <div className="recolor-color-status">
                            <b>
                              {colorResultCount(color)}/{required} 张
                            </b>
                            <small>{issue}</small>
                            {color.sharedBase && (
                              <small className="recolor-semantics recolor-shared-base" title={color.sharedBase.merged ? `这款单独取到的底色是 ${color.sharedBase.originalHex}，已和其他款统一为 ${color.sharedBase.hex}` : undefined}>
                                底色：{color.name}（与其他款一致）
                                {color.sharedBase.acceptedByStripe ? " · 只需确认条纹色" : ""}
                              </small>
                            )}
                            <small
                              className={
                                color.structureMode === "explicit_variant"
                                  ? "recolor-semantics warn"
                                  : "recolor-semantics"
                              }
                            >
                              {color.structureMode === "explicit_variant"
                                ? `款式：明确差异${color.structureDifferences?.length ? `（${color.structureDifferences.slice(0, 2).join("、")}）` : "，待填写"}`
                                : "款式：同款结构锁定"}
                            </small>
                            {(() => {
                              const semantics = parseColorName(
                                recolorColorName(color),
                              );
                              return (
                                <>
                                  {semantics.parts.length > 0 && (
                                    <small className="recolor-semantics">
                                      名称辅助：
                                      {semantics.parts
                                        .map((p) => `${p.part}：${p.color}`)
                                        .join("、")}
                                    </small>
                                  )}
                                  {semantics.needsReview && (
                                    <small className="recolor-semantics warn">
                                      ⚠ 名称不参与覆盖图片，请按参考图确认
                                    </small>
                                  )}
                                </>
                              );
                            })()}
                            {color.colorRegions?.length ||
                            profileRegions.length ? (
                              <>
                                <small
                                  title={
                                    color.colorRegions?.length
                                      ? color.colorRegions
                                          .map(
                                            (region) =>
                                              `${region.part}：${region.colorName}${region.hex ? `(${region.hex})` : ""}`,
                                          )
                                          .join("、")
                                      : profileRegions.join("、")
                                  }
                                >
                                  {color.colorRegions?.length
                                    ? `部位配色：主体=${color.name}${color.hex ? `(${color.hex})` : ""}；${color.colorRegions
                                        .slice(0, 8)
                                        .map(
                                          (region) =>
                                            `${region.part}${region.colorName}`,
                                        )
                                        .join("、")}`
                                    : `当前款独立配色：主体=${color.name}${color.hex ? `(${color.hex})` : ""}；${profileRegions.slice(0, 8).join("、")}`}
                                </small>
                                <small title={variantDesignDetails.join("、")}>
                                  {variantDesignDetails.length
                                    ? `当前款设计：${variantDesignDetails.slice(0, 4).join("、")}`
                                    : "设计部位：等待识别或人工框选"}
                                </small>
                              </>
                            ) : (
                              <small>
                                统一单色款：当前只识别到主体色；未确认的细节颜色沿用原款
                              </small>
                            )}
                            {color.occlusion && color.occlusion !== "none" && (
                              <small
                                className={
                                  color.occlusionPolicy === "extend_uniform"
                                    ? "recolor-semantics"
                                    : "recolor-semantics warn"
                                }
                              >
                                {color.occlusionPolicy === "extend_uniform"
                                  ? "遮挡：沿用原款布局，可安全延展主体色"
                                  : "⚠ 遮挡：沿用原款布局，未知颜色需确认"}
                              </small>
                            )}
                            {variantMaterial && (
                              <small title={variantMaterial}>
                                当前款材质观察：{variantMaterial}
                              </small>
                            )}
                            {(usesPartRecolor(color) || Boolean(color.regionPlan?.regions?.length)) && (
                              <div className="recolor-part-mode-badge">
                                <b>
                                  🎯{" "}
                                  {color.regionPlan?.mode === "part_only" ||
                                  (usesPartRecolor(color) &&
                                    !color.partRecolor?.parts.some((item) => item.part === "body"))
                                    ? "仅改局部"
                                    : "主体+局部"}
                                  ：
                                </b>
                                <span>
                                  {(color.partRecolor?.parts || [])
                                    .slice(0, 4)
                                    .map((part) => describePartOverride(part))
                                    .join("；")}
                                </span>
                              </div>
                            )}
                            {!color.sampledStripe && color.designNeedsReview &&
                              !color.manualReviewConfirmed &&
                              !canAutoAcceptPartialColorReference(color) && (
                                <small className="recolor-semantics warn">
                                  待确认：{colorReferenceReviewMessage(color)}
                                </small>
                              )}
                          </div>
                          <div className="recolor-color-row-actions">
                            {!color.sampledStripe && color.designNeedsReview &&
                              !color.manualReviewConfirmed &&
                              !canAutoAcceptPartialColorReference(color) && (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={colorsLocked}
                                  onClick={() =>
                                    run(() => confirmReferenceRule(color))
                                  }
                                >
                                  人工确认参考规则
                                </button>
                              )}
                            {color.manualReviewConfirmed && (
                              <span className="badge success">已人工确认</span>
                            )}
                            <button
                              type="button"
                              className="secondary"
                              disabled={colorsLocked}
                              onClick={() => {
                                setActiveId(color.id);
                                setPaletteVisible(true);
                              }}
                            >
                              {complexColorway
                                ? "复杂款颜色与设计"
                                : "调整主体颜色"}
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => {
                                setActiveId(color.id);
                                setPartRecolorVisible(true);
                              }}
                            >
                              {usesPartRecolor(color) || color.regionPlan?.regions?.length
                                ? "🎯 智能精准复色"
                                : "智能精准复色"}
                            </button>
                            <button
                              type="button"
                              className="danger"
                              disabled={colorsLocked}
                              onClick={() => run(() => removeColor(color))}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="empty-state compact-empty">
                    上传颜色参考图后会自动建立色卡；也可以手动添加颜色。
                  </div>
                )}
                {duplicateNames.size > 0 && (
                  <div className="error">
                    存在重复颜色名称，请分别命名后再批量复色。
                  </div>
                )}
                <details className="studio-disclosure">
                  <summary>
                    <b>复色规则（露脸、纽扣与细节保护）</b>
                    <span>展开查看</span>
                  </summary>
                  <p>
                    复色会保持前一步图片的原始露脸状态：有脸保留脸部，无脸不补脸，也不改变原图人物样式。衣身、领口、袖口、下摆、门襟及布质装饰按各部位映射；纽扣、拉链和金属件默认保留原色材质。单款独立上传参考图时优先使用独立主参考图。
                  </p>
                </details>
                {active && (
                  <div className="recolor-active-variant-extras">
                    {(partRecolorVisible ||
                      usesPartRecolor(active) ||
                      Boolean(active.regionPlan?.regions?.length) ||
                      Boolean(active.partRecolor?.parts?.length) ||
                      Boolean(active.partRecolor?.detectedAt)) && (
                      <div className="recolor-part-editor-prominent">
                        <PartColorEditor
                          key={`${active.id}-${active.partRecolor?.detectedAt || ""}-${active.regionPlan?.regions?.length || 0}-${active.partRecolor?.enabled ? 1 : 0}-${active.partRecolor?.parts.length || 0}`}
                          projectId={p.id}
                          color={active}
                          busy={busy || colorsLocked}
                          run={run}
                          refreshProject={refreshProject}
                          canDetect={Boolean(
                            (p.confirmedPoseImages?.some(Boolean) ||
                              p.assets.standaloneRecolorPoseImages?.some(Boolean)) &&
                              (activeIndependentReference(active) ||
                                active.cropImage ||
                                active.cropRegion ||
                                reference.url),
                          )}
                          referenceImageUrl={
                            activeIndependentReference(active)?.path ||
                            active.cropImage ||
                            reference.url ||
                            undefined
                          }
                          basePoseImageUrl={
                            p.confirmedPoseImages?.find(Boolean) ||
                            p.assets.standaloneRecolorPoseImages?.find(Boolean) ||
                            undefined
                          }
                          onPreviewImage={(url) =>
                            setPreview({ images: [url], index: 0 })
                          }
                        />
                      </div>
                    )}
                    <details className="studio-disclosure">
                      <summary>
                        <b>
                          当前色款独立参考图与纽扣设置 · {activeName || active.name}
                          {!active.buttonColorChange?.enabled ? "（纽扣保持原色）" : "（已开启纽扣改色）"}
                        </b>
                        <span>展开设置</span>
                      </summary>
                      <div className="recolor-variant-extras-body">
                        <ColorVariantReferences
                          projectId={p.id}
                          colors={colors}
                          activeId={activeId}
                          busy={busy}
                          run={run}
                          refreshProject={refreshProject}
                          hasBasePose={Boolean(
                            p.confirmedPoseImages?.some(Boolean) ||
                              p.assets.standaloneRecolorPoseImages?.some(Boolean),
                          )}
                          hasSharedReference={Boolean(reference.url)}
                          onSelectColor={(id) => {
                            setHistoryJobId("");
                            setActiveId(id);
                          }}
                          onRemoveColor={removeVariant}
                          onPreview={(url) => setPreview({ images: [url], index: 0 })}
                        />
                        {!active.sampledStripe && (
                          <RecolorButtonControl
                            color={active}
                            disabled={busy || colorsLocked}
                            save={(patch) =>
                              run(() => updateColorById(active.id, patch))
                            }
                          />
                        )}
                      </div>
                    </details>
                  </div>
                )}
                <div className="recolor-batch-bar">
                  <div className="recolor-batch-summary">
                    <b>
                      已选 {selectedBatchColors.length} 款 · {sources.length} 张底图 · 预计{" "}
                      {selectedBatchColors.length *
                        (sources.length >= 2 ? sources.length : 0)}{" "}
                      张
                    </b>
                    {batchBlockReason ? (
                      <span className="recolor-batch-missing">
                        {modelBlockReason && batchBlockReason === modelBlockReason
                          ? batchBlockReason
                          : `缺少步骤：${batchBlockReason}`}
                      </span>
                    ) : (
                      <span>配色已锁定，可直接开始批量复色</span>
                    )}
                  </div>
                  <div className="recolor-batch-controls">
                    <div className="segment compact" aria-label="复色范围">
                      {RECOLOR_SCOPES.map((scope) => (
                        <button
                          key={scope.area}
                          type="button"
                          className={
                            recolorScopeAreaForDisplay(area) === scope.area
                              ? "active"
                              : ""
                          }
                          disabled={busy}
                          onClick={() => setArea(scope.area)}
                        >
                          {scope.label}
                        </button>
                      ))}
                    </div>
                    <div className="recolor-resolution">
                      <span>输出</span>
                      {[
                        ["fast", "1K"],
                        ["standard", "2K"],
                        ["quality", "4K"],
                      ].map(([key, label]) => (
                        <button
                          type="button"
                          className={mode === key ? "active" : ""}
                          key={key}
                          onClick={() => setMode(key as typeof mode)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className={`recolor-lock-button ${colorsLocked ? "locked" : ""}`}
                      disabled={busy || analyzing}
                      onClick={() => run(toggleColorLock)}
                    >
                      {colorsLocked ? "解除锁定" : "锁定配色"}
                    </button>
                    <button
                      className="primary"
                      disabled={Boolean(busy || batchBlockReason)}
                      title={batchBlockReason || undefined}
                      onClick={() => run(startBatch)}
                    >
                      开始批量复色
                    </button>
                    <GenerationControls
                      workflow="recolor"
                      jobs={jobs}
                      cancelGeneration={cancelGeneration}
                      clearWorkflowErrors={clearWorkflowErrors}
                      run={run}
                    />
                  </div>
                </div>
              </section>
            </div>
            {colorControlPanel}
          </div>
        )}
      </section>

      {active && (
        <details className="card recolor-clean-disclosure recolor-cal-disclosure">
          <summary>
            <b>
              🔬 分区保质感精细校准与放大对照 · {activeName || active.name}
            </b>
            <span>需要多部位微调、手绘蒙版或放大验布纹时展开</span>
          </summary>
          <div className="recolor-clean-disclosure-body">
            <RecolorCalibrationStudio
              project={p}
              color={active}
              selectedSlots={sources.map((_, idx) => idx + 1)}
              onProjectUpdated={() => {
                void refreshProject();
              }}
            />
          </div>
        </details>
      )}

      <div className="recolor-production-grid">
        <section className="card recolor-results-card">
          <div className="panel-head">
            <div>
              <h2>颜色任务队列</h2>
              <small>点击颜色，下方只显示该颜色的姿势 01 / 02 / 03</small>
            </div>
            <div className="panel-actions recolor-retry-toolbar">
              <button
                type="button"
                className="secondary recolor-confirm-all-colors"
                disabled={
                  busy ||
                  !colors.some(
                    (color) =>
                      confirmableRecolorImagesForColor(color, historyJobs)
                        .length > 0,
                  )
                }
                title="一次确认所有颜色中已生成、已保存且未过期的图片"
                onClick={() => run(confirmAllColors)}
              >
                统一确认所有颜色
              </button>
              <button
                type="button"
                className="secondary"
                disabled={
                  busy ||
                  !active ||
                  !colorJobs.some(
                    (job) =>
                      job.outputImages[0] && job.dependencyStatus !== "stale",
                  )
                }
                title={
                  !active ? "请先选择颜色" : "按顺序检测当前颜色的整套图片"
                }
                onClick={() => run(checkActiveColorConsistency)}
              >
                质检当前整套
              </button>
              <button
                type="button"
                className="secondary"
                disabled={
                  !active ||
                  !colorJobs.some(
                    (job) =>
                      job.status === "failed" || job.status === "interrupted",
                  )
                }
                title={!active ? "请先选择颜色" : "当前颜色没有失败图片"}
                onClick={() => {
                  if (!active) return;
                  const failedSlots = Array.from(
                    { length: expectedCount },
                    (_, index) => index + 1,
                  ).filter((slot) => {
                    const job = colorJobs.find((item) => item.slot === slot);
                    return (
                      job?.status === "failed" ||
                      job?.status === "interrupted" ||
                      job?.status === "needs_redo"
                    );
                  });
                  if (!failedSlots.length) return;
                  setRetrySelection((current) => ({
                    ...current,
                    [active.id]: [
                      ...new Set([...(current[active.id] || []), ...failedSlots]),
                    ].sort((a, b) => a - b),
                  }));
                }}
              >
                选择失败图片
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || retryTotalCount === 0}
                title={
                  !retryTotalCount
                    ? "请先勾选需要重试的单张图片（支持跨多个颜色一起勾选）"
                    : "按顺序提交所有颜色中已勾选的姿势，并自动参考同色款未重做姿势的设计与配色"
                }
                onClick={() => run(() => retrySelected())}
              >
                重试选中单张
                {retryTotalCount
                  ? retryColorCount > 1
                    ? `（共 ${retryTotalCount} 张 · ${retryColorCount} 色）`
                    : `（${retryTotalCount}）`
                  : ""}
              </button>
              <a
                className="button secondary"
                href={`/api/projects/${p.id}/download`}
              >
                下载全部 ZIP
              </a>
              <ClearResultsButton
                workflow="recolor"
                disabled={busy || !hasWorkflowResults(p, jobs, "recolor")}
                onConfirm={clearResults}
              />
            </div>
          </div>
          {colors.length > 0 ? (
            <div className="recolor-result-tabs recolor-task-queue">
              {colors.map((color) => {
                const liveJobs = currentJobsFor(color),
                  liveCount = new Set(
                    liveJobs.flatMap((job) => job.outputImages),
                  ).size,
                  done = Math.max(colorResultCount(color), liveCount),
                  required = expectedColorResultCount(color),
                  running =
                    color.status === "generating" ||
                    liveJobs.some((job) =>
                      [
                        "queued",
                        "submitting",
                        "waiting_provider",
                        "downloading",
                        "validating",
                        "saving",
                        "generating",
                      ].includes(job.status),
                    ),
                  complete = done >= required,
                  marker = complete ? "✓" : running ? "●" : "○";
                return (
                  <button
                    type="button"
                    className={`${color.id === activeId ? "active" : ""} ${complete ? "complete" : running ? "running" : "pending"}`}
                    key={color.id}
                    onClick={() => {
                      setHistoryJobId("");
                      setActiveId(color.id);
                    }}
                  >
                    <i
                      style={{
                        background: VALID_HEX.test(colorwaySwatchHex(color) || "")
                          ? colorwaySwatchHex(color)
                          : "#E8E8EE",
                      }}
                    />
                    <span>{recolorColorName(color) || "未命名颜色"}</span>
                    <small>
                      已生成 {done}/{required} · 已确认 {confirmedColorResults(color).filter(Boolean).length}/{required}
                      {retrySelection[color.id]?.length ? ` · 已选重做 ${retrySelection[color.id].length}` : ""}{" "}
                      <b aria-hidden="true">{marker}</b>
                    </small>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="empty-state compact-empty">
              请先识别或手动添加颜色任务
            </div>
          )}
          <div className="recolor-active-task-head">
            <div>
              <b>{activeName || "未选择颜色"}</b>
              <span>
                {active
                  ? `已生成 ${colorResultCount(active)}/${expectedCount} · 已确认 ${confirmedColorResults(active).filter(Boolean).length}/${expectedCount}`
                  : "从上方队列选择一个颜色"}
              </span>
            </div>
            {active && (
              <span
                className={`badge ${colorResultCount(active) >= expectedCount ? "success" : active.status === "failed" ? "failed" : "wait"}`}
              >
                {RECOLOR_COLOR_STATUS_ZH[active.status] || "待生成"}
              </span>
            )}
          </div>
          {active && (() => {
            const opState = roundOpsByColor[active.id];
            if (!opState || opState.state === "none") return null;
            if (opState.state === "active") {
              return (
                <div className="notice" role="status" style={{ marginBottom: 10 }}>
                  <b>{opState.status === "running" ? "本款后台复色执行中" : "本款后台复色已排队"}</b>：正在按顺序生成当前色款的姿势图，请稍候。
                </div>
              );
            }
            if (opState.state === "pre_submission_failed") {
              return (
                <div
                  className="notice error"
                  role="alert"
                  style={{
                    marginBottom: 10,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <b>整组提交前失败（未调用生图服务）</b>：{opState.reason}
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void run(() => retryFailedBatchColor(active))}
                  >
                    重新提交本款复色
                  </button>
                </div>
              );
            }
            if (opState.state === "submitted_or_completed" && opState.uncertainSubmission) {
              return (
                <div className="notice warning" role="alert" style={{ marginBottom: 10 }}>
                  <b>后台提交状态需核对</b>：{opState.reason}
                </div>
              );
            }
            return null;
          })()}
          {active && (
            <div className="recolor-review-guide" role="status">
              <div>
                <b>逐张人工验收</b>
                <span>
                  确认一张就保留一张；AI 判定失败但图片可用时也能确认。
                </span>
              </div>
              <strong>
                {confirmedColorResults(active).filter(Boolean).length}/
                {expectedCount} 已确认
              </strong>
              <div className="recolor-review-actions">
                <button
                  type="button"
                  className="secondary recolor-confirm-current-color"
                  disabled={
                    busy ||
                    confirmableRecolorImagesForColor(active, historyJobs)
                      .length === 0
                  }
                  title="确认当前颜色全部已生成、已保存且未过期的图片"
                  onClick={() => run(() => confirmCurrentColor(active))}
                >
                  统一确认当前颜色
                </button>
                {confirmedColorResults(active).some(Boolean) ? (
                  <a
                    className="button primary"
                    href={`/projects/${p.id}/final`}
                  >
                    查看最终结果
                  </a>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={!activeGeneratedImages.length}
                    onClick={() =>
                      setPreview({ images: activeGeneratedImages, index: 0 })
                    }
                  >
                    查看已生成图片
                  </button>
                )}
              </div>
            </div>
          )}
          {active ? (
            <div
              className={`result-grid ${expectedCount === 3 ? "three" : expectedCount === 4 ? "four" : ""}`}
            >
              {Array.from(
                { length: expectedCount },
                (_, index) => index + 1,
              ).map((slot) => {
                const showingHistory =
                    historyJob?.targetColorId === activeId &&
                    historyJob.slot === slot,
                  displayed=displayRecolorResultForSlot(active,jobs,slot),
                  job = showingHistory
                    ? historyJob
                    : displayed.job,
                  url = showingHistory
                    ? historyJob?.outputImages[0]
                    : displayed.url,
                  selected = Boolean(active && retrySelection[active.id]?.includes(slot)),
                  confirmedUrl = confirmedColorResults(active)[slot - 1],
                  currentConfirmed = Boolean(url && confirmedUrl === url),
                  previousConfirmed = Boolean(
                    confirmedUrl && !currentConfirmed,
                  ),
                  confirming = Boolean(
                    job && confirmingJobIds.includes(job.id),
                  ),
                  isCompactEmpty =
                    !url &&
                    (!job ||
                      !["queued", "generating", "failed", "interrupted", "needs_redo"].includes(
                        job.status,
                      ));
                if (isCompactEmpty) {
                  return (
                    <div
                      className="recolor-compact-empty-slot"
                      key={`${slot}:compact-empty`}
                    >
                      <div className="recolor-compact-empty-meta">
                        <b>姿势 {String(slot).padStart(2, "0")}</b>
                        <span className="badge wait">未生成</span>
                        <small>等待本色款生成或先在上方校准台预览</small>
                      </div>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || !active || !colorsLocked}
                        onClick={() => {
                          if (!active) return;
                          void run(() => retrySelected({ [active.id]: [slot] }));
                        }}
                      >
                        单张生成
                      </button>
                    </div>
                  );
                }
                return (
                  <div
                    className={`recolor-result-pair selectable ${selected ? "selected" : ""}`}
                    key={`${slot}:${job?.id || "empty"}`}
                  >
                    <div className="recolor-card-review-bar">
                      <label className="recolor-result-select">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => {
                            if (!active) return;
                            setRetrySelection((current) =>
                              toggleRetrySlotSelection(current, active.id, slot),
                            );
                          }}
                        />
                        <span>{selected ? "已选重试" : "选择重试"}</span>
                      </label>
                      <button
                        type="button"
                        className="secondary recolor-regenerate-from"
                        disabled={
                          busy ||
                          active.status === "generating" ||
                          !url ||
                          sources.length < 2
                        }
                        title={
                          !url
                            ? "当前槽位还没有可用图片"
                            : sources.length < 2
                              ? "至少需要 2 张姿势图，才能以当前图片为参考生成其余姿势"
                              : "无论生成图还是外部修改后的图片，只要有图都可以用它作为服装/配色参考重做其余姿势"
                        }
                        onClick={() =>
                          url && run(() => regenerateOthersFrom(slot, url))
                        }
                      >
                        以此张为准重做其余
                      </button>
                      <button
                        type="button"
                        className={`recolor-confirm-one ${currentConfirmed ? "confirmed" : ""}`}
                        disabled={
                          currentConfirmed ||
                          confirming ||
                          !canManuallyConfirmRecolorJob(active, job, url)
                        }
                        aria-busy={confirming || undefined}
                        title={
                          confirming
                            ? "正在确认当前单张图片"
                            : currentConfirmed
                            ? "当前图片已人工确认"
                            : previousConfirmed
                              ? "确认当前图片后，只替换这个姿势的旧确认图"
                              : !canManuallyConfirmRecolorJob(active, job, url)
                                ? "图片需已生成并保存，或仍明确保留在当前颜色结果中，才能确认"
                                : "人工确认当前单张图片"
                        }
                        onClick={() =>
                          job && url && run(() => confirmOne(job, url))
                        }
                      >
                        {currentConfirmed
                          ? "✓ 已确认"
                          : confirming
                            ? "确认中…"
                          : previousConfirmed
                            ? "替换此张"
                            : "确认此张"}
                      </button>
                    </div>
                    <ResultCard
                      job={job}
                      imageUrl={url}
                      pending={active.status === "generating"}
                      failure={active.status === "failed" ? active.generationError || "本次任务已停止，请到任务中心查看真实错误原因。" : undefined}
                      label={`${showingHistory ? "历史 · " : ""}复色后 · ${slot === modelImageSlot ? "商品模特图" : `姿势${slot}`}`}
                      onPreview={
                        url
                          ? () =>
                              setPreview({
                                images: historyItems.flatMap(
                                  (item) => item.outputImages,
                                ),
                                index: Math.max(
                                  0,
                                  historyItems
                                    .flatMap((item) => item.outputImages)
                                    .indexOf(url),
                                ),
                              })
                          : undefined
                      }
                      onRetry={() => run(() => start(slot))}
                      onFallbackRetry={
                        route.fallback.configured
                          ? () => run(() => start(slot, "fallback"))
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
                      onInpaint={
                        job ? () => inpaint.openInpaint(job) : undefined
                      }
                      correctionBusy={busy}
                    />
                    <ConsistencyCheck
                      job={job}
                      busy={busy}
                      onCheck={() => job && run(() => checkConsistency(job.id))}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="empty-state">请先识别或添加颜色</div>
          )}
          <div className="recolor-results-footer">
            <a className="button primary" href={`/projects/${p.id}/final`}>
              查看最终结果 →
            </a>
          </div>
        </section>
        <aside className="card recolor-collection-card">
          <div className="panel-head">
            <div>
              <h2>已生成复色集合</h2>
              <small>当前货号 {p.sku}</small>
            </div>
            <span
              className={`badge ${collectionItems.length ? "success" : "wait"}`}
            >
              {collectionItems.length} 张
            </span>
          </div>
          {collectionItems.length ? (
            <div className="recolor-collection-grid">
              {collectionItems.map(({ color, url, index }, collectionIndex) => (
                <article
                  className="recolor-collection-item"
                  key={`${color.id}:${url}`}
                >
                  <button
                    className="image-button"
                    type="button"
                    onClick={() =>
                      setPreview({
                        images: collectionImages,
                        index: collectionIndex,
                      })
                    }
                  >
                    <LazyThumbnail
                      src={thumbnailUrl(url, 480)}
                      alt={`${recolorColorName(color) || "未命名颜色"}姿势${index + 1}`}
                    />
                  </button>
                  <div className="recolor-collection-meta">
                    <i
                      style={{
                        background: VALID_HEX.test(colorwaySwatchHex(color) || "")
                          ? colorwaySwatchHex(color)
                          : "#E8E8EE",
                      }}
                    />
                    <div>
                      <b>{recolorColorName(color) || "未命名颜色"}</b>
                      <small>姿势 {index + 1}</small>
                    </div>
                  </div>
                  <div className="recolor-collection-actions">
                    <a href={url} download>
                      下载
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        run(() => removeCollectionImage(color, url))
                      }
                    >
                      删除
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="empty-state compact-empty">
              生成成功的复色图会自动出现在这里。
            </div>
          )}
        </aside>
      </div>
      <details
        className="card process-history recolor-process-history"
        aria-labelledby="recolor-process-history-title"
      >
        <summary className="process-history-head recolor-history-summary">
          <div>
            <h2 id="recolor-process-history-title">
              历史生成记录（{historyItems.length} 张）
            </h2>
            <small>默认折叠；展开后点击小图可完整预览并回到制作过程</small>
          </div>
          <div>
            {historyJob && (
              <button
                type="button"
                className="text-button"
                onClick={(e) => {
                  e.preventDefault();
                  setHistoryJobId("");
                }}
              >
                返回当前结果
              </button>
            )}
            <span>{historyItems.length} 张 · 展开查看</span>
          </div>
        </summary>
        {historyItems.length ? (
          <div className="process-history-grid recolor-history-grid">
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
                    title: `${job.colorName || "复色"} · 姿势 ${job.slot || 1}`,
                    actionLabel: "回到此制作过程",
                    onAction: () => {
                      if (job.targetColorId) setActiveId(job.targetColorId);
                      setHistoryJobId(job.id);
                    },
                  })
                }
                title={`完整查看 ${job.colorName || "复色"} · 姿势 ${job.slot || 1} · ${new Date(job.startedAt).toLocaleString("zh-CN")}`}
                aria-label={`完整查看复色历史生成图 ${index + 1}`}
              >
                <LazyThumbnail
                  src={thumbnailUrl(job.outputImages[0])}
                  alt={`复色历史生成图 ${index + 1}`}
                />
                <span>
                  {job.colorName || "复色"} · 姿势{job.slot || 1}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="process-history-empty">
            生成过的复色照片会保存在这里
          </div>
        )}
      </details>
      {preview && (
        <ImagePreviewDialog {...preview} onClose={() => setPreview(null)} />
      )}
      {inpaint.dialog}
    </>
  );
}
