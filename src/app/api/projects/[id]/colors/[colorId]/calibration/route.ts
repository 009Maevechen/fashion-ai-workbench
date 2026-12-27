import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  addJob,
  getProject,
  updateProjectWith,
  type Job,
  type TargetColor,
} from "@/lib/db";
import { localImage, saveOutput } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { serializeImageWork } from "@/lib/image-limits";
import { imageSourceVersions } from "@/lib/image-sources";
import {
  normalizeAndValidateMask,
  normalizeCleanBasePng,
} from "@/lib/external-repair";
import {
  RECOLOR_ZONE_KEYS,
  autoDetectGarmentZoneMasks,
  autoSampleVariantZonesFromReference,
  buildInitialCalibratedPalette,
  buildRecolorAcceptanceReport,
  computeReferenceSignature,
  detectZoneColorAmbiguity,
  evaluatePoseRecolorAcceptance,
  normalizeHex6,
  provisionalZonesBlockingBatch,
  renderZonedTexturePreservingRecolor,
  sampleReferenceMidtoneAtPoints,
  sourceKindLabel,
  type CalibratedVariantPalette,
  type PoseAcceptanceCheck,
  type RecolorZoneKey,
} from "@/lib/recolor-calibration";
import { normalizedColorName } from "@/lib/color-sets";

const zoneKeyEnum = z.enum([
  "top_body",
  "bottom_body",
  "chest_stripe",
  "neckline_trim",
  "placket",
  "hem_stripe",
]);

function resolvePoseBaseUrls(project: NonNullable<Awaited<ReturnType<typeof getProject>>>): string[] {
  const standalone = (project.assets.standaloneRecolorPoseImages || []).filter(Boolean);
  if (standalone.length && project.settings.recolor?.sourceMode === "standalone") {
    return standalone;
  }
  const confirmed = (project.confirmedPoseImages || []).filter(Boolean);
  if (confirmed.length) return confirmed;
  return project.confirmedTryonImage ? [project.confirmedTryonImage] : [];
}

function resolveColorReferenceUrl(
  project: NonNullable<Awaited<ReturnType<typeof getProject>>>,
  color: TargetColor,
): { url?: string; usesCropRegion: boolean } {
  const primary =
    (color.referenceImages || []).find(
      (img) => img.isPrimary || img.id === color.primaryReferenceId,
    ) || (color.referenceImages || [])[0];
  if (primary?.path) {
    return { url: primary.path, usesCropRegion: false };
  }
  if (color.cropImage) {
    return { url: color.cropImage, usesCropRegion: false };
  }
  if (project.assets.colorReferenceCropImage) {
    return {
      url: project.assets.colorReferenceCropImage,
      usesCropRegion: Boolean(color.cropRegion),
    };
  }
  if (project.assets.colorReferenceImage) {
    return {
      url: project.assets.colorReferenceImage,
      usesCropRegion: Boolean(color.cropRegion),
    };
  }
  return { usesCropRegion: false };
}

function findReusablePoseMasks(
  project: NonNullable<Awaited<ReturnType<typeof getProject>>>,
  currentColor: TargetColor,
  baseUrl: string,
): {
  zoneMasks: Partial<Record<RecolorZoneKey, string>>;
  protectMaskUrl?: string;
  reusedFromColorName?: string;
} | null {
  if (
    currentColor.structureMode === "explicit_variant" ||
    !baseUrl
  ) {
    return null;
  }
  for (const other of project.targetColors || []) {
    if (other.id === currentColor.id) continue;
    if (other.structureMode === "explicit_variant") continue;
    const otherPoses = other.calibratedPalette?.poses || {};
    for (const pose of Object.values(otherPoses)) {
      if (
        pose.baseUrl === baseUrl &&
        pose.zoneMasks &&
        Object.keys(pose.zoneMasks).length > 0
      ) {
        return {
          zoneMasks: { ...pose.zoneMasks },
          protectMaskUrl: pose.protectMaskUrl,
          reusedFromColorName: normalizedColorName(other),
        };
      }
    }
  }
  return null;
}

export async function GET(
  _: Request,
  { params }: { params: Promise<{ id: string; colorId: string }> },
) {
  try {
    const { id, colorId } = await params;
    const project = await getProject(id);
    if (!project) {
      return NextResponse.json({ error: "商品项目不存在" }, { status: 404 });
    }
    const color = (project.targetColors || []).find((c) => c.id === colorId);
    if (!color) {
      return NextResponse.json({ error: "目标色款不存在" }, { status: 404 });
    }
    const poseUrls = resolvePoseBaseUrls(project);
    const palette = buildInitialCalibratedPalette(color, poseUrls);
    // 同版型色款自动复用同一底图上已核对的分区蒙版，避免重复勾画
    let reusedMasksFrom: string | null = null;
    poseUrls.forEach((url, idx) => {
      const slot = idx + 1;
      const currentPose = palette.poses[slot];
      if (!currentPose || Object.keys(currentPose.zoneMasks || {}).length === 0) {
        const reusable = findReusablePoseMasks(project, color, url);
        if (reusable) {
          palette.poses[slot] = {
            ...(currentPose || { slot, baseUrl: url, zoneMasks: {} }),
            zoneMasks: reusable.zoneMasks,
            protectMaskUrl: reusable.protectMaskUrl,
          };
          reusedMasksFrom = reusable.reusedFromColorName || null;
        }
      }
    });
    const ref = resolveColorReferenceUrl(project, color);
    const currentSignature = computeReferenceSignature(
      ref.url,
      ref.usesCropRegion ? color.cropRegion : undefined,
    );
    return NextResponse.json({
      palette,
      poseUrls,
      referenceUrl: ref.url || null,
      usesCropRegion: ref.usesCropRegion,
      structureMode: color.structureMode || "same_style",
      reusedMasksFrom,
      cacheFresh: palette.referenceSignature === currentSignature,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取复色校准配置失败" },
      { status: 400 },
    );
  }
}

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("auto_sample_zones"),
    force: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("sample_reference_point"),
    zone: zoneKeyEnum,
    points: z
      .array(
        z.object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
        }),
      )
      .min(1)
      .max(12),
    sourceKind: z
      .enum(["color_card", "neutral_photo", "hanging_photo_estimate", "manual_confirmed"])
      .default("manual_confirmed"),
  }),
  z.object({
    action: z.literal("save_palette"),
    palette: z.unknown(),
  }),
  z.object({
    action: z.literal("auto_detect_masks"),
    slots: z.array(z.number().int().min(1).max(4)).min(1).max(4),
  }),
  z.object({
    action: z.literal("save_zone_mask"),
    slot: z.number().int().min(1).max(4),
    target: z.union([zoneKeyEnum, z.literal("protect")]),
    maskDataUrl: z
      .string()
      .max(24 * 1024 * 1024)
      .refine((v) => /^data:image\/png;base64,/.test(v), "蒙版必须是 PNG Data URL")
      .nullable(),
  }),
  z.object({
    action: z.literal("preview_pose"),
    slot: z.number().int().min(1).max(4),
    featherRadius: z.number().int().min(0).max(4).default(2),
  }),
  z.object({
    action: z.literal("apply_to_poses"),
    slots: z.array(z.number().int().min(1).max(4)).min(1).max(4),
    featherRadius: z.number().int().min(0).max(4).default(2),
  }),
]);

async function loadPoseMaskBuffers(
  poseState: CalibratedVariantPalette["poses"][number],
): Promise<{
  zoneMasks: Partial<Record<RecolorZoneKey, Buffer>>;
  protectMaskBuffer?: Buffer;
}> {
  const zoneMasks: Partial<Record<RecolorZoneKey, Buffer>> = {};
  for (const zone of RECOLOR_ZONE_KEYS) {
    const url = poseState.zoneMasks?.[zone];
    if (!url) continue;
    try {
      zoneMasks[zone] = await localImage(url);
    } catch {
      // 忽略缺失的旧蒙版
    }
  }
  let protectMaskBuffer: Buffer | undefined;
  if (poseState.protectMaskUrl) {
    try {
      protectMaskBuffer = await localImage(poseState.protectMaskUrl);
    } catch {
      protectMaskBuffer = undefined;
    }
  }
  return { zoneMasks, protectMaskBuffer };
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; colorId: string }> },
) {
  try {
    const { id, colorId } = await params;
    const input = postSchema.parse(await request.json());
    const project = await getProject(id);
    if (!project) {
      return NextResponse.json({ error: "商品项目不存在" }, { status: 404 });
    }
    const color = (project.targetColors || []).find((c) => c.id === colorId);
    if (!color) {
      return NextResponse.json({ error: "目标色款不存在" }, { status: 404 });
    }

    const poseUrls = resolvePoseBaseUrls(project);
    const palette = buildInitialCalibratedPalette(color, poseUrls);

    const savePaletteToProject = async (
      nextPalette: CalibratedVariantPalette,
      extraColorPatch?: Partial<TargetColor>,
    ) => {
      nextPalette.updatedAt = new Date().toISOString();
      return updateProjectWith(project.id, (current) => ({
        targetColors: (current.targetColors || []).map((item) =>
          item.id === color.id
            ? {
                ...item,
                calibratedPalette: nextPalette,
                ...(extraColorPatch || {}),
              }
            : item,
        ),
      }));
    };

    if (input.action === "auto_sample_zones") {
      const ref = resolveColorReferenceUrl(project, color);
      if (!ref.url) {
        return NextResponse.json(
          { error: "当前色款缺少独立参考图或框选图，请先上传或框选当前款" },
          { status: 400 },
        );
      }
      const sig = computeReferenceSignature(
        ref.url,
        ref.usesCropRegion ? color.cropRegion : undefined,
      );
      if (!input.force && palette.referenceSignature === sig) {
        return NextResponse.json({
          reusedCache: true,
          sampledZones: [],
          palette,
          project,
        });
      }
      const sampled = await serializeImageWork(async () => {
        const refBuf = await localImage(ref.url!);
        return autoSampleVariantZonesFromReference({
          referenceBuffer: refBuf,
          cropRegion: ref.usesCropRegion ? color.cropRegion : undefined,
          currentZones: palette.zones,
          sourceKind: palette.referenceStandardKind,
        });
      });
      palette.zones = sampled.zones;
      palette.referenceSignature = sig;
      const updated = await savePaletteToProject(palette);
      return NextResponse.json({
        reusedCache: false,
        sampledZones: sampled.sampledZones,
        palette,
        project: updated,
      });
    }

    if (input.action === "sample_reference_point") {
      const ref = resolveColorReferenceUrl(project, color);
      if (!ref.url) {
        return NextResponse.json(
          { error: "当前色款缺少独立参考图或框选图，请先上传或框选当前款" },
          { status: 400 },
        );
      }
      const sampled = await serializeImageWork(async () => {
        const refBuf = await localImage(ref.url!);
        return sampleReferenceMidtoneAtPoints({
          referenceBuffer: refBuf,
          cropRegion: ref.usesCropRegion ? color.cropRegion : undefined,
          points: input.points,
        });
      });

      const prev = palette.zones[input.zone];
      const ambiguityWarning = detectZoneColorAmbiguity(
        sampled.hex,
        prev.colorName,
      );
      const isManual = input.sourceKind === "manual_confirmed" || input.sourceKind === "color_card";
      palette.zones[input.zone] = {
        ...prev,
        targetHex: sampled.hex,
        estimatedHex: sampled.hex,
        sourceKind: input.sourceKind,
        sourceLabel: sourceKindLabel(input.sourceKind),
        samplePoints: sampled.samplePoints,
        ambiguityWarning,
        status: isManual && !ambiguityWarning ? "confirmed" : "needs_confirm",
        manualLocked: isManual,
      };
      const updated = await savePaletteToProject(palette);
      return NextResponse.json({
        sampled,
        palette,
        project: updated,
      });
    }

    if (input.action === "save_palette") {
      const incoming = input.palette as Partial<CalibratedVariantPalette>;
      if (incoming.referenceStandardKind) {
        palette.referenceStandardKind = incoming.referenceStandardKind;
      }
      if (typeof incoming.calibrationSlot === "number") {
        palette.calibrationSlot = incoming.calibrationSlot;
      }
      if (incoming.zones) {
        for (const zone of RECOLOR_ZONE_KEYS) {
          const zSpec = incoming.zones[zone];
          if (!zSpec) continue;
          const targetHex = normalizeHex6(zSpec.targetHex, palette.zones[zone].targetHex);
          palette.zones[zone] = {
            ...palette.zones[zone],
            ...zSpec,
            zone,
            targetHex,
            sourceLabel: zSpec.sourceLabel || sourceKindLabel(zSpec.sourceKind),
            ambiguityWarning: zSpec.manualLocked
              ? undefined
              : detectZoneColorAmbiguity(targetHex, zSpec.colorName),
          };
        }
      }
      if (incoming.poses) {
        for (const [slotKey, poseVal] of Object.entries(incoming.poses)) {
          const slot = Number(slotKey);
          if (!Number.isInteger(slot) || slot < 1 || !poseVal) continue;
          palette.poses[slot] = {
            ...(palette.poses[slot] || {
              slot,
              baseUrl: poseUrls[slot - 1] || "",
              zoneMasks: {},
            }),
            zoneOverrides: poseVal.zoneOverrides ?? palette.poses[slot]?.zoneOverrides,
          };
        }
      }
      const allLocked = RECOLOR_ZONE_KEYS.every(
        (z) =>
          palette.zones[z].manualLocked ||
          palette.zones[z].status === "confirmed" ||
          palette.zones[z].status === "skipped",
      );
      if (allLocked) palette.lockedAt = new Date().toISOString();

      const updated = await savePaletteToProject(palette, {
        ...(palette.zones.top_body.manualLocked
          ? { userConfirmedHex: palette.zones.top_body.targetHex }
          : {}),
      });
      return NextResponse.json({ palette, project: updated });
    }

    if (input.action === "auto_detect_masks") {
      for (const slot of input.slots) {
        const baseUrl = poseUrls[slot - 1];
        if (!baseUrl) continue;
        const detected = await serializeImageWork(async () => {
          const baseBuf = await localImage(baseUrl);
          return autoDetectGarmentZoneMasks({ baseBuffer: baseBuf });
        });
        const savedMasks: Partial<Record<RecolorZoneKey, string>> = {
          ...(palette.poses[slot]?.zoneMasks || {}),
        };
        for (const zone of RECOLOR_ZONE_KEYS) {
          const buf = detected.masks[zone];
          if (!buf) continue;
          savedMasks[zone] = await saveOutput(
            project.sku,
            "recolor/calibration-masks",
            `${safeSegment(color.id)}_p${slot}_${zone}_${crypto.randomUUID().slice(0, 6)}.png`,
            buf,
          );
        }
        palette.poses[slot] = {
          ...(palette.poses[slot] || { slot, baseUrl, zoneMasks: {} }),
          slot,
          baseUrl,
          zoneMasks: savedMasks,
          updatedAt: new Date().toISOString(),
        };
      }
      const updated = await savePaletteToProject(palette);
      return NextResponse.json({ palette, project: updated });
    }

    if (input.action === "save_zone_mask") {
      const baseUrl = poseUrls[input.slot - 1];
      if (!baseUrl) {
        return NextResponse.json(
          { error: `姿势 ${input.slot} 没有可用的底图` },
          { status: 400 },
        );
      }
      const poseState = palette.poses[input.slot] || {
        slot: input.slot,
        baseUrl,
        zoneMasks: {},
      };
      if (!input.maskDataUrl) {
        if (input.target === "protect") {
          poseState.protectMaskUrl = undefined;
        } else {
          delete poseState.zoneMasks[input.target];
        }
      } else {
        const encoded = input.maskDataUrl.slice(input.maskDataUrl.indexOf(",") + 1);
        const rawMask = Buffer.from(encoded, "base64");
        const cleanMask = await serializeImageWork(async () => {
          const baseBuf = await localImage(baseUrl);
          const cleanBase = await normalizeCleanBasePng(baseBuf);
          const validated = await normalizeAndValidateMask(
            rawMask,
            cleanBase.width,
            cleanBase.height,
          );
          return validated.maskPngBuffer;
        });
        const maskUrl = await saveOutput(
          project.sku,
          "recolor/calibration-masks",
          `${safeSegment(color.id)}_p${input.slot}_${input.target}_${crypto.randomUUID().slice(0, 6)}.png`,
          cleanMask,
        );
        if (input.target === "protect") {
          poseState.protectMaskUrl = maskUrl;
        } else {
          poseState.zoneMasks[input.target] = maskUrl;
        }
      }
      poseState.updatedAt = new Date().toISOString();
      palette.poses[input.slot] = poseState;
      const updated = await savePaletteToProject(palette);
      return NextResponse.json({ palette, project: updated });
    }

    if (input.action === "preview_pose") {
      const baseUrl = poseUrls[input.slot - 1];
      if (!baseUrl) {
        return NextResponse.json(
          { error: `姿势 ${input.slot} 没有可用的底图` },
          { status: 400 },
        );
      }
      let poseState = palette.poses[input.slot];
      // 若当前姿势尚未生成蒙版，先自动识别分区蒙版
      if (!poseState || Object.keys(poseState.zoneMasks || {}).length === 0) {
        const detected = await serializeImageWork(async () => {
          const baseBuf = await localImage(baseUrl);
          return autoDetectGarmentZoneMasks({ baseBuffer: baseBuf });
        });
        const savedMasks: Partial<Record<RecolorZoneKey, string>> = {};
        for (const zone of RECOLOR_ZONE_KEYS) {
          const buf = detected.masks[zone];
          if (!buf) continue;
          savedMasks[zone] = await saveOutput(
            project.sku,
            "recolor/calibration-masks",
            `${safeSegment(color.id)}_p${input.slot}_${zone}_${crypto.randomUUID().slice(0, 6)}.png`,
            buf,
          );
        }
        poseState = {
          slot: input.slot,
          baseUrl,
          zoneMasks: savedMasks,
          zoneOverrides: poseState?.zoneOverrides || {},
        };
        palette.poses[input.slot] = poseState;
      }

      const rendered = await serializeImageWork(async () => {
        const baseBuffer = await localImage(baseUrl);
        const { zoneMasks, protectMaskBuffer } = await loadPoseMaskBuffers(poseState);
        if (!Object.keys(zoneMasks).length) {
          throw new Error("当前姿势没有可用的分区蒙版，请先自动识别或手绘蒙版");
        }
        const res = await renderZonedTexturePreservingRecolor({
          baseBuffer,
          zoneMasks,
          protectMaskBuffer,
          zones: palette.zones,
          poseOverrides: poseState.zoneOverrides,
          featherRadius: input.featherRadius,
        });
        const previewUrl = await saveOutput(
          project.sku,
          "recolor/calibration-previews",
          `${safeSegment(project.sku)}_${safeSegment(normalizedColorName(color))}_p${input.slot}_preview.png`,
          res.pngBuffer,
        );
        const reloaded = await localImage(previewUrl);
        const poseAcceptance = await evaluatePoseRecolorAcceptance({
          slot: input.slot,
          outputUrl: previewUrl,
          baseBuffer,
          outputBuffer: reloaded,
          zoneMasks,
          protectMaskBuffer,
          zones: palette.zones,
          poseOverrides: poseState.zoneOverrides,
        });
        return { previewUrl, poseAcceptance, renderResult: res };
      });

      poseState.previewUrl = rendered.previewUrl;
      poseState.updatedAt = new Date().toISOString();
      palette.calibrationSlot = input.slot;
      palette.poses[input.slot] = poseState;

      const report = buildRecolorAcceptanceReport({
        referenceStandardKind: palette.referenceStandardKind,
        hasManualLocks: RECOLOR_ZONE_KEYS.some((z) => palette.zones[z].manualLocked),
        poses: [rendered.poseAcceptance],
      });
      palette.lastAcceptance = report;

      const updated = await savePaletteToProject(palette);
      return NextResponse.json({
        previewUrl: rendered.previewUrl,
        poseAcceptance: rendered.poseAcceptance,
        acceptance: report,
        palette,
        project: updated,
      });
    }

    if (input.action === "apply_to_poses") {
      if (input.slots.length > 1) {
        const blockingProvisional = provisionalZonesBlockingBatch(palette.zones);
        if (blockingProvisional.length > 0) {
          return NextResponse.json(
            {
              error: `以下遮挡部位仍为暂定推测色，单张预览可用，但批量应用到多张姿势前请先人工确认或选择保留原色：${blockingProvisional.map((z) => z.label).join("、")}`,
            },
            { status: 400 },
          );
        }
      }
      const poseChecks: PoseAcceptanceCheck[] = [];
      const createdJobs: Job[] = [];
      const nextPoseResults = [...(color.poseResults || [])];

      for (const slot of input.slots) {
        const baseUrl = poseUrls[slot - 1];
        if (!baseUrl) continue;

        let poseState = palette.poses[slot];
        if (!poseState || Object.keys(poseState.zoneMasks || {}).length === 0) {
          const reusable = findReusablePoseMasks(project, color, baseUrl);
          if (reusable) {
            poseState = {
              slot,
              baseUrl,
              zoneMasks: reusable.zoneMasks,
              protectMaskUrl: reusable.protectMaskUrl,
              zoneOverrides: poseState?.zoneOverrides || {},
            };
            palette.poses[slot] = poseState;
          }
        }
        if (!poseState || Object.keys(poseState.zoneMasks || {}).length === 0) {
          const detected = await serializeImageWork(async () => {
            const baseBuf = await localImage(baseUrl);
            return autoDetectGarmentZoneMasks({ baseBuffer: baseBuf });
          });
          const savedMasks: Partial<Record<RecolorZoneKey, string>> = {};
          for (const zone of RECOLOR_ZONE_KEYS) {
            const buf = detected.masks[zone];
            if (!buf) continue;
            savedMasks[zone] = await saveOutput(
              project.sku,
              "recolor/calibration-masks",
              `${safeSegment(color.id)}_p${slot}_${zone}_${crypto.randomUUID().slice(0, 6)}.png`,
              buf,
            );
          }
          poseState = {
            slot,
            baseUrl,
            zoneMasks: savedMasks,
            zoneOverrides: poseState?.zoneOverrides || {},
          };
          palette.poses[slot] = poseState;
        }

        const rendered = await serializeImageWork(async () => {
          const baseBuffer = await localImage(baseUrl);
          const { zoneMasks, protectMaskBuffer } = await loadPoseMaskBuffers(poseState);
          const res = await renderZonedTexturePreservingRecolor({
            baseBuffer,
            zoneMasks,
            protectMaskBuffer,
            zones: palette.zones,
            poseOverrides: poseState.zoneOverrides,
            featherRadius: input.featherRadius,
          });
          const outputUrl = await saveOutput(
            project.sku,
            "recolor",
            `${safeSegment(project.sku)}_${safeSegment(normalizedColorName(color))}_pose${String(slot).padStart(2, "0")}_calibrated.png`,
            res.pngBuffer,
          );
          const reloaded = await localImage(outputUrl);
          const acceptance = await evaluatePoseRecolorAcceptance({
            slot,
            outputUrl,
            baseBuffer,
            outputBuffer: reloaded,
            zoneMasks,
            protectMaskBuffer,
            zones: palette.zones,
            poseOverrides: poseState.zoneOverrides,
          });
          return { outputUrl, acceptance };
        });

        poseChecks.push(rendered.acceptance);
        poseState.previewUrl = rendered.outputUrl;
        poseState.savedOutputUrl = rendered.outputUrl;
        poseState.updatedAt = new Date().toISOString();
        palette.poses[slot] = poseState;

        while (nextPoseResults.length < slot) nextPoseResults.push("");
        nextPoseResults[slot - 1] = rendered.outputUrl;

        const now = new Date().toISOString();
        const mainCheck = rendered.acceptance.targetChecks.find(
          (c) => c.zone === "top_body",
        );
        const job: Job = {
          id: crypto.randomUUID(),
          projectId: project.id,
          sku: project.sku,
          workflow: "recolor",
          provider: "zoned-recolor-calibration",
          model: "lab-texture-preserving-v1",
          mode: "quality",
          inputImages: [baseUrl],
          outputImages: [rendered.outputUrl],
          outputImageVersions: [
            imageSourceVersions(rendered.outputUrl, rendered.outputUrl),
          ],
          promptVersion: "zoned-recolor-calibration-v1",
          status:
            rendered.acceptance.status === "passed" ? "success" : "needs_review",
          phase: "success",
          dependencyStatus: "current",
          startedAt: now,
          finishedAt: now,
          slot,
          targetColorId: color.id,
          colorName: normalizedColorName(color),
          recolorRoundId: project.recolorRound?.id,
          recolorColorCheck: mainCheck
            ? {
                passed: mainCheck.passed,
                referenceHex: mainCheck.targetHex,
                outputHex: mainCheck.outputHex,
                distance: Math.round(mainCheck.deltaE),
                issues: mainCheck.issues,
              }
            : undefined,
          qcStatus:
            rendered.acceptance.status === "passed"
              ? "PASS"
              : rendered.acceptance.status === "needs_review"
                ? "NEEDS_REVIEW"
                : "FAIL",
          qualityIssues: rendered.acceptance.issues,
        };
        await addJob(job);
        createdJobs.push(job);
      }

      const report = buildRecolorAcceptanceReport({
        referenceStandardKind: palette.referenceStandardKind,
        hasManualLocks: RECOLOR_ZONE_KEYS.some((z) => palette.zones[z].manualLocked),
        poses: poseChecks,
      });
      palette.lastAcceptance = report;
      palette.lockedAt = palette.lockedAt || new Date().toISOString();

      const updated = await savePaletteToProject(palette, {
        poseResults: nextPoseResults,
        status:
          report.overallStatus === "passed" ? "success" : "partial_success",
      });

      return NextResponse.json({
        project: updated,
        palette,
        acceptance: report,
        jobs: createdJobs,
      });
    }

    return NextResponse.json({ error: "不支持的操作类型" }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "复色校准操作失败" },
      { status: 400 },
    );
  }
}
