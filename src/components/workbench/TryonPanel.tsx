"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { PanelProps } from "./types";
import type {
  GarmentDetailLock,
  ProductDetailAssetKey,
  ProductType,
} from "@/lib/db";
import AssetUploadCard, { type LocalAsset } from "./AssetUploadCard";
import ImagePreviewDialog, {
  type ImagePreviewDialogProps,
} from "./ImagePreviewDialog";
import ResultCard from "./ResultCard";
import { useInpaint } from "./useInpaint";
import ConsistencyCheck from "./ConsistencyCheck";
import ClearAssetsButton from "./ClearAssetsButton";
import ClearResultsButton from "./ClearResultsButton";
import { hasClearableSourceAssets } from "@/lib/asset-cleanup";
import { hasWorkflowResults } from "@/lib/result-cleanup";
import { buildProductProtectionPrompt } from "@/lib/product-structure";
import {
  TRYON_MODE_OPTIONS,
  TRYON_PRODUCT_TYPE_OPTIONS,
  TRYON_PROTECTION_LABELS,
  TRYON_PROTECTION_OPTIONS,
} from "@/lib/tryon-options";
import { canConfirmTryonSelection } from "@/lib/tryon-confirmation";
import { useProjectDraftAutosave } from "./useProjectDraftAutosave";
import { composeTryonDetailRequirements } from "@/lib/tryon-detail-requirements";
import { GARMENT_DETAIL_NOTE_MAX_LENGTH } from "@/lib/garment-detail-note";
import { thumbnailUrl } from "@/lib/image-url";
import type { Job } from "@/lib/db";
import ColorCropper, { type CropRegion } from "./ColorCropper";
import GenerationControls from "./GenerationControls";
import LazyThumbnail from "./LazyThumbnail";
import { projectStepHref } from "@/lib/project-navigation";
import { modelAccessLabel } from "@/lib/ai/provider-model-status";
import SheinPoseSkill from "@/components/SheinPoseSkill";
import { DEFAULT_FASHN_TRYON_MODEL, fashnCreditsPerImage } from "@/lib/ai/provider-contracts";

const DETAILS =
  "保持服装领口、袖口、肩部、下摆、纽扣数量、印花位置、白色包边、面料纹理和服装长度，不得增加或删除口袋、腰带、纽扣、印花或装饰。";

const TRYON_DETAIL_ASSET_KEYS = [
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
] as const satisfies readonly ProductDetailAssetKey[];

const TRYON_DETAIL_CROP_LABELS: Record<(typeof TRYON_DETAIL_ASSET_KEYS)[number], string> = {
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

export default function TryonPanel({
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
  const saved = p.settings.tryon;
  const [garment, setGarment] = useState<LocalAsset>({
    url: p.assets.garmentImage,
    name: "已保存服装图",
    status: p.assets.garmentImage ? "saved" : "idle",
  });
  const [model, setModel] = useState<LocalAsset>({
    url: p.assets.modelReferenceImage || p.assets.modelImage,
    name: "已保存模特图",
    status:
      p.assets.modelReferenceImage || p.assets.modelImage ? "saved" : "idle",
  });
  useEffect(() => {
    const url = p.assets.modelReferenceImage || p.assets.modelImage;
    setModel(current => current.status === "uploading" ? current : {
      url,
      name: url ? "已保存模特图" : undefined,
      status: url ? "saved" : "idle",
    });
  }, [p.assets.modelImage, p.assets.modelReferenceImage]);
  const [description, setDescription] = useState(
    saved?.garmentDescription || "",
  );
  const [productType, setProductType] = useState<ProductType | "">(
    saved?.productType || p.productType || "",
  );
  const [extra, setExtra] = useState(() => {
    const value =
      saved?.extraRequirements ||
      (saved?.detailRequirements && saved.detailRequirements.length <= 800
        ? saved.detailRequirements
        : DETAILS);
    return value.length > 800 ? value.slice(0, 800) : value;
  });
  const [mode, setMode] = useState<"fast" | "standard" | "quality">(
    saved?.mode || "standard",
  );
  const [face] = useState(saved?.face ?? false);
  const [eraseOriginalGarment, setEraseOriginalGarment] = useState(
    saved?.eraseOriginalGarment ?? false,
  );
  const [faceSlots, setFaceSlots] = useState<boolean[]>(
    saved?.faces?.length ? saved.faces : [],
  );
  const [count, setCount] = useState(saved?.candidateCount || 2);
  const [selected, setSelected] = useState(
    p.confirmedTryonImage || saved?.selectedCandidateImage || "",
  );
  const [candidateSlot, setCandidateSlot] = useState(
    saved?.activeCandidateSlot || 1,
  );
  const [protectedItems, setProtected] = useState(
    saved?.protectedItems?.length
      ? saved.protectedItems
      : [
          ...new Set([
            ...TRYON_PROTECTION_LABELS,
            ...(p.profile?.protectionItems || []),
          ]),
        ],
  );
  const [preview, setPreview] = useState<
    Omit<ImagePreviewDialogProps, "onClose"> | null
  >(null);
  const [historyJobId, setHistoryJobId] = useState("");
  const [garmentCropUrl, setGarmentCropUrl] = useState(
    p.assets.garmentCropImage || "",
  );
  const [garmentCropRegion, setGarmentCropRegion] = useState<
    CropRegion | undefined
  >(p.assets.garmentCropRegion);
  const [garmentCropOpen, setGarmentCropOpen] = useState(false),
    [garmentCropDraft, setGarmentCropDraft] = useState<CropRegion | undefined>(
      p.assets.garmentCropRegion,
    );
  const [detailCropKey, setDetailCropKey] = useState<
      (typeof TRYON_DETAIL_ASSET_KEYS)[number] | null
    >(null),
    [detailCropDraft, setDetailCropDraft] = useState<CropRegion | undefined>(),
    [detailCropNote, setDetailCropNote] = useState("");
  const [detailLock, setDetailLock] = useState<GarmentDetailLock | null>(
    p.garmentDetailLock || null,
  );
  const pendingAiDetailCount = TRYON_DETAIL_ASSET_KEYS.filter((key) => {
    const evidence = p.assetEvidence?.[key];
    return Boolean(
      p.assets[key] &&
        evidence?.source === "ai_crop" &&
        !evidence.confirmed,
    );
  }).length;
  const route = modelRouting.tryon,
    routed = route.primary.source === "stored";
  const standardProvider = routed
    ? route.primary.model
    : health.tryonProvider === "custom"
      ? "自定义模型"
      : health.tryonProvider === "volcengine"
        ? "Seedream 5.0"
        : "BFL VTO";
  const configured = routed
    ? (route.primary.usable ?? route.primary.configured)
    : health.tryonProvider === "custom"
      ? health.custom
      : mode === "quality"
        ? health.fashn
        : health.tryonProvider === "volcengine"
          ? health.volcengine
          : health.bfl;
  const modelName = routed
    ? route.primary.model
    : health.tryonProvider === "custom"
      ? "自定义图像 API"
      : mode === "quality"
        ? "FASHN Try-On Max"
        : health.tryonProvider === "volcengine"
          ? "Doubao Seedream 5.0"
          : "BFL FLUX Virtual Try-On";
  const historyItems = historyJobs.filter(
    (job) =>
      job.outputImages[0] &&
      job.status !== "interrupted",
  );
  const retainedDirectInputs = (
    p.assets.standaloneRecolorPoseImages || []
  ).filter(Boolean);
  const retainedDownstreamResults = (p.confirmedRecolorImages || []).filter(
    Boolean,
  );
  const usedDirectRecolorFlow =
    historyItems.length === 0 &&
    retainedDirectInputs.length > 0 &&
    retainedDownstreamResults.length > 0;
  const allImages = [
    ...new Set(
      [
        garment.url,
        model.url,
        ...historyItems.flatMap((j) => j.outputImages),
      ].filter(Boolean),
    ),
  ] as string[];
  const structurePrompt = buildProductProtectionPrompt(
      productType || p.productType,
      p.profile,
    ),
    missing = [!garment.url && "服装产品图", !model.url && "模特参考图"].filter(
      Boolean,
    ) as string[];
  // 产品图含多件/多色且还没框选，或上次换装因此被停止：框选卡片需要高亮提醒。
  const needsGarmentCrop =
    !garmentCropUrl &&
    Boolean(garment.url) &&
    (p.status === "需要框选单件服装" || Boolean(detailLock?.hasMultipleGarments));
  const canConfirmSelected = canConfirmTryonSelection(selected, historyJobs);
  // The server is the source of truth for ownership, persistence and staleness.
  // Do not make a selected, persisted result inert merely because the client's
  // history snapshot has not caught up with the latest completed job yet.
  const canAttemptConfirmSelected = Boolean(selected);
  const selectedJob = historyJobs.find((job) =>
    job.outputImages.includes(selected),
  );
  const confirmHint = !selected
    ? "请先在上方候选图中点击「选择此结果」"
    : !selectedJob
      ? "已选中结果；点击确认后将根据已保存的任务记录进行最终校验"
      : selectedJob.status === "needs_redo"
        ? "AI 检测到服装细节可能不一致；请人工审核。若你确认可用，仍可继续"
        : selectedJob.status === "failed"
          ? "AI 主体或细节质检未通过；图片已保存，人工审核可用后仍可确认"
          : selectedJob.status === "interrupted"
            ? "该结果生成被中断，请重新生成"
            : selectedJob.status === "stale" ||
                selectedJob.dependencyStatus === "stale"
              ? "该结果已过期，请重新生成"
              : "确认后可进入三种姿势";
  const candidateTotal = Math.max(count, jobs.length, 1),
    activeCandidate = Math.min(candidateSlot, candidateTotal),
    historyJob = historyItems.find((job) => job.id === historyJobId),
    visibleJob = historyJob || jobs.find((job) => job.slot === activeCandidate),
    visibleUrl = visibleJob?.outputImages[0];
  const activeTryonJob = historyJobs.find(
      (job) =>
        job.workflow === "tryon" &&
        [
          "queued",
          "uploading",
          "submitting",
          "waiting_provider",
          "downloading",
          "validating",
          "optimizing",
          "saving",
          "generating",
        ].includes(job.phase || job.status),
    ),
    busyLabel = activeTryonJob
      ? activeTryonJob.phase === "validating"
        ? "视觉质检中…"
        : activeTryonJob.phase === "waiting_provider"
          ? "模型出图中…"
          : activeTryonJob.phase === "saving" ||
              activeTryonJob.phase === "optimizing" ||
              activeTryonJob.phase === "downloading"
            ? "结果处理中…"
            : "准备生成中…"
      : "准备识别中…";
  const draftSettings = useMemo(
    () => ({
      settings: {
        ...p.settings,
        tryon: {
          ...saved,
          mode,
          candidateCount: count,
          productType: productType || p.productType,
          garmentDescription: description,
          detailRequirements: extra,
          extraRequirements: extra,
          protectedItems,
          face,
          eraseOriginalGarment,
          faces: faceSlots.length ? faceSlots : undefined,
          selectedCandidateImage: selected || undefined,
          activeCandidateSlot: candidateSlot,
        },
      },
    }),
    [
      candidateSlot,
      count,
      description,
      extra,
      face,
      eraseOriginalGarment,
      faceSlots,
      mode,
      p.productType,
      p.settings,
      productType,
      protectedItems,
      saved,
      selected,
    ],
  );
  useProjectDraftAutosave(p.id, draftSettings);

  async function saveAsset(
    asset: LocalAsset,
    key: "garmentImage" | "modelReferenceImage",
    name: string,
    setter: (asset: LocalAsset) => void,
  ) {
    setter({ ...asset, status: "uploading" });
    try {
      const url = await persistAsset(asset.file, key, name);
      setter({ ...asset, url, file: undefined, status: "saved" });
      if (key === "garmentImage") {
        setDetailLock(null);
        setGarmentCropUrl("");
        setGarmentCropRegion(undefined);
        setGarmentCropDraft(undefined);
        await fetch(`/api/projects/${p.id}/tryon-garment-crop`, {
          method: "DELETE",
        });
      }
      return url;
    } catch (error) {
      setter({
        ...asset,
        status: "failed",
        error: error instanceof Error ? error.message : "上传失败",
      });
      throw error;
    }
  }
  async function saveModelReference(asset: LocalAsset) {
    const url = await saveAsset(asset, "modelReferenceImage", "model-reference", setModel);
    if (p.sheinPoseReference?.templateType !== "production_4") return;
    const response = await fetch(`/api/projects/${p.id}/shein-references`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "syncSlot", slotIndex: 0, imagePath: url }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "四图参考组同步失败");
    await refreshProject();
  }
  async function saveSettings() {
    if (!productType) throw new Error("请先选择服装类型");
    await saveProject({ productType, ...draftSettings });
  }
  async function clearAllAssets() {
    await clearSourceAssets();
    setGarment({ status: "idle" });
    setModel({ status: "idle" });
    setDetailLock(null);
    setPreview(null);
  }
  async function saveGarmentCrop() {
    if (!garment.url || !garmentCropDraft)
      throw new Error("请先框选完整的整套服装区域");
    const result = (await post(`/api/projects/${p.id}/tryon-garment-crop`, {
      region: garmentCropDraft,
    })) as { url: string; region: CropRegion };
    setGarmentCropUrl(result.url);
    setGarmentCropRegion(result.region);
    setGarmentCropOpen(false);
    setDetailLock(null);
  }
  async function saveDetailCrop() {
    if (!detailCropKey || !detailCropDraft)
      throw new Error("请先在产品图上框选要作为细节参考的区域");
    await post(`/api/projects/${p.id}/detail-assets`, {
      assetKey: detailCropKey,
      boundingBox: detailCropDraft,
      note: detailCropNote,
    });
    setDetailCropKey(null);
    setDetailCropDraft(undefined);
    setDetailCropNote("");
    // 细节图变了，旧的细节锁作废，下次换装会连同新特写一起重新识别。
    setDetailLock(null);
    await refreshProject();
  }
  async function draftDetailNote() {
    if (!detailCropKey || !detailCropDraft)
      throw new Error("请先在产品图上框选这一处细节，再让 AI 帮忙写要求");
    const result = (await post(`/api/projects/${p.id}/detail-note`, {
      assetKey: detailCropKey,
      boundingBox: detailCropDraft,
    })) as { note: string };
    // 只填进输入框供用户核对修改，不会自动保存。
    setDetailCropNote(result.note);
  }
  async function refreshDetailLock() {
    if (!garment.url) throw new Error("请先上传并保存服装产品图");
    const result = (await post(
      `/api/projects/${p.id}/garment-detail-lock`,
      {},
    )) as { lock: GarmentDetailLock };
    setDetailLock(result.lock);
  }
  async function clearResults() {
    await clearWorkflowResults("tryon");
    setSelected("");
    setHistoryJobId("");
    setPreview(null);
  }
  async function start(
    slot?: number,
    modelPreference: "primary" | "fallback" = "primary",
    acceptedErasedImage?: string,
  ) {
    if (!productType) throw new Error("请先选择服装类型");
    if (!garment.url || !model.url)
      throw new Error("两张图片必须保存成功后才能生成");
    await saveSettings();
    await post("/api/tryon", {
      projectId: p.id,
      productType,
      garmentImage: garmentCropUrl || garment.url,
      modelImage: model.url,
      garmentDescription: description,
      detailRequirements: composeTryonDetailRequirements(
        structurePrompt,
        `${protectedItems.join("；")}。${garmentCropUrl ? "只使用用户框选的整套服装区域" : ""}`,
        extra,
      ),
      extraRequirements: extra,
      face,
      eraseOriginalGarment,
      ...(acceptedErasedImage ? { acceptedErasedImage } : {}),
      faces: faceSlots.length ? faceSlots : undefined,
      mode,
      candidateCount: slot ? 1 : count,
      modelPreference,
      ...(slot ? { slot } : {}),
    });
  }
  // 校验没通过的暂存抹除图：用户对照原模特图自己看过之后，可以选“就用这张”，不再重新抹除（不再花钱）。
  const [stagedErase, setStagedErase] = useState<Array<{ url: string; createdAt: string }>>([]);
  useEffect(() => {
    if (!eraseOriginalGarment) {
      setStagedErase([]);
      return;
    }
    let active = true;
    void fetch(`/api/projects/${p.id}/staged-erase`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { images: [] }))
      .then((data: { images?: Array<{ url: string; createdAt: string }> }) => {
        if (active) setStagedErase(data.images || []);
      })
      .catch(() => {
        if (active) setStagedErase([]);
      });
    return () => {
      active = false;
    };
  }, [eraseOriginalGarment, p.id, p.updatedAt, p.assets.modelReferenceImage, p.assets.modelImage]);
  async function checkConsistency(jobId: string) {
    await post(`/api/projects/${p.id}/consistency-check`, { jobId });
  }
  const inpaint = useInpaint({ project: p, sourceStep: "tryon", submit: post });

  return (
    <>
      <div className="workbench-grid">
        <section className="card workbench-panel tryon-input-panel">
          <div className="panel-head">
            <h2>输入素材</h2>
            <div className="panel-actions">
              <small>选择后立即保存</small>
              <ClearAssetsButton
                disabled={busy || !hasClearableSourceAssets(p)}
                onConfirm={clearAllAssets}
              />
            </div>
          </div>
          <label className="field">
            <b>第一步：先选择服装类型</b>
            <select
              value={productType}
              onChange={(e) => setProductType(e.target.value as ProductType)}
              required
            >
              <option value="" disabled>
                请选择服装类型
              </option>
              {TRYON_PRODUCT_TYPE_OPTIONS.map((option) => (
                <option key={option.id} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <small>生成时将严格按照所选服装类目处理。</small>
          </label>
          <div className="upload-pair">
            <AssetUploadCard
              label="服装产品图"
              description="上传真实服装产品图"
              value={garment}
              onChange={(a) =>
                run(() => saveAsset(a, "garmentImage", "garment", setGarment))
              }
              onDelete={() =>
                run(async () => {
                  await deleteAsset("garmentImage");
                  setGarment({ status: "idle" });
                  setDetailLock(null);
                })
              }
              onPreview={() =>
                garment.url &&
                setPreview({
                  images: allImages,
                  index: allImages.indexOf(garment.url),
                })
              }
            />
            <AssetUploadCard
              label="模特参考图"
              description="只参考姿势、场景和背景，不参考模特服装"
              value={model}
              disabled={Boolean(p.sheinPoseReference?.slotLocks?.[0])}
              onChange={(a) => run(() => saveModelReference(a))}
              onDelete={p.sheinPoseReference?.templateType === "production_4" ? undefined : () =>
                run(async () => {
                  await deleteAsset("modelReferenceImage");
                  setModel({ status: "idle" });
                })
              }
              onPreview={() =>
                model.url &&
                setPreview({
                  images: allImages,
                  index: allImages.indexOf(model.url),
                })
              }
            />
          </div>
          <div
            className={`tryon-garment-crop-control tryon-garment-crop-start${needsGarmentCrop ? " needs-action" : ""}`}
            id="tryon-garment-crop-start"
          >
            <div className="tryon-garment-crop-text">
              <h3>框选本次服装</h3>
              <small>
                产品图含多件或多个颜色款时，只框选其中一件完整服装；换装禁止混合其他颜色款。细节特写可以在下方框选多处。
              </small>
            </div>
            <button
              type="button"
              className={garmentCropUrl ? "secondary tryon-garment-crop-button" : "primary tryon-garment-crop-button"}
              disabled={!garment.url || busy}
              title={garment.url ? undefined : "请先上传服装产品图"}
              onClick={() => {
                setGarmentCropDraft(garmentCropRegion);
                setGarmentCropOpen(true);
              }}
            >
              {garmentCropUrl ? "重新框选服装" : "开始框选服装"}
            </button>
            <div className="tryon-detail-crop-row">
              <b>框选细节特写（可多处）</b>
              <small>
                产品图里有纽扣、口袋、领口等特写小图时，在这里逐处框选；换装会把它们作为高优先级细节一起读取。已框选的会打勾，可重新框选覆盖，也可点右侧 × 取消。
              </small>
              <div className="tryon-detail-crop-chips">
                {TRYON_DETAIL_ASSET_KEYS.map((key) => {
                  const done = Boolean(p.assets[key]);
                  return (
                    <span key={key} className="tryon-detail-crop-chip">
                      <button
                        type="button"
                        className={done ? "secondary done" : "secondary"}
                        disabled={!garment.url || busy}
                        onClick={() => {
                          setDetailCropKey(key);
                          setDetailCropDraft(p.assetEvidence?.[key]?.boundingBox);
                          setDetailCropNote(p.assetEvidence?.[key]?.note || "");
                        }}
                      >
                        {done ? "✓ " : "＋ "}
                        {TRYON_DETAIL_CROP_LABELS[key]}
                      </button>
                      {done && (
                        <button
                          type="button"
                          className="secondary tryon-detail-crop-cancel"
                          aria-label={`取消${TRYON_DETAIL_CROP_LABELS[key]}框选`}
                          title="取消这处细节框选"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await deleteAsset(key);
                              // 细节图变了，旧的细节锁作废，下次换装重新识别。
                              setDetailLock(null);
                            })
                          }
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
                已锁定用户框选的单件服装；框外其他颜色款、人物、背景和文字全部忽略。
              </div>
            ) : (
              <div className={needsGarmentCrop ? "notice warning" : "notice"}>
                {needsGarmentCrop
                  ? "产品图里有多件或多个颜色款，必须先框选其中一件完整服装才能换装。"
                  : "若产品图同时有多件或多色，请先框选其中一件完整服装，排除旁边色卡与其他款；识别到仍含多件时会在提交生图前提示重新框选。"}
              </div>
            )}
          </div>
          <SheinPoseSkill
            surface="tryon"
            project={p}
            persistAsset={persistAsset}
            onProjectChanged={refreshProject}
          />
          <section
            className="tryon-garment-crop-control"
            aria-label="服装细节锁定层"
          >
            <div className="panel-head">
              <div>
                <h3>服装细节锁定层</h3>
                <small>
                  生成前会自动读取产品主图及纽扣、口袋、面料、印花、领口、袖口、下摆、车线特写，逐项锁定结构。
                </small>
                <small>
                  还原细节建议补充同一件、同一颜色款的清晰特写，并在“商品资料 → 图片素材”确认。放大模糊主图不会增加真实细节。
                </small>
              </div>
              <button
                type="button"
                className="secondary"
                disabled={!garment.url || busy}
                onClick={() => run(refreshDetailLock)}
              >
                {detailLock ? "重新识别细节锁" : "识别并锁定细节"}
              </button>
            </div>
            {pendingAiDetailCount > 0 && (
              <div className="notice warning">
                <b>{pendingAiDetailCount} 张 AI 识别细节图尚未确认。</b>{" "}
                为防止识别结果变成无效摆设，换装会在生成前停止；请逐张确认、重新框选或删除后再生成。{" "}
                <Link className="text-button" href={projectStepHref(p.id, 1)}>
                  去商品资料确认
                </Link>
              </div>
            )}
            {detailLock ? (
              <div
                className={`notice ${detailLock.status === "needs_review" ? "warning" : ""}`}
              >
                <b>
                  {detailLock.status === "locked"
                    ? "细节锁已建立"
                    : "细节锁已建立，部分项目需人工确认"}
                </b>{" "}
                · 已锁定{" "}
                {
                  Object.values(detailLock.fields).filter(
                    (field) => field.visibility === "visible" && field.confidence >= 0.7,
                  ).length
                }{" "}
                项 · 细节参考 {detailLock.detailReferences.length} 张
                {detailLock.model
                  ? ` · ${detailLock.model}`
                  : " · 人工确认资料"}
              </div>
            ) : (
              <div className="notice">
                尚未建立；点击开始换装时服务端会先自动建立，失败时不会调用生图模型。
              </div>
            )}
          </section>
          {detailCropKey && garment.url && (
            <div className="reference-crop-dialog-backdrop">
              <section
                className="reference-crop-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={`框选${TRYON_DETAIL_CROP_LABELS[detailCropKey]}`}
              >
                <div className="panel-head">
                  <div>
                    <h2>框选细节特写：{TRYON_DETAIL_CROP_LABELS[detailCropKey]}</h2>
                    <small>
                      只框住这一处真实细节（如纽扣、口袋、领口）。保存后会高清放大，并作为人工确认的细节参考。
                    </small>
                  </div>
                  <button
                    type="button"
                    className="settings-dialog-close compact-close"
                    onClick={() => {
                      setDetailCropKey(null);
                      setDetailCropDraft(undefined);
                    }}
                  >
                    ×
                  </button>
                </div>
                <ColorCropper
                  key={detailCropKey}
                  src={garment.url}
                  region={detailCropDraft}
                  onChange={setDetailCropDraft}
                  label={`产品图中的${TRYON_DETAIL_CROP_LABELS[detailCropKey]}`}
                />
                <label className="field tryon-detail-crop-note">
                  <span className="tryon-detail-crop-note-head">
                    这处的具体要求（可选）
                    <button
                      type="button"
                      className="secondary"
                      disabled={!detailCropDraft || busy}
                      title="AI 会看你框选的这一块，按真实可见的形状、数量、材质写一条草稿，你核对修改后再保存"
                      onClick={() => run(draftDetailNote)}
                    >
                      AI 帮我写
                    </button>
                  </span>
                  <textarea
                    value={detailCropNote}
                    maxLength={GARMENT_DETAIL_NOTE_MAX_LENGTH}
                    rows={2}
                    placeholder="例如：4 颗不规则凹凸金属块扣，直径约 3cm，不是光面圆扣；门襟边有一条细滚边线；没有纵向分割线"
                    onChange={(event) => setDetailCropNote(event.target.value)}
                  />
                  <small>
                    只写形状、数量、位置、材质，以及“没有什么”；颜色一律按产品主图。AI 草稿可能有误，请对照产品图核对后再保存。{detailCropNote.length}/{GARMENT_DETAIL_NOTE_MAX_LENGTH}
                  </small>
                </label>
                <div className="reference-crop-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setDetailCropKey(null);
                      setDetailCropDraft(undefined);
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!detailCropDraft || busy}
                    onClick={() => run(saveDetailCrop)}
                  >
                    保存为细节参考
                  </button>
                </div>
              </section>
            </div>
          )}
          {garmentCropOpen && garment.url && (
            <div className="reference-crop-dialog-backdrop">
              <section
                className="reference-crop-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="框选整套服装区域"
              >
                <div className="panel-head">
                  <div>
                    <h2>框选要用于换装的一件完整服装</h2>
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
                  src={garment.url}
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
          <section
            className="tryon-generation-history"
            aria-labelledby="tryon-generation-history-title"
          >
            <div className="tryon-history-head">
              <div>
                <h3 id="tryon-generation-history-title">生成历史</h3>
                <small>点击小图完整预览；可在预览窗回到该结果</small>
              </div>
              <span>{historyItems.length} 张</span>
            </div>
            {historyItems.length ? (
              <div className="tryon-history-grid">
                {historyItems.map((job, index) => {
                  const url = job.outputImages[0],
                    active = job.id === historyJobId;
                  return (
                    <button
                      type="button"
                      className={active ? "active" : ""}
                      key={job.id}
                      onClick={() =>
                        setPreview({
                          images: [url],
                          index: 0,
                          compact: true,
                          title: `换装历史 · 候选 ${job.slot || 1}`,
                          actionLabel: "回到此生成结果",
                          onAction: () => {
                            setHistoryJobId(job.id);
                            setCandidateSlot(job.slot || 1);
                          },
                        })
                      }
                      title={`完整查看 ${new Date(job.startedAt).toLocaleString("zh-CN")}`}
                      aria-label={`完整查看历史生成图 ${index + 1}`}
                    >
                      <LazyThumbnail
                        src={thumbnailUrl(url)}
                        alt={`历史生成图 ${index + 1}`}
                      />
                      <span>
                        {new Date(job.startedAt).toLocaleDateString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                        })}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="tryon-history-empty">
                生成过的换装照片会保存在这里
              </div>
            )}
          </section>
          {missing.length > 0 && (
            <div className="notice">
              开始换装前还需要保存：{missing.join("、")}。
            </div>
          )}
          <details className="studio-disclosure"><summary><b>服装描述与细节要求</b><span>编辑说明</span></summary>
          <label className="field">
            服装描述
            <textarea
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <span className="field-count">{description.length}/500</span>
          </label>
          <label className="field tryon-detail-field">
            重点细节要求
            <small>
              产品图识别出的版型、面料、纹理、领口、袖口、包边、拼接、色块和装饰会由服务端自动叠加；这里可继续补充或修正。
            </small>
            <textarea
              maxLength={800}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
            />
            <span className="field-count">{extra.length}/800</span>
          </label>
          <button className="secondary" onClick={() => run(saveSettings)}>
            保存换装设置
          </button>
          </details>
        </section>
        <section className="card workbench-panel tryon-results-panel">
          <div className="panel-head">
            <h2>换装结果（候选图）</h2>
            <div className="panel-actions">
              <div className="tryon-candidate-tabs">
                {Array.from(
                  { length: candidateTotal },
                  (_, index) => index + 1,
                ).map((slot) => (
                  <button
                    type="button"
                    className={
                      !historyJob && activeCandidate === slot ? "active" : ""
                    }
                    key={slot}
                    onClick={() => {
                      setHistoryJobId("");
                      setCandidateSlot(slot);
                    }}
                  >
                    候选{String(slot).padStart(2, "0")}
                  </button>
                ))}
              </div>
              <ClearResultsButton
                workflow="tryon"
                disabled={busy || !hasWorkflowResults(p, jobs, "tryon")}
                onConfirm={clearResults}
              />
            </div>
          </div>
          <div className="tryon-result-layout">
            {visibleJob ? (
              <div className="result-grid tryon-single-result">
                <div>
                  <ResultCard
                    busy={busy}
                    key={`tryon-result-${visibleJob.id}`}
                    job={visibleJob}
                    label={
                      historyJob
                        ? `历史生成 · 候选 ${String(visibleJob.slot || 1).padStart(2, "0")}`
                        : `候选 ${String(activeCandidate).padStart(2, "0")}`
                    }
                    selected={selected === visibleUrl}
                    onSelect={
                      visibleUrl
                        ? () => setSelected((value) => (value === visibleUrl ? "" : visibleUrl))
                        : undefined
                    }
                    onPreview={
                      visibleUrl
                        ? () =>
                            setPreview({
                              images: allImages,
                              index: allImages.indexOf(visibleUrl),
                            })
                        : undefined
                    }
                    onRetry={() =>
                      run(() => start(visibleJob.slot || activeCandidate))
                    }
                    onFallbackRetry={
                      route.fallback.configured
                        ? () =>
                            run(() =>
                              start(
                                visibleJob.slot || activeCandidate,
                                "fallback",
                              ),
                            )
                        : undefined
                    }
                    onCorrect={(request, correctionPlan) =>
                      run(() =>
                        post(`/api/jobs/${visibleJob.id}/retry`, {
                          correctionRequest: request,
                          correctionPlan,
                        }),
                      )
                    }
                    onInpaint={() => inpaint.openInpaint(visibleJob)}
                    correctionBusy={busy}
                  />
                  <ConsistencyCheck
                    job={visibleJob}
                    busy={busy}
                    onCheck={() => run(() => checkConsistency(visibleJob.id))}
                  />
                </div>
              </div>
            ) : usedDirectRecolorFlow ? (
              <div className="retained-workflow-results">
                <div className="retained-workflow-copy">
                  <span className="badge success">图片仍已保存</span>
                  <h3>这个货号使用了独立上传底图的复色流程</h3>
                  <p>
                    因此这里没有“服装换装候选”。已保留 {retainedDirectInputs.length} 张独立底图和 {retainedDownstreamResults.length} 张复色成品，返回本步骤不会删除图片。
                  </p>
                  <div className="retained-workflow-actions">
                    <Link className="button secondary" href={projectStepHref(p.id, 4)}>
                      查看复色图片
                    </Link>
                    <Link className="button primary" href={projectStepHref(p.id, 5)}>
                      查看最终结果
                    </Link>
                  </div>
                </div>
                <div className="retained-workflow-thumbnails" aria-label="已保留的独立上传底图">
                  {retainedDirectInputs.slice(0, 4).map((url, index) => (
                    <button type="button" key={url} onClick={() => setPreview({ images: retainedDirectInputs, index })} aria-label={`查看已保留底图 ${index + 1}`}>
                      <LazyThumbnail src={thumbnailUrl(url)} alt={`已保留底图 ${index + 1}`} />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="empty-state">
                <div>
                  <div className="empty-icon">◇</div>
                  <b>还没有换装候选</b>
                  <p>上传两张输入图片后即可开始换装。</p>
                </div>
              </div>
            )}
            <div className="tryon-side-column">
              <div className="tryon-settings-inline">
                <div className="panel-head">
                  <div>
                    <h3>生成设置</h3>
                    <small>真实模型状态</small>
                  </div>
                </div>
                <details className="tryon-setting-group studio-disclosure"><summary><b>生成质量</b><span>{TRYON_MODE_OPTIONS.find(option=>option.id===mode)?.label} · 展开</span></summary>
                  <h3 className="section-label">生成模式</h3>
                  <div className="mode-grid">
                    {TRYON_MODE_OPTIONS.map((option) => {
                      const sub =
                        option.id === "quality"
                          ? routed
                            ? route.primary.model
                            : health.tryonProvider === "custom"
                              ? "自定义模型"
                              : "FASHN Try-On Max"
                          : standardProvider;
                      return (
                        <button
                          key={`tryon-mode-${option.id}`}
                          className={`mode-card ${mode === option.id ? "active" : ""}`}
                          onClick={() => setMode(option.id)}
                        >
                          <b>{option.label}</b>
                          <small>{sub}</small>
                          {option.id === "quality" &&
                            !routed &&
                            health.tryonProvider !== "custom" &&
                            !health.fashn && <em>未配置</em>}
                        </button>
                      );
                    })}
                  </div>
                </details>
                <div className="tryon-setting-group">
                  <h3 className="section-label">候选数量</h3>
                  <div className="segment">
                    <button
                      className={count === 1 ? "active" : ""}
                      onClick={() => setCount(1)}
                    >
                      生成1张
                    </button>
                    <button
                      className={count === 2 ? "active" : ""}
                      onClick={() => setCount(2)}
                    >
                      生成2张
                    </button>
                  </div>
                </div>
                <div className="tryon-setting-group">
                  <h3 className="section-label">人物显示（每张候选单独设置）</h3>
                  <div className="face-slot-list">
                    {Array.from({ length: count }, (_, index) => index + 1).map(
                      (slot) => (
                        <label
                          className="check-item"
                          key={`tryon-face-${slot}`}
                        >
                          <input
                            type="checkbox"
                            checked={faceSlots[slot - 1] ?? face}
                            onChange={(event) =>
                              setFaceSlots((current) => {
                                const next = [...current];
                                next[slot - 1] = event.target.checked;
                                return next;
                              })
                            }
                          />
                          候选{slot} 露出脸部
                        </label>
                      ),
                    )}
                  </div>
                  <div className="face-slot-bulk">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setFaceSlots(Array.from({ length: count }, () => true))
                      }
                    >
                      全选露脸
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setFaceSlots(Array.from({ length: count }, () => false))
                      }
                    >
                      全选不露脸
                    </button>
                  </div>
                  <small className="setting-help">
                    露脸：允许露出并保持原模特脸部；不露脸：结果不得露出或补画脸部。每张候选可单独设置。
                  </small>
                </div>
                <div className="tryon-setting-group">
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={eraseOriginalGarment}
                      disabled={busy}
                      onChange={(event) => setEraseOriginalGarment(event.target.checked)}
                    />
                    先抹掉模特原服装再换装（试验）
                  </label>
                  <small className="setting-help">
                    换装前先把模特身上的原衣换成无设计的中性底衣，避免照抄原衣的领口、罗纹和纹理。每张新模特图会多一次生图调用，同一张图只抹一次并复用；抹除后画质、皮肤细节或人物有变化会停止并说明原因，不会退回原图。
                  </small>
                </div>
                {eraseOriginalGarment && stagedErase.length > 0 && (
                  <div className="tryon-setting-group staged-erase-card">
                    <b>抹除校验没通过的图（共 {stagedErase.length} 张）</b>
                    <small className="setting-help">
                      校验认为这些抹除图不合格，但可能是误判。请对照原模特图自己看：衣服是否变成了平滑的中性打底，人物、头发、配饰和背景是否没变。觉得可以，就点“用这张换装”，直接用它，不会再重新抹除，也不会再花一次抹除的钱。
                    </small>
                    <div className="staged-erase-grid">
                      {model.url && (
                        <figure>
                          <LazyThumbnail src={thumbnailUrl(model.url)} alt="原模特图" />
                          <figcaption>原模特图</figcaption>
                        </figure>
                      )}
                      {stagedErase.map((item, index) => (
                        <figure key={item.url}>
                          <LazyThumbnail src={thumbnailUrl(item.url)} alt={`校验未通过的抹除图 ${index + 1}`} />
                          <figcaption>
                            抹除图 {index + 1} · {new Date(item.createdAt).toLocaleString("zh-CN")}
                          </figcaption>
                          <button
                            type="button"
                            className="secondary"
                            disabled={busy || !garment.url || !model.url}
                            onClick={() => run(() => start(undefined, "primary", item.url))}
                          >
                            用这张换装
                          </button>
                        </figure>
                      ))}
                    </div>
                  </div>
                )}
                <details className="tryon-setting-group studio-disclosure"><summary><b>细节保护</b><span>{protectedItems.length} 项 · 展开</span></summary>
                  <div className="protection-grid">
                    {TRYON_PROTECTION_OPTIONS.map((option) => (
                      <label
                        className="check-item"
                        key={`tryon-protection-${option.id}`}
                      >
                        <input
                          type="checkbox"
                          checked={protectedItems.includes(option.label)}
                          onChange={() =>
                            setProtected((value) =>
                              value.includes(option.label)
                                ? value.filter((item) => item !== option.label)
                                : [...value, option.label],
                            )
                          }
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                  <details className="structure-prompt-preview">
                    <summary>查看自动组成的商品结构保护提示</summary>
                    <pre>{structurePrompt}</pre>
                  </details>
                </details>
                <details className="tryon-setting-group studio-disclosure"><summary><b>模型与费用</b><span>查看详情</span></summary>
                  <div className="model-card">
                    <div className="model-row">
                      <span>{modelName}</span>
                      <span
                        className={`badge ${configured ? "success" : "failed"}`}
                      >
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
                    {mode === "quality" &&
                      !routed &&
                      health.tryonProvider !== "custom" && (
                        <small>
                          精细模式使用 FASHN Try-On Max quality，每张候选独立生成。
                        </small>
                      )}
                  </div>
                  <div className="cost-card">
                    {routed && route.primary.providerType === "fashn"
                      ? `FASHN 预计消耗：每张 ${fashnCreditsPerImage(route.primary.model, mode)} 积分`
                      : !routed && mode === "quality" && health.tryonProvider !== "custom"
                        ? `FASHN 预计消耗：每张 ${fashnCreditsPerImage(DEFAULT_FASHN_TRYON_MODEL, mode)} 积分`
                        : "预计费用暂不可用"}
                  </div>
                </details>
                <div className="tryon-setting-group">
                  <div className="generate-footer">
                    <button
                      className="primary"
                      disabled={
                        busy ||
                        !productType ||
                        !garment.url ||
                        !model.url ||
                        !configured
                      }
                      onClick={() => run(() => start())}
                    >
                      {busy ? busyLabel : "▷ 开始换装"}
                    </button>
                    <GenerationControls
                      workflow="tryon"
                      jobs={historyJobs}
                      cancelGeneration={cancelGeneration}
                      clearWorkflowErrors={clearWorkflowErrors}
                      run={run}
                    />
                    <div className="status-line">
                      {configured
                        ? "输入与设置会保存在当前项目"
                        : health.tryonProvider === "custom"
                          ? "请到模型设置完成连接"
                          : mode === "quality"
                            ? "请到模型设置配置精细模式服务"
                            : "当前模型 API 尚未配置"}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="confirm-block">
            <button
              className="primary"
              disabled={!canAttemptConfirmSelected}
              onClick={() => run(() => confirmFlow("tryon", [selected]))}
            >
              {selectedJob && ["needs_redo", "failed"].includes(selectedJob.status)
                ? "✓ 人工审核通过并确认"
                : "✓ 确认选中的换装结果"}
            </button>
            <p className={canConfirmSelected ? "" : "confirm-hint"}>
              {confirmHint}
            </p>
          </div>
        </section>
      </div>
      {preview && (
        <ImagePreviewDialog {...preview} onClose={() => setPreview(null)} />
      )}
      {inpaint.dialog}
    </>
  );
}
