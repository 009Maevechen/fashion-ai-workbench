import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject } from "@/lib/db";
import { localImage } from "@/lib/ai/storage";
import { resolvePartComparisonTarget } from "@/lib/part-recolor-source";
import { samplePointFromOriginalImage } from "@/lib/recolor-pixel-sampler";
import { readableColorName } from "@/lib/color-palette";

const bodySchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

type Params = { params: Promise<{ id: string; colorId: string }> };

/**
 * 点击实拍参考图上的任意坐标，直接从原始图像素（ICC->sRGB，无白平衡污染）吸取真实 HEX 与 Lab。
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { id, colorId } = await params;
    const { x, y } = bodySchema.parse(await request.json());
    const project = await getProject(id);
    if (!project) throw new Error("商品项目不存在");
    const color = (project.targetColors || []).find((item) => item.id === colorId);
    if (!color) throw new Error("颜色款不存在");
    const target = resolvePartComparisonTarget(project, color);
    const buf = await localImage(target.colorReferenceImage);
    const sampled = await samplePointFromOriginalImage(
      buf,
      { x, y },
      target.cropRegion,
    );
    return NextResponse.json({
      ...sampled,
      colorName: readableColorName(sampled.hex),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "原图吸色失败" },
      { status: 400 },
    );
  }
}
