import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updateProjectWith } from "@/lib/db";
import { analyzePoseReferences } from "@/lib/ai/pose-reference-analysis";
import { PoseAnalysisBatchError } from "@/lib/pose-analysis-batch";
const schema = z.object({
  poseReferenceImages: z.array(z.string().startsWith("/api/files/")).length(3),
});
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const project = await getProject((await params).id);
    if (!project) throw new Error("商品项目不存在");
    if (!project.settings.pose) throw new Error("请先保存当前姿势设置再识别参考图");
    const { poseReferenceImages } = schema.parse(await request.json()),
      saved = project.assets.poseReferenceImages || [];
    if (poseReferenceImages.some((image) => !saved.includes(image)))
      throw new Error("姿势参考图必须先保存到当前项目");
    return NextResponse.json({
      analyses: await analyzePoseReferences(poseReferenceImages, {
        previous: project.settings.pose?.referenceAnalyses,
        onProgress: async (analyses) => {
          await updateProjectWith(project.id, (current) => {
            if (!current.settings.pose || current.productType !== project.productType ||
              poseReferenceImages.some((image) => !current.assets.poseReferenceImages?.includes(image)))
              throw new Error("识别过程中商品或参考图已更换，请重新检查当前素材");
            return { settings: { ...current.settings, pose: {
              ...current.settings.pose, referenceAnalyses: analyses,
            } } };
          });
        },
      }),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "姿势参考图识别失败",
        ...(error instanceof PoseAnalysisBatchError ? { analyses: error.analyses } : {}),
      },
      { status: 400 },
    );
  }
}
