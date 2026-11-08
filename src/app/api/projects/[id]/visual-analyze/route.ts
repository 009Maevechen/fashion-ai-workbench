import { NextResponse } from "next/server";
import { getProject, updateProjectWith, type ProductVisualRegion } from "@/lib/db";
import { detectProductVisualRegions, buildVisualRegion } from "@/lib/ai/product-visual-regions";
import { applyExplicitAbsenceRules } from "@/lib/ai/product-visual-regions-normalize";
import {
  ensureFocusedGarmentRegions,
  selectProductVisualSource,
} from "@/lib/ai/product-visual-source";
import { moveFileToTrash } from "@/lib/ai/storage";
import { PRODUCT_VISUAL_ANALYSIS_VERSION } from "@/lib/product-visual-version";
import { ZodError } from "zod";

const AUTO_ASSET_KEYS = [
  "productFrontImage",
  "productBackImage",
  "productDetailImage",
  "printCloseupImage",
  "buttonCloseupImage",
  "pocketCloseupImage",
  "necklineCloseupImage",
  "sleeveCloseupImage",
  "hemCloseupImage",
  "stitchingCloseupImage",
  "fabricTextureImage",
  "colorReferenceImage",
] as const;

export async function POST(
  _: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const id = (await params).id;
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const source = selectProductVisualSource(project.assets);
    if (!source) throw new Error("请先上传一张产品主图");
    const hasSavedFocus = Boolean(
      project.assets.garmentCropImage && source === project.assets.garmentCropImage,
    );
    // 用户明确点击“精确识别”时始终执行真实语义定位与裁片二次审核。
    // 已确认资料只能帮助模型区分目标商品，不能用固定比例框冒充领口、袖口、
    // 下摆、车线或面料。看不清的部位必须留空并说明原因。
    const modelDetected = await detectProductVisualRegions(source, project.profile?.attributes);
    let autoFocusedFront: ProductVisualRegion | undefined;
    let detected = ensureFocusedGarmentRegions(modelDetected, hasSavedFocus);
    if (!hasSavedFocus && modelDetected.focusCandidate) {
      // 商品系统图片经常把主售服装、其他色款模特图和货号拼在一起。第一轮
      // 已可靠定位到完整正面时，先在本地裁出单件主服装，再从这张聚焦图生成
      // 领口、下摆和面料等候选；不把右侧模特照或文字混入细节卡。
      autoFocusedFront = await buildVisualRegion(
        project.sku,
        source,
        modelDetected.focusCandidate,
      );
    }
    detected = applyExplicitAbsenceRules(detected, project.profile?.attributes);
    const regions: ProductVisualRegion[] = [];
    const sourceByAssetKey = new Map<string, string>();
    for (const region of detected.regions) {
      const regionAssetKey = (
        {
          frontView: "productFrontImage",
          backView: "productBackImage",
          detail: "productDetailImage",
          print: "printCloseupImage",
          buttons: "buttonCloseupImage",
          pockets: "pocketCloseupImage",
          neckline: "necklineCloseupImage",
          sleeve: "sleeveCloseupImage",
          hem: "hemCloseupImage",
          stitching: "stitchingCloseupImage",
          fabric: "fabricTextureImage",
          multiColor: "colorReferenceImage",
          modelReference: "modelReferenceImage",
        } as const
      )[region.type];
      if (!regionAssetKey || !(AUTO_ASSET_KEYS as readonly string[]).includes(regionAssetKey))
        continue;
      const existingEvidence = project.assetEvidence?.[regionAssetKey];
      const preserveHumanWork = Boolean(project.assets[regionAssetKey])
        && (!existingEvidence || existingEvidence.source === "manual" || existingEvidence.source === "manual_crop");
      if (preserveHumanWork) continue;
      const built = autoFocusedFront && region.type === "frontView"
        ? autoFocusedFront
        : await buildVisualRegion(project.sku, source, region);
      regions.push(built);
      sourceByAssetKey.set(built.assetKey, source);
    }
    const assets = { ...project.assets };
    const assetEvidence = { ...(project.assetEvidence || {}) };
    const oldAiGeneratedPaths = new Set(
      (project.productVisualAnalysis?.regions || []).flatMap((region) => [region.cropPath, region.upscalePath]),
    );
    // 重新识别时清理全部旧 AI 裁图（包括曾确认的旧版 AI 结果），否则旧的
    // 固定比例误裁图会继续占住槽位。人工上传与人工框选始终保留。
    for (const assetKey of AUTO_ASSET_KEYS) {
      const evidence = assetEvidence[assetKey];
      if (evidence?.source === "ai_crop") {
        const oldPath = assets[assetKey];
        if (typeof oldPath === "string") oldAiGeneratedPaths.add(oldPath);
        delete assets[assetKey];
        delete assetEvidence[assetKey];
      }
    }
    const now = new Date().toISOString();
    for (const region of regions) {
      const assetKey = region.assetKey;
      if (!(AUTO_ASSET_KEYS as readonly string[]).includes(assetKey as (typeof AUTO_ASSET_KEYS)[number]))
        continue;
      assets[assetKey] = region.upscalePath;
      assetEvidence[assetKey] = {
        source: "ai_crop",
        sourceImage: sourceByAssetKey.get(assetKey) || source,
        confidence: region.confidence,
        boundingBox: region.boundingBox,
        needsReview: true,
        confirmed: false,
        reason: `${region.label}：${region.reason}${region.visibleEvidence ? `；可见依据：${region.visibleEvidence}` : ""}；已通过语义裁片审核，等待用户人工确认`,
        regionId: region.id,
        createdAt: now,
      };
    }
    const updated = await updateProjectWith(id, () => ({
      assets,
      assetEvidence,
      productVisualAnalysis: {
        version: PRODUCT_VISUAL_ANALYSIS_VERSION,
        status: "completed",
        sourceImage: source,
        model: undefined,
        analyzedAt: now,
        regions,
        missing: detected.missing,
      },
      garmentDetailLock: undefined,
    }));
    const retainedPaths = new Set(Object.values(assets).flatMap((value) =>
      Array.isArray(value) ? value : typeof value === "string" ? [value] : [],
    ));
    for (const path of oldAiGeneratedPaths) {
      if (path && path.startsWith("/api/files/") && !retainedPaths.has(path))
        await moveFileToTrash(path, id).catch(() => {});
    }
    return NextResponse.json({
      project: updated,
      regions,
      missing: detected.missing,
    });
  } catch (error) {
    const message = error instanceof ZodError
      ? "AI返回的细节位置格式不完整，请重新识别；系统没有保存这次不可靠的结果。"
      : error instanceof Error ? error.message : "产品细节识别失败";
    return NextResponse.json(
      { error: message },
      { status: 400 },
    );
  }
}
