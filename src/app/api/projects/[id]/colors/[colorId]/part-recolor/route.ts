import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updateProjectWith } from "@/lib/db";
import { detectPartColorDifferences } from "@/lib/part-recolor-detect";
import { normalizePartOverrides } from "@/lib/part-recolor";
import { activeIndependentReference } from "@/lib/recolor-reference-source";

const saveSchema = z.object({
  enabled: z.boolean(),
  parts: z.array(z.unknown()).max(12),
});

type Params = { params: Promise<{ id: string; colorId: string }> };

// 识别：对比三姿势底图和该颜色款的参考图，保存找到的差异部位。会调用一次看图模型。
export async function POST(_: Request, { params }: Params) {
  try {
    const { id, colorId } = await params;
    const project = await getProject(id);
    if (!project) throw new Error("项目不存在");
    const color = (project.targetColors || []).find((item) => item.id === colorId);
    if (!color) throw new Error("颜色款不存在");
    const reference = activeIndependentReference(color);
    if (!reference) throw new Error("请先为该颜色款上传参考图，再识别不同的部位");
    const baseImage = project.confirmedPoseImages?.find(Boolean)
      || project.assets.standaloneRecolorPoseImages?.find(Boolean);
    if (!baseImage) throw new Error("请先确认三姿势底图，再识别不同的部位");
    const result = await detectPartColorDifferences({ baseImage, colorReferenceImage: reference.path });
    const saved = await updateProjectWith(id, (current) => ({
      targetColors: (current.targetColors || []).map((item) =>
        item.id === colorId
          ? {
              ...item,
              partRecolor: {
                // 识别只填入结果，是否按“只改这些部位”生成由用户确认后打开。
                enabled: item.partRecolor?.enabled ?? false,
                parts: result.parts,
                detectedAt: new Date().toISOString(),
              },
            }
          : item,
      ),
    }));
    const updated = (saved.targetColors || []).find((item) => item.id === colorId);
    return NextResponse.json({
      partRecolor: updated?.partRecolor,
      unchanged: result.unchanged,
      notes: [
        ...result.notes,
        ...(result.sameGarment ? [] : ["参考图的款式结构与底图可能不同，局部换色只改颜色，不会改结构，请核对识别结果"]),
        ...(result.parts.length ? [] : ["没有发现颜色不同的部位；如果你确定有，可以手动添加"]),
      ],
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "识别不同部位失败" },
      { status: 400 },
    );
  }
}

// 保存：用户编辑后的部位颜色和“只改这些部位”开关。不调用模型。
export async function PUT(request: Request, { params }: Params) {
  try {
    const { id, colorId } = await params;
    const input = saveSchema.parse(await request.json());
    const parts = normalizePartOverrides(input.parts);
    if (input.enabled && !parts.length) throw new Error("请至少添加一个要换色的部位，再开启局部换色");
    const saved = await updateProjectWith(id, (current) => {
      if (!(current.targetColors || []).some((item) => item.id === colorId)) throw new Error("颜色款不存在");
      return {
        targetColors: (current.targetColors || []).map((item) =>
          item.id === colorId
            ? { ...item, partRecolor: { enabled: input.enabled, parts, detectedAt: item.partRecolor?.detectedAt } }
            : item,
        ),
      };
    });
    return NextResponse.json({ partRecolor: (saved.targetColors || []).find((item) => item.id === colorId)?.partRecolor });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "保存局部换色失败" },
      { status: 400 },
    );
  }
}
