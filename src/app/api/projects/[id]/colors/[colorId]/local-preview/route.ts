import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject } from "@/lib/db";
import { localImage, saveProductAnalysisTemporary } from "@/lib/ai/storage";
import { ensureColorVariantPlan } from "@/lib/recolor-region-plan";
import { renderLocalTexturePreservingRecolor } from "@/lib/recolor-texture-engine";
import { resolveConfirmedRecolorSources } from "@/lib/recolor-sources";

const bodySchema = z
  .object({
    poseIndex: z.number().int().min(0).max(3).optional().default(0),
  })
  .optional();

type Params = { params: Promise<{ id: string; colorId: string }> };

/**
 * 本地快速质感复色预览（不调用第三方生图 API，不扣费，<1秒生成并无损保存）：
 * 供用户在确认批量生成前预览实际分区着色和原布纹/褶皱保留效果。
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { id, colorId } = await params;
    const rawBody = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(rawBody);
    const poseIndex = parsed.success ? parsed.data?.poseIndex ?? 0 : 0;

    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const color = (project.targetColors || []).find((item) => item.id === colorId);
    if (!color) throw new Error("颜色款不存在");

    const baseCandidates = resolveConfirmedRecolorSources({
      confirmedPoseImages: project.confirmedPoseImages,
      confirmedTryonImage: project.confirmedTryonImage,
      withModelImage: project.settings.recolor?.withModelImage,
      excludedPoseImages: project.settings.recolor?.excludedPoseImages,
    });
    const standaloneCandidates = project.assets.standaloneRecolorPoseImages || [];
    const poses = baseCandidates.length ? baseCandidates : standaloneCandidates;
    const poseImage = poses[poseIndex] || poses.find(Boolean);
    if (!poseImage) {
      throw new Error("请先确认姿势底图，再生成复色预览");
    }

    const plan = ensureColorVariantPlan(color);
    const baseBuffer = await localImage(poseImage);
    const rendered = await renderLocalTexturePreservingRecolor(baseBuffer, plan);
    const previewUrl = await saveProductAnalysisTemporary(
      project.id,
      `local-recolor-preview-${colorId}-pose${poseIndex}-${Date.now()}.png`,
      rendered.pngBuffer,
    );

    return NextResponse.json({
      previewUrl,
      mode: plan.mode,
      modifiedPixelCount: rendered.modifiedPixelCount,
      width: rendered.width,
      height: rendered.height,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "本地复色预览失败" },
      { status: 400 },
    );
  }
}
