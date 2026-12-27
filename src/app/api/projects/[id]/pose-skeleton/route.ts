import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updateProjectWith } from "@/lib/db";
import { detectPoseSkeleton, dwposeModelStatus } from "@/lib/ai/pose-skeleton-detector";
import { renderPoseMaps } from "@/lib/ai/pose-map-renderer";
import { localImage, saveOutput } from "@/lib/ai/storage";
import {
  applyManualSkeletonEdits,
  restoreOriginalSkeleton,
  type PoseDetectionRecord,
} from "@/lib/pose-skeleton";

const postSchema = z.object({
  poseReferenceImages: z.array(z.string().startsWith("/api/files/").nullable()).length(3).optional(),
  slot: z.number().int().min(1).max(3).optional(),
  force: z.boolean().optional(),
});

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update"),
    slot: z.number().int().min(1).max(3),
    keypoints: z.array(z.object({ name: z.string().min(1), x: z.number(), y: z.number() })).min(1).max(30),
  }),
  z.object({
    action: z.literal("restore"),
    slot: z.number().int().min(1).max(3),
  }),
]);

function resolveCurrentReferences(project: NonNullable<Awaited<ReturnType<typeof getProject>>>) {
  const fromLibrary =
    project.settings.pose?.referenceMode === "library"
      ? project.poseTemplateSnapshot?.poses.map((item) => item.referenceImagePath)
      : undefined;
  const raw = fromLibrary && fromLibrary.length === 3 ? fromLibrary : project.assets.poseReferenceImages || [];
  return [0, 1, 2].map((index) => raw[index] || null);
}

/** 槽位隔离：只要该槽位参考图已更换，旧骨骼缓存记录立即失效。 */
function alignSlotSkeletons(
  saved: Array<PoseDetectionRecord | null> | undefined,
  references: Array<string | null>,
): Array<PoseDetectionRecord | null> {
  return [0, 1, 2].map((index) => {
    const ref = references[index];
    const record = saved?.[index];
    if (!ref || !record || record.sourceImage !== ref) return null;
    return record;
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const project = await getProject((await params).id);
    if (!project) return NextResponse.json({ error: "商品项目不存在" }, { status: 404 });
    const references = resolveCurrentReferences(project);
    const skeletons = alignSlotSkeletons(project.settings.pose?.referenceSkeletons, references);
    return NextResponse.json({
      modelStatus: dwposeModelStatus(),
      skeletons,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取骨骼检测状态失败" },
      { status: 400 },
    );
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const project = await getProject((await params).id);
    if (!project) return NextResponse.json({ error: "商品项目不存在" }, { status: 404 });
    const body = postSchema.parse(await request.json());
    const savedRefs = resolveCurrentReferences(project);
    const allowedSet = new Set(
      [
        ...(project.assets.poseReferenceImages || []),
        ...(project.poseTemplateSnapshot?.poses.map((item) => item.referenceImagePath) || []),
      ].filter(Boolean),
    );
    const references = body.poseReferenceImages
      ? body.poseReferenceImages.map((img, idx) => img ?? savedRefs[idx])
      : savedRefs;

    for (const ref of references) {
      if (ref && !allowedSet.has(ref)) {
        return NextResponse.json({ error: "姿势参考图必须先保存到当前项目" }, { status: 400 });
      }
    }

    const nextSkeletons = alignSlotSkeletons(project.settings.pose?.referenceSkeletons, references);
    const targetIndices = body.slot ? [body.slot - 1] : [0, 1, 2];

    for (const index of targetIndices) {
      const ref = references[index];
      if (!ref) {
        nextSkeletons[index] = null;
        continue;
      }
      // 姿势01/02/03 槽位独立检测与保存，禁止交叉引用
      nextSkeletons[index] = await detectPoseSkeleton(ref, { force: body.force });
    }

    await updateProjectWith(project.id, (current) => {
      const existingPose = current.settings.pose;
      if (!existingPose) return {};
      return {
        settings: {
          ...current.settings,
          pose: {
            ...existingPose,
            referenceSkeletons: nextSkeletons,
          },
        },
      };
    });

    return NextResponse.json({
      modelStatus: dwposeModelStatus(),
      skeletons: nextSkeletons,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "真实人体骨骼检测失败" },
      { status: 400 },
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const project = await getProject((await params).id);
    if (!project) return NextResponse.json({ error: "商品项目不存在" }, { status: 404 });
    const body = patchSchema.parse(await request.json());
    const references = resolveCurrentReferences(project);
    const nextSkeletons = alignSlotSkeletons(project.settings.pose?.referenceSkeletons, references);
    const index = body.slot - 1;
    const currentRecord = nextSkeletons[index];
    if (!currentRecord || !currentRecord.primaryPerson) {
      return NextResponse.json({ error: `姿势 ${body.slot} 尚未检测骨骼，请先检测后再调整` }, { status: 400 });
    }

    const updated =
      body.action === "update"
        ? applyManualSkeletonEdits(currentRecord, body.keypoints)
        : restoreOriginalSkeleton(currentRecord);

    if (updated.primaryPerson) {
      const sourceBuffer = await localImage(updated.sourceImage);
      const { poseMapBuffer, overlayBuffer } = await renderPoseMaps(
        sourceBuffer,
        updated.primaryPerson,
        updated.width,
        updated.height,
      );
      const tag = body.action === "update" ? `${updated.cacheKey}_edited` : `${updated.cacheKey}_restored`;
      const [poseMapImage, overlayImage] = await Promise.all([
        saveOutput("_pose_skeletons", "pose-maps", `${tag}_posemap.png`, poseMapBuffer),
        saveOutput("_pose_skeletons", "pose-maps", `${tag}_overlay.jpg`, overlayBuffer),
      ]);
      updated.poseMapImage = poseMapImage;
      updated.overlayImage = overlayImage;
    }

    nextSkeletons[index] = updated;
    await updateProjectWith(project.id, (current) => {
      const existingPose = current.settings.pose;
      if (!existingPose) return {};
      return {
        settings: {
          ...current.settings,
          pose: {
            ...existingPose,
            referenceSkeletons: nextSkeletons,
          },
        },
      };
    });

    return NextResponse.json({
      modelStatus: dwposeModelStatus(),
      skeletons: nextSkeletons,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "骨骼关键点保存失败" },
      { status: 400 },
    );
  }
}
