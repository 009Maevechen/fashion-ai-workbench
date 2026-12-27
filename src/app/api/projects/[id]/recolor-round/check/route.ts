import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, listOperations, updateProjectWith, type Project } from "@/lib/db";
import { assertRecolorRound, manualRecolorButtonCheck, type RecolorRecognitionCheck } from "@/lib/recolor-round";
import { resolveConfirmedRecolorSources } from "@/lib/recolor-sources";
import { locateRecolorButtons, resolveRecolorButtonModel } from "@/lib/ai/recolor-button-protection";
import { localImage } from "@/lib/ai/storage";
import { ensureRecolorRegionAnalysis } from "@/lib/ai/recolor-region-analysis";
import { buildRecolorTask } from "@/lib/recolor-task";
import { resolveRecolorArea } from "@/lib/recolor-scope";
import { buttonProtectionMask, buttonRegionsSchema, validateButtonRegions, type ButtonRegions } from "@/lib/recolor-button-regions";
import { sha } from "@/lib/ai/validators";
import { rotatedDimensions } from "@/lib/image-limits";
import { computeTargetSize, resolveSizeTier } from "@/lib/generation-size";
import { classifyRecolorBatchOperation } from "@/lib/recolor-operation-state";

const schema = z.object({ recolorRoundId: z.string().uuid(), colorIds: z.array(z.string()).optional(),
  expectedSources: z.array(z.string().startsWith("/api/files/")).min(2).max(4).optional(),
  manuallyLocatedButtons: z.array(z.object({ image: z.string().startsWith("/api/files/"), buttons: buttonRegionsSchema.shape.buttons.min(1) })).min(1).max(4).optional(),
  buttonLocationModel: z.object({ providerId: z.string().min(1), model: z.string().min(1).max(200) }).optional() });

function preflightSources(project: Project) {
  const settings = project.settings.recolor;
  return settings?.sourceMode === "standalone" ? project.assets.standaloneRecolorPoseImages || [] : resolveConfirmedRecolorSources({
    confirmedPoseImages: project.confirmedPoseImages, confirmedTryonImage: project.confirmedTryonImage,
    withModelImage: settings?.withModelImage ?? true, excludedPoseImages: settings?.excludedPoseImages,
  });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const input = schema.parse(await request.json());
    const project = await getProject((await params).id);
    if (!project) throw new Error("商品项目不存在");
    assertRecolorRound(project, input.recolorRoundId);
    const area = resolveRecolorArea(project.productType, project.settings.recolor?.garmentArea);
    const images = preflightSources(project);
    if (images.length < 2 || images.length > 4) throw new Error("请先确认本轮两至四张底图");
    if (input.expectedSources && JSON.stringify(input.expectedSources) !== JSON.stringify(images))
      throw new Error("复色底图或顺序已变化，请刷新后再预检");
    const manual = new Map(input.manuallyLocatedButtons?.map(item => [item.image, item.buttons]));
    if (input.manuallyLocatedButtons && (input.buttonLocationModel || !input.expectedSources || manual.size !== input.manuallyLocatedButtons.length ||
      [...manual.keys()].some(image => !images.includes(image) ||
        !project.recolorRound?.recognitionChecks?.some(check => check.image === image && !check.passed))))
      throw new Error("人工补标仅适用于当前轮次内自动识别失败的底图，请核对复色底图后再提交");
    const colorIds = [...new Set(input.colorIds || [])];
    const targetColors = (project.targetColors || []).filter((color) => colorIds.includes(color.id));
    if (targetColors.length !== colorIds.length) throw new Error("所选色款已变化，请刷新后再预检");
    if (input.expectedSources) {
      const existing = await listOperations(project.id);
      for (const color of targetColors) {
        const hasResults = Boolean(
          (color.poseResults || []).some(Boolean) ||
            (color.confirmedPoseResults || []).some(Boolean),
        );
        const state = classifyRecolorBatchOperation(
          existing,
          input.recolorRoundId,
          color.id,
          hasResults,
        );
        if (state.state === "active") {
          throw new Error(`颜色款“${color.userConfirmedName || color.name}”本轮整组任务正在排队或执行中，请等待完成`);
        }
        if (state.state === "submitted_or_completed") {
          throw new Error(
            state.uncertainSubmission
              ? `颜色款“${color.userConfirmedName || color.name}”${state.reason}`
              : `颜色款“${color.userConfirmedName || color.name}”已有本轮整组任务，请重试需要处理的单张，或开启新一轮复色`,
          );
        }
        // state === "pre_submission_failed"（提交前失败且未创建任何单张任务）：允许当前轮次重新提交该色款
      }
    }
    const selection = input.buttonLocationModel || project.recolorRound?.buttonLocationModel;
    const needsButtonProtection = !targetColors.length || targetColors.some((color) => buildRecolorTask(color, area).buttons.mode === "preserve");
    const runtime = needsButtonProtection && images.some(image => !manual.has(image)) ? await resolveRecolorButtonModel(selection) : undefined;
    const [checks, colorChecks] = await Promise.all([
      Promise.all(images.map(async (image, index): Promise<RecolorRecognitionCheck & { slot: number }> => {
        const check = { image, slot: index + 1, model: runtime?.model || "", checkedAt: new Date().toISOString() };
        let regions: ButtonRegions | undefined;
        if (!needsButtonProtection) return { ...check, passed: true };
        try {
          const source = await localImage(image), sourceHash = sha(source), polygons = manual.get(image);
          if (polygons) {
            regions = validateButtonRegions({ complete: true, confidence: 1, reason: "人工按原图逐颗标记", buttons: polygons });
            const { width, height } = await rotatedDimensions(source);
            await buttonProtectionMask(source, regions, width, height);
            const output = computeTargetSize(width, height, resolveSizeTier(project.settings.recolor?.mode || "fast"));
            if (output.width !== width || output.height !== height)
              await buttonProtectionMask(source, regions, output.width, output.height);
            return { ...check, model: "人工标记与原图像素复核", passed: true, sourceHash, manuallyLocated: true, regions };
          }
          const verified = !input.buttonLocationModel && manualRecolorButtonCheck(project.recolorRound, input.recolorRoundId, image, sourceHash);
          if (verified) return { ...verified, slot: check.slot };
          regions = await Promise.race([
            locateRecolorButtons(source, { roundId: input.recolorRoundId, runtime, onLocated: async value => { regions = value; } }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("纽扣定位超时，已降级为提示词保护")), 25_000),
            ),
          ]);
          return { ...check, passed: true, regions };
        } catch (error) {
          const message = error instanceof Error ? error.message : "识别检查失败";
          // 人工补标提交仍然严格校验；自动识别遇到细小/浅色/窄门襟纽扣无法像素分离或超时时，
          // 降级为提示词级纽扣保护（不做像素硬贴回），避免整批复色被长时间卡住或永久锁死。
          if (!manual.has(image) && /无法与周围面料可靠分离|未能可靠定位原图纽扣|纽扣选区|少于全图识别|纽扣定位超时/.test(message)) {
            return { ...check, passed: true, regions: undefined };
          }
          return { ...check, passed: false, regions, error: message };
        }
      })),
      Promise.all(
        colorIds.map(async (id): Promise<{ id: string; passed: boolean; error?: string }> => {
          try {
            await ensureRecolorRegionAnalysis(project.id, id, undefined, { roundId: input.recolorRoundId, area });
            return { id, passed: true };
          } catch (error) {
            return { id, passed: false, error: error instanceof Error ? error.message : "配色识别失败" };
          }
        }),
      ),
    ]);
    const buttonPassed = checks.every((check) => check.passed);
    const updated = await updateProjectWith(project.id, (current) => {
      assertRecolorRound(current, input.recolorRoundId);
      if (JSON.stringify(preflightSources(current)) !== JSON.stringify(images) ||
        resolveRecolorArea(current.productType, current.settings.recolor?.garmentArea) !== area)
        throw new Error("预检期间底图或复色范围已变化，请按当前设置重新检查");
      return { recolorRound: { ...current.recolorRound!,
        ...(needsButtonProtection ? { recognitionChecks: checks } : {}),
        ...(runtime && buttonPassed && selection ? { buttonLocationModel: selection } : {}) } };
    });
    const ok = buttonPassed && colorChecks.every((check) => check.passed);
    return NextResponse.json({ ok, checks, colorChecks,
      targetColors: ok ? (updated.targetColors || []).filter((color) => colorIds.includes(color.id)) : [],
      imageGenerationSubmitted: false });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "识别检查失败" }, { status: 400 }); }
}
