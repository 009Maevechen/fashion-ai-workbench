import { z } from "zod";
import type { Job, PartColorOverride, Project, TargetColor } from "./db";
import { resolveRecolorReferenceEvidence } from "./recolor-reference-source";
import { recolorColorName, unifyRegionsToMainColor } from "./color-sets";
import { usesPartRecolor } from "./part-recolor";
import {
  ensureColorVariantPlan,
  planRegionsToPartOverrides,
  type RecolorExecutionMode,
  type RecolorVariantPlan,
} from "./recolor-region-plan";
import { isValidHex6, normalizeHexColor } from "./color-delta-e00";
import { hasSpecialSurfaceFinish } from "./surface-finish";
import { assertRecolorRound } from "./recolor-round";
import { filterRecolorMapToArea, protectedClothingForArea, recolorScopeAreaForDisplay } from "./recolor-scope";

export const DEFAULT_RECOLOR_REQUIREMENTS = "按当前色款逐区域配色清单修改服装颜色，保留服装结构与纹理、模特和背景。";
export function normalizeRecolorRequirements(value: string) {
  return /^只修改服装主体面料颜色，保护区域、模特和背景不得改变[。；]?$/.test(value.trim())
    ? DEFAULT_RECOLOR_REQUIREMENTS : value;
}

export const buttonColorChangeSchema = z.object({
  enabled: z.boolean(),
  colorName: z.string().trim().max(40).optional(),
  hex: z.string().regex(/^#[0-9a-f]{6}$/i, "请填写有效的纽扣目标色号").optional(),
});
export type ButtonColorChange = z.infer<typeof buttonColorChangeSchema>;
export const isButtonPart = (part: string) => /纽扣|鈕扣|扣子|buttons?|buttonColors?/i.test(part);
export const isHardwarePart = (part: string) => isButtonPart(part) || /五金|拉链|拉鍊|zipper|hardware|metalFastener/i.test(part);

/** 本次唯一配色清单。不包含旧色款的描述、材质推测或旧局部换色指令。 */
export type RecolorTask = {
  version: 1;
  roundId?: string;
  area: string;
  executionMode?: RecolorExecutionMode;
  regionPlanSnapshot?: RecolorVariantPlan;
  mainColor: { name: string; hex: string; authority: "selected" | "reference" };
  referenceImages: string[];
  colorMap: Record<string, string>;
  parts: PartColorOverride[];
  partOnly: boolean;
  sampledStripe?: TargetColor["sampledStripe"];
  buttons: { mode: "preserve" } | { mode: "change"; colorName: string; hex: string };
  occlusion: "visible_only" | "extend_uniform";
  requirements?: string;
  specialSurfaceFinish: boolean;
  protectedAreas?: string[];
  referenceRegionsVerified?: boolean;
};

export function resolveButtonPolicy(value: unknown): RecolorTask["buttons"] {
  if (!value || (value as ButtonColorChange).enabled !== true) return { mode: "preserve" };
  const setting = buttonColorChangeSchema.parse(value);
  if (!setting.hex) throw new Error("已开启纽扣改色，请先指定本次纽扣目标颜色；不会沿用旧颜色");
  return { mode: "change", colorName: setting.colorName || setting.hex, hex: setting.hex.toUpperCase() };
}

export function buildRecolorTask(color: TargetColor, area: string): RecolorTask {
  const evidence = resolveRecolorReferenceEvidence(color);
  if (color.sampledStripe && color.colorSelectionMode !== "uniform_override") {
    const { name, hex, regions } = color.sampledStripe;
    return {
      version: 1, area,
      mainColor: { name: evidence.promptColorName, hex: evidence.promptHex, authority: evidence.mainColorAuthority },
      referenceImages: [],
      colorMap: {},
      parts: (regions.length ? regions : [""]).map((location) => ({
        part: "stripe", location, colorName: name, hex, confidence: 1,
        source: color.sampledStripe?.source === "automatic" ? "ai" : "manual", confirmed: true,
      })),
      partOnly: true,
      sampledStripe: { ...color.sampledStripe, regions: [...regions] },
      buttons: { mode: "preserve" },
      occlusion: "visible_only",
      specialSurfaceFinish: hasSpecialSurfaceFinish(color.materialFeatures),
    };
  }
  const buttons = resolveButtonPolicy(color.buttonColorChange);
  const plan = ensureColorVariantPlan(color);
  const hasPartOrPlan = usesPartRecolor(color) || Boolean(color.regionPlan?.regions?.length);
  const executionMode: RecolorExecutionMode = hasPartOrPlan ? plan.mode : "uniform_body";
  const partOnly = hasPartOrPlan && executionMode === "part_only";
  const rawPlanParts = hasPartOrPlan ? planRegionsToPartOverrides(plan.regions) : [];
  const parts = rawPlanParts.filter((part) => !isButtonPart(`${part.part} ${part.location || ""}`));
  if (partOnly && !parts.length && buttons.mode === "preserve")
    throw new Error("局部换色清单只包含纽扣。如需改纽扣，请开启“本次也修改纽扣颜色”并指定目标色；否则请选择服装面料部位");

  const bodyRegion = plan.regions.find((region) => region.enabled && region.part === "body");
  const effectiveMainHex =
    (executionMode !== "part_only" && isValidHex6(bodyRegion?.targetColor.hex)
      ? normalizeHexColor(bodyRegion!.targetColor.hex)
      : "") || evidence.promptHex;
  const effectiveMainName =
    (executionMode !== "part_only" && bodyRegion?.targetColor.name) || evidence.promptColorName;
  const mainAuthority =
    bodyRegion?.colorSource === "manual_main" || bodyRegion?.colorSource === "manual_region"
      ? "selected"
      : evidence.mainColorAuthority;

  const colorMap = Object.fromEntries(Object.entries(evidence.colorMap).filter(([part]) => !isHardwarePart(part)));
  if (executionMode === "body_and_parts") {
    if (effectiveMainHex) colorMap.mainBody = effectiveMainHex;
    const seenKeys = new Map<string, number>();
    for (const region of plan.regions) {
      if (!region.enabled || region.part === "body" || isHardwarePart(region.part)) continue;
      const baseLabel = [region.bandOrStripeIndex, region.location || region.part].filter(Boolean).join("·");
      const count = seenKeys.get(baseLabel) || 0;
      seenKeys.set(baseLabel, count + 1);
      const mapKey = count ? `${baseLabel}#${count + 1}` : baseLabel;
      const val = normalizeHexColor(region.targetColor.hex) || region.targetColor.name;
      if (val) colorMap[mapKey] = val;
    }
  } else {
    if (mainAuthority === "selected" && effectiveMainHex) colorMap.mainBody = effectiveMainHex;
    if (!Object.keys(colorMap).length && effectiveMainHex) colorMap.mainBody = effectiveMainHex;
    // 独立图的局部配色只读当前分析映射；人工统一色不再混入旧区域。
    if (evidence.mode === "shared" && color.colorSelectionMode !== "uniform_override" && !evidence.regionsAnalyzed) {
      const regions = mainAuthority === "selected"
        ? unifyRegionsToMainColor(color.colorRegions, effectiveMainName, effectiveMainHex, color.baseHex || color.hex)
        : color.colorRegions || [];
      for (const region of regions) if (!isHardwarePart(region.part)) colorMap[region.part] = region.hex || region.colorName;
    }
  }

  const specialSurfaceFinish = hasSpecialSurfaceFinish(color.materialFeatures);
  const useVerifiedColorOnly = color.colorSelectionMode === "uniform_override" && color.structureMode !== "explicit_variant" &&
    evidence.regionsAnalyzed && color.referenceRegionAnalysis?.profile.referenceEvidence?.fabricColors === "uniform" &&
    mainAuthority === "selected" && /^#[0-9a-f]{6}$/i.test(effectiveMainHex) &&
    !partOnly && executionMode === "uniform_body" && !specialSurfaceFinish && Object.keys(colorMap).every(part => part === "mainBody");
  return {
    version: 1, area,
    executionMode,
    ...(hasPartOrPlan ? { regionPlanSnapshot: plan } : {}),
    mainColor: { name: effectiveMainName, hex: effectiveMainHex, authority: mainAuthority },
    referenceImages: useVerifiedColorOnly ? [] : [...evidence.images],
    colorMap: filterRecolorMapToArea(colorMap, area), parts: structuredClone(parts), partOnly, buttons,
    occlusion: color.occlusionPolicy === "extend_uniform" && color.isUniformColor ? "extend_uniform" : "visible_only",
    specialSurfaceFinish,
    referenceRegionsVerified: evidence.regionsAnalyzed || executionMode === "body_and_parts" || undefined,
  };
}

/** 新生成、整批重试和单张重试都经过这里；旧 payload 的颜色识别文字不能复活。 */
export function refreshRecolorPayload(payload: Record<string, unknown>, project: Project) {
  if (project.recolorRound || payload.recolorRoundId) assertRecolorRound(project, payload.recolorRoundId);
  const color = project.targetColors?.find((item) => item.id === payload.targetColorId);
  if (payload.targetColorId && !color) throw new Error("该颜色款已不存在，请重新选择颜色后生成");
  const task = buildRecolorTask(color || {
    id: "", name: String(payload.colorName || ""), status: "draft",
    userConfirmedHex: String(payload.hexColor || ""), userConfirmedName: String(payload.colorName || ""),
    colorSelectionMode: "uniform_override",
  }, String(payload.garmentArea || "整套服装"));
  task.roundId = project.recolorRound?.id;
  const clean = { ...payload };
  for (const key of Object.keys(clean)) if (key.startsWith("variant") || ["colorReferenceImage", "colorReferenceCrop", "referenceImages", "trimHex", "trimColorName", "recolorTask"].includes(key)) delete clean[key];
  // 人工补充保留在同一份快照中；纽扣要求统一由专用开关决定，不能有第二个入口。
  if (!task.sampledStripe) task.requirements = normalizeRecolorRequirements(String(payload.extraRequirements || "")).split(/[；;。\n]/).map((line) => line.trim()).filter((line) => line && !isHardwarePart(line)).join("；").slice(0, 2000);
  task.protectedAreas = Array.isArray(payload.protectedAreas) ? payload.protectedAreas.filter((part): part is string => typeof part === "string" && !isButtonPart(part)).slice(0, 20) : [];
  return { ...clean, recolorRoundId: project.recolorRound?.id, recolorTask: task, colorName: color ? recolorColorName(color) : payload.colorName, hexColor: task.mainColor.hex, referenceImages: task.referenceImages };
}

export function originalRecolorButtonSource(jobs: Job[], image: string) {
  const seen = new Set<string>();
  let current = image;
  while (!seen.has(current)) {
    seen.add(current);
    const job = jobs.find((item) => item.workflow === "recolor" && item.outputImages.includes(current));
    if (!job) return current;
    const original = job.recolorButtonSourceImage || job.sourceModelImage || job.inputImages[0];
    if (!original) throw new Error("找不到最初的纽扣底图，不能把旧复色结果当作原色继续生成");
    current = original;
  }
  throw new Error("原始纽扣图片记录循环，无法安全保护原色，请重新选择姿势底图");
}

export function recolorButtonRule(task: RecolorTask, sourceIndex = 1) {
  return task.buttons.mode === "preserve"
    ? `纽扣不在改色清单中。每颗纽扣的颜色、材质、光泽、形状、大小、数量与位置，全部保持第${sourceIndex}张底图原样；布料染色不得覆盖纽扣。颜色参考图和其他结果中的纽扣颜色一律忽略。`
    : `本次明确允许纽扣只改颜色：${task.buttons.colorName}（${task.buttons.hex}）。纽扣的材质、光泽、形状、大小、数量和位置仍保持第1张底图；不得使用参考图、旧说明或衣身颜色替代本次指定色。`;
}

export function recolorTaskRules(task: RecolorTask, buttonSourceIndex = 1) {
  const area = recolorScopeAreaForDisplay(task.area) || "整套服装";
  const scopeRule = `本次 mainBody 仅指${task.area}的主体面料。${protectedClothingForArea(area)}保持底图原色和外观，不能因参考图或主体目标色而一起改色。参考图不是结构依据，不能带入它的领型、抽绳、门襟、五金或其他设计。`;
  if (task.sampledStripe) {
    const { name, hex, regions } = task.sampledStripe;
    const target = regions.join("、") || "原图中属于同一配色的既有条纹";
    return `目标服装范围：${task.area}。${scopeRule}本次配色以参考图取样的条纹色 ${name}（${hex}）为准，只把${target}改成该色。保留条纹原有的位置、数量、宽度、间距、织纹与明暗层次。其余条纹、底布、领口、袖口、包边、印花、五金及一切未指定区域保持底图原色。人物、姿势、背景和光影保持底图原样。${recolorButtonRule(task, buttonSourceIndex)}`;
  }
  const list = task.partOnly
    ? task.parts.map((part) => `${part.part}${part.location ? `（${part.location}）` : ""}=${part.colorName}${part.hex ? `（${part.hex}）` : ""}`).join("；") || "仅本次指定的纽扣"
    : Object.entries(task.colorMap).map(([part, value]) => `${part}=${value}`).join("；") || task.mainColor.hex || task.mainColor.name;
  return `目标服装范围：${task.area}。${scopeRule}\n${task.partOnly ? "只修改这些部位，其余面料和主体色保持底图" : `只修改${task.area}面料颜色；该范围内没有单独配色的布质部位与主体面料同色`}：${list}。${task.referenceRegionsVerified ? "\n上述清单由本次色款参考图逐部位识别。主体取色只约束主体；蕾丝纱线、花边、包边、每道条纹、刺绣和拼接必须各用清单中的对应颜色，即使与底图不同也要改到位。不得保留与清单不符的底图旧边饰色，也不得把所有部位染成主色。只改这些区域的颜色，保留原有花纹、镂空、宽度、位置、数量和材质。" : ""}\n${task.partOnly ? "主体不在局部清单中时不得改主体色。" : `主体色${task.mainColor.authority === "selected" ? "按本次人工色号" : "按当前颜色参考图可见面料，色号仅辅助"}：${task.mainColor.name}（${task.mainColor.hex}）。`}\n${recolorButtonRule(task, buttonSourceIndex)}\n拉链、其他五金、非服装配饰、人物、姿势、背景、构图、光影保持第1张底图。${task.occlusion === "visible_only" ? "看不清的局部配色不得猜测。" : "统一色的遮挡区域只延续主体面料色。"}${task.protectedAreas?.length ? `\n额外保护这些区域的结构、材质和纹理：${task.protectedAreas.join("、")}。面料颜色仍只按上述唯一配色清单执行。` : ""}${task.requirements ? `\n本次人工补充（不能覆盖上述配色清单）：${task.requirements}` : ""}`;
}
