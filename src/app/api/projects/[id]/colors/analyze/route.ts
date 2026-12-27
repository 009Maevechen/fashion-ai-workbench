import { NextResponse } from "next/server";
import { getProject } from "@/lib/db";
import { analyzeGarmentColors } from "@/lib/ai/color-analysis";
import { colorAnalysisSummary } from "@/lib/color-analysis-summary";
import { localImage, saveOutput } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { colorDistance } from "@/lib/color-palette";
import { rotatedDimensions, rotateAndExtract } from "@/lib/image-limits";
import {stripeVariantName} from "@/lib/color-shared-base";
import {detectAutoColorCropRegion} from "@/lib/auto-color-crop";

type Region = { x: number; y: number; width: number; height: number };

function validVariantRegion(region?: Region) {
  return Boolean(region && region.width >= 0.05 && region.height >= 0.08 && region.width * region.height >= 0.008);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const startedAt = Date.now();
  try {
    const body = await request.json().catch(() => ({})) as { force?: boolean; wholeImage?: boolean };
    const project = await getProject((await params).id);
    if (!project) throw new Error("商品项目不存在");
    const reference =
      (!body.wholeImage && project.assets.colorReferenceCropImage) ||
      project.assets.colorReferenceImage ||
      project.assets.garmentImage;
    if (!reference) throw new Error("请先上传颜色参考图或产品主图");
    const baseStyle =
      project.confirmedPoseImages?.[0] ||
      project.confirmedTryonImage ||
      project.assets.garmentCropImage ||
      project.assets.garmentImage;
    const result = await analyzeGarmentColors(reference, baseStyle, {
      force: Boolean(body.force),
    });
    if (!result.colors.length)
      throw new Error("没有从参考图中识别到有效颜色，请更换清晰的产品平铺图");
    const source = await localImage(reference);
    const metadata = await rotatedDimensions(source);
    const allAutoCandidates = result.colors.map((c, idx) => ({
      id: `detected-${idx}`,
      name: c.name,
      hex: c.hex,
    }));
    const usedReferences=new Set<string>();
    const colors = await Promise.all(result.colors.map(async (color, index) => {
      // 同底色条纹款不能仅按衣身 HEX 匹配，否则五款会共用第一款黑条纹裁图。
      const manualReference = (project.targetColors || []).find(existing =>
        existing.manualReviewConfirmed && !usedReferences.has(existing.id) &&
        existing.cropImage && existing.hex && colorDistance(existing.hex, color.hex) < 12 &&
        stripeVariantName(existing) === stripeVariantName(color));
      if(manualReference)usedReferences.add(manualReference.id);
      if (manualReference?.cropImage) return {
        ...color,
        cropImage: manualReference.cropImage,
        cropRegion: manualReference.cropRegion,
        ...(manualReference.manualReviewConfirmed ? {
          styleRelation: manualReference.styleRelation,
          structureMode: manualReference.structureMode,
          structureDifferenceConfidence: manualReference.structureDifferenceConfidence,
          structureDifferences: manualReference.structureDifferences,
          needsReview: false,
          manualReviewConfirmed: true,
        } : {}),
      };
      let region = color.boundingBox;
      if (!validVariantRegion(region)) {
        const autoDetected = await detectAutoColorCropRegion(
          source,
          allAutoCandidates[index],
          allAutoCandidates,
        );
        region = autoDetected.region;
      }
      if (!validVariantRegion(region)) return color;
      const padding = 0.012;
      const x = Math.max(0, region!.x - padding);
      const y = Math.max(0, region!.y - padding);
      const right = Math.min(1, region!.x + region!.width + padding);
      const bottom = Math.min(1, region!.y + region!.height + padding);
      const cropRegion = { x, y, width: right - x, height: bottom - y };
      const left = Math.max(0, Math.floor(cropRegion.x * metadata.width));
      const top = Math.max(0, Math.floor(cropRegion.y * metadata.height));
      const width = Math.min(metadata.width - left, Math.max(10, Math.ceil(cropRegion.width * metadata.width)));
      const height = Math.min(metadata.height - top, Math.max(10, Math.ceil(cropRegion.height * metadata.height)));
      const buffer = await rotateAndExtract(source, { left, top, width, height }, 95);
      const cropImage = await saveOutput(project.sku, "source/colors", `${safeSegment(color.name || `variant-${index + 1}`)}-color-reference-${crypto.randomUUID()}.jpg`, buffer);
      // cropRegion 与前端 ColorCropper 显示的 reference（优先 colorReferenceCropImage）保持同一坐标系
      return { ...color, cropImage, cropRegion };
    }));
    const missingDesignReferences = colors.filter(color => !("cropImage" in color && color.cropImage)).length;
    const needsReview = result.needsReview || missingDesignReferences > 0;
    const reviewReason = missingDesignReferences > 0 ? `${missingDesignReferences} 个颜色款未可靠定位，请手动框选整件服装` : result.reviewReason;
    const analysisDurationMs = Date.now() - startedAt;
    // 不再向界面提供“置信度”百分比：它不是识别正确的概率。界面显示的是下面这些可以核对的事实。
    const { confidence: _unusedConfidence, ...rest } = result;
    void _unusedConfidence;
    return NextResponse.json({
      ...rest,
      colors,
      needsReview,
      reviewReason,
      analyzedAt: new Date().toISOString(),
      analysisDurationMs,
      summary: colorAnalysisSummary({
        source: result.analysisSource || "vision",
        total: colors.length,
        located: colors.length - missingDesignReferences,
        needsReview: colors.filter(color => color.needsReview).length,
        failureReason: result.failureReason,
        durationMs: result.analysisSource === "cache" ? undefined : analysisDurationMs,
        // “未定位 N 个”已由 summary 自己说明，这里只带入模型给出的其他原因，避免重复。
        reviewReason: missingDesignReferences > 0 || result.countCheck?.problem ? undefined : result.reviewReason,
        countCheck: result.countCheck,
      }),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "颜色分析失败" },
      { status: 400 },
    );
  }
}
