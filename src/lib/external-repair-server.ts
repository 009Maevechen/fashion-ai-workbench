import "server-only";
import {
  getJob,
  getProject,
  listJobs,
  patchJob,
  updateProject,
  type ExternalRepairTask,
  type Job,
  type Project,
} from "./db";
import { activeIndependentReference } from "./recolor-reference-source";
import {
  collectProjectProductCloseups,
  type ExternalRepairMaterialAsset,
} from "./external-repair";
import { storedOutputExists } from "./ai/storage";
import { repairCompletedStuckJobs } from "./recovery";
import { resultWorkflow } from "./tryon-confirmation";
import {
  confirmedRecolorImagesFor,
  mergeConfirmedColorResults,
} from "./recolor-collection";

export async function buildTaskMaterials(
  task: ExternalRepairTask,
  project?: Project | null,
): Promise<ExternalRepairMaterialAsset[]> {
  const materials: ExternalRepairMaterialAsset[] = [
    {
      key: "clean_base",
      label: "干净原图（无标注，已统一方向）",
      url: task.cleanBaseUrl,
      kind: "clean_base",
    },
    {
      key: "annotated_preview",
      label: "标注预览图（红色标出返修区域）",
      url: task.annotatedPreviewUrl,
      kind: "annotated_preview",
    },
    {
      key: "mask",
      label: "纯蒙版 PNG（与原图同像素尺寸）",
      url: task.maskUrl,
      kind: "mask",
    },
  ];
  const resolvedProject = project || (await getProject(task.projectId));
  const sourceJob = task.sourceImageId ? await getJob(task.sourceImageId) : undefined;
  const seenUrls = new Set<string>([
    task.cleanBaseUrl,
    task.annotatedPreviewUrl,
    task.maskUrl,
  ]);
  const pushOptional = async (key: string, label: string, url?: string) => {
    if (!url || !url.startsWith("/api/files/") || seenUrls.has(url)) return;
    if (await storedOutputExists(url)) {
      seenUrls.add(url);
      materials.push({ key, label, url, kind: "product_closeup" });
    }
  };

  if (resolvedProject) {
    // 1. 复色任务返修：优先带入当前色款参考图（独立图/裁图）与复色前原姿势底图（条纹间距、版型与纽扣依据）
    if (sourceJob?.workflow === "recolor") {
      const targetColor = (resolvedProject.targetColors || []).find(
        (c) => c.id === sourceJob.targetColorId,
      );
      const independentRef = targetColor ? activeIndependentReference(targetColor)?.path : undefined;
      await pushOptional(
        "recolor_color_ref",
        "当前色款参考图（配色与条纹依据）",
        independentRef || targetColor?.cropImage,
      );
      await pushOptional(
        "recolor_base_pose",
        "原姿势底图（版型、条纹间距与纽扣依据）",
        sourceJob.sourceModelImage,
      );
    }
    // 2. 姿势任务返修：带入已确认换装图作为服装设计参考
    if (sourceJob?.workflow === "pose") {
      await pushOptional(
        "confirmed_tryon_ref",
        "已确认换装图（服装设计参考）",
        resolvedProject.confirmedTryonImage,
      );
    }
    // 3. 项目级颜色参考图与商品服装参考图
    if (resolvedProject.assets) {
      await pushOptional(
        "colorReferenceCropImage",
        "颜色参考图（多色实拍参考）",
        resolvedProject.assets.colorReferenceCropImage ||
          resolvedProject.assets.colorReferenceImage,
      );
      await pushOptional(
        "garmentCropImage",
        "商品服装参考图（款式与细节依据）",
        resolvedProject.assets.garmentCropImage ||
          resolvedProject.assets.garmentImage,
      );
      const closeups = collectProjectProductCloseups(
        resolvedProject.assets as Record<string, unknown>,
      );
      for (const item of closeups) {
        await pushOptional(item.key, item.label, item.url);
      }
    }
  }
  return materials;
}

async function reconcileActiveSlotJobs(
  jobs: Job[],
  predicate: (job: Job) => boolean,
  savedJobId?: string,
) {
  for (const item of jobs) {
    if (savedJobId && item.id === savedJobId) continue;
    if (item.status !== "generating" && item.status !== "queued") continue;
    if (!predicate(item)) continue;

    const cloned: Job = { ...item, outputImages: [...item.outputImages] };
    if (repairCompletedStuckJobs([cloned]) > 0) {
      await patchJob(item.id, {
        status: cloned.status,
        requestStatus: cloned.requestStatus,
        phase: cloned.phase,
        qcStatus: cloned.qcStatus,
        finishedAt: cloned.finishedAt,
      });
      continue;
    }

    if (item.phase === "qc_queued" && item.outputImages.length > 0) {
      await patchJob(item.id, {
        status: "stale",
        requestStatus: "stale",
        phase: "success",
        dependencyStatus: "stale",
      });
    }
  }
}

/**
 * 可选将外部返修合格版本同步设为当前步骤的确认图；
 * 原图与历史版本 Job 及磁盘文件均完整保留。
 */
export async function applyExternalRepairToConfirmedSlot(input: {
  project: Project;
  sourceJob: Job;
  sourceUrl: string;
  savedUrl: string;
  savedJobId?: string;
}): Promise<Project> {
  const { project, sourceJob, sourceUrl, savedUrl, savedJobId } = input;
  const sourceStep = resultWorkflow(sourceJob);
  const allJobs = await listJobs({ projectId: project.id });

  if (sourceStep === "tryon") {
    await reconcileActiveSlotJobs(
      allJobs,
      (item) => resultWorkflow(item) === "tryon",
      savedJobId,
    );
    for (const item of allJobs) {
      if (
        ["pose", "recolor"].includes(item.workflow) &&
        !["failed", "stale"].includes(item.status)
      ) {
        await patchJob(item.id, { status: "stale", dependencyStatus: "stale" });
      }
    }
    return updateProject(project.id, {
      confirmedTryonImage: savedUrl,
      status: "需要重新审核",
      dependencyStatus: "needs_review",
      stepStatuses: {
        ...project.stepStatuses,
        "2": "confirmed",
        "3": "stale",
        "4": "stale",
        "5": "stale",
      },
    });
  }

  if (sourceStep === "pose") {
    const images = [...(project.confirmedPoseImages || [])];
    const sourceIndex = images.indexOf(sourceUrl);
    const index =
      sourceIndex >= 0 ? sourceIndex : Math.max(0, (sourceJob.slot || 1) - 1);
    images[index] = savedUrl;
    await reconcileActiveSlotJobs(
      allJobs,
      (item) =>
        resultWorkflow(item) === "pose" && (item.slot || 1) === index + 1,
      savedJobId,
    );
    for (const item of allJobs) {
      if (
        item.workflow === "recolor" &&
        !["failed", "stale"].includes(item.status)
      ) {
        await patchJob(item.id, { status: "stale", dependencyStatus: "stale" });
      }
    }
    const colors = (project.targetColors || []).map((color) =>
      color.poseResults?.length ? { ...color, status: "stale" as const } : color,
    );
    return updateProject(project.id, {
      confirmedPoseImages: images,
      targetColors: colors,
      status: "需要重新审核",
      dependencyStatus: "needs_review",
      stepStatuses: {
        ...project.stepStatuses,
        "3": "confirmed",
        "4": "stale",
        "5": "stale",
      },
    });
  }

  if (sourceStep === "recolor") {
    const color = (project.targetColors || []).find(
      (item) => item.id === sourceJob.targetColorId,
    );
    if (!color) return project;
    const slot = sourceJob.slot || 1;
    await reconcileActiveSlotJobs(
      allJobs,
      (item) =>
        resultWorkflow(item) === "recolor" &&
        item.targetColorId === color.id &&
        (item.slot || 1) === slot,
      savedJobId,
    );
    const confirmedPoseResults = mergeConfirmedColorResults(color, [
      { slot, url: savedUrl },
    ]);
    const expected = color.sourceCount || Math.max(3, slot);
    const poseResults = Array.from(
      { length: expected },
      (_, index) => color.poseResults?.[index] || "",
    );
    poseResults[slot - 1] = savedUrl;
    const colors = (project.targetColors || []).map((item) =>
      item.id === color.id
        ? {
            ...item,
            poseResults,
            confirmedPoseResults,
            status:
              confirmedPoseResults.filter(Boolean).length >=
              (item.sourceCount || 3)
                ? ("confirmed" as const)
                : ("partial_success" as const),
          }
        : item,
    );
    return updateProject(project.id, {
      targetColors: colors,
      confirmedRecolorImages: confirmedRecolorImagesFor(colors),
      status: "等待最终确认",
      dependencyStatus: "current",
      stepStatuses: {
        ...project.stepStatuses,
        "4": "confirmed",
        "5": "ready",
      },
    });
  }

  return project;
}
