import { z } from "zod";
import type { ColorVariantColorProfile, Job, PartColorOverride, Project, TargetColor } from "./db";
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
import { colorDistance } from "./color-palette";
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
  mode: z.enum(["preserve", "follow_body", "change"]).optional(),
  colorName: z.string().trim().max(40).optional(),
  hex: z.string().regex(/^#[0-9a-f]{6}$/i, "请填写有效的纽扣目标色号").optional(),
});
export type ButtonColorChange = z.infer<typeof buttonColorChangeSchema>;
export const isButtonPart = (part: string) => /纽扣|鈕扣|扣子|盘扣|盤扣|布扣|包扣|frog\s*buttons?|buttons?|buttonColors?/i.test(part);
export const isHardwarePart = (part: string) => isButtonPart(part) || /五金|拉链|拉鍊|zipper|hardware|metalFastener/i.test(part);

export type RecolorButtonPolicy =
  | { mode: "preserve" }
  | { mode: "follow_body"; colorName: string; hex: string; source: "manual" | "reference" }
  | { mode: "change"; colorName: string; hex: string; source: "manual" | "reference" };

/** 目标色款结构化规范快照：绑定唯一色款、变色/保留区域、盘扣策略、可见材质特征与不确定/冲突项。 */
export type RecolorVariantSpec = {
  targetColorId: string;
  version: number;
  referenceImages: string[];
  changedRegions: Array<{ part: string; colorName: string; hex?: string; source: "manual" | "reference" | "plan" }>;
  preservedRegions: string[];
  buttonPolicy: RecolorButtonPolicy["mode"];
  materialObservations?: string;
  uncertainties: string[];
  conflicts: string[];
};

/** 本次唯一配色清单。不包含旧色款的描述、材质推测或旧局部换色指令。 */
export type RecolorTask = {
  version: 1;
  roundId?: string;
  area: string;
  executionMode?: RecolorExecutionMode;
  regionPlanSnapshot?: RecolorVariantPlan;
  variantSpec?: RecolorVariantSpec;
  mainColor: { name: string; hex: string; authority: "selected" | "reference" };
  referenceImages: string[];
  colorMap: Record<string, string>;
  parts: PartColorOverride[];
  partOnly: boolean;
  sampledStripe?: TargetColor["sampledStripe"];
  buttons: RecolorButtonPolicy;
  occlusion: "visible_only" | "extend_uniform";
  requirements?: string;
  specialSurfaceFinish: boolean;
  protectedAreas?: string[];
  referenceRegionsVerified?: boolean;
};

type ObservedButtonEvidence = {
  colorName: string;
  hex?: string;
  matchesBody?: boolean;
};

function extractObservedButtonEvidence(profile?: ColorVariantColorProfile): ObservedButtonEvidence | undefined {
  if (!profile?.buttonColors) return undefined;
  const raw = profile.buttonColors as unknown;
  const items = Array.isArray(raw) ? raw : typeof raw === "object" ? [raw] : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const record = item as { colorName?: unknown; hex?: unknown; part?: unknown };
    const colorName = typeof record.colorName === "string" ? record.colorName.trim() : "";
    const hex = typeof record.hex === "string" && isValidHex6(record.hex) ? normalizeHexColor(record.hex) : undefined;
    if (!colorName && !hex) continue;
    const matchesBody = /同色|随衣身|与衣身|包布|布扣|同面料/.test(colorName);
    return { colorName: colorName || hex || "", hex, matchesBody };
  }
  return undefined;
}

export function resolveButtonPolicy(
  value: unknown,
  context?: {
    mainColorName?: string;
    mainHex?: string;
    profile?: ColorVariantColorProfile;
  },
): RecolorButtonPolicy {
  const raw = value as ButtonColorChange | undefined;
  if (raw && raw.mode === "preserve") {
    return { mode: "preserve" };
  }
  if (raw && raw.mode === "follow_body") {
    const mainHex = context?.mainHex && isValidHex6(context.mainHex) ? normalizeHexColor(context.mainHex) : "";
    if (!mainHex) {
      throw new Error("已选择盘扣/纽扣随衣身变色，请先确认当前色款的主体颜色");
    }
    return {
      mode: "follow_body",
      colorName: context?.mainColorName || mainHex,
      hex: mainHex,
      source: "manual",
    };
  }
  if (raw && (raw.enabled === true || raw.mode === "change")) {
    const setting = buttonColorChangeSchema.parse(raw);
    if (!setting.hex) throw new Error("已开启纽扣改色，请先指定本次纽扣目标颜色；不会沿用旧颜色");
    return {
      mode: "change",
      colorName: setting.colorName || setting.hex,
      hex: setting.hex.toUpperCase(),
      source: "manual",
    };
  }

  // 用户未显式锁定“保留原扣”时，按当前目标色款参考图的真实盘扣/纽扣识别证据决定：
  // 1) 参考图盘扣与目标衣身同色（Lab 距离 <= 12 或明确标注同色）→ follow_body，绝不恢复旧色像素；
  // 2) 参考图盘扣为明确撞色（如米白衣身配红盘扣）→ change 为该目标色，绝不恢复旧色像素。
  const observed = extractObservedButtonEvidence(context?.profile);
  const mainHex = context?.mainHex && isValidHex6(context.mainHex) ? normalizeHexColor(context.mainHex) : "";
  if (observed) {
    if (observed.matchesBody && mainHex) {
      return {
        mode: "follow_body",
        colorName: context?.mainColorName || mainHex,
        hex: mainHex,
        source: "reference",
      };
    }
    if (observed.hex) {
      if (mainHex && colorDistance(observed.hex, mainHex) <= 12) {
        return {
          mode: "follow_body",
          colorName: context?.mainColorName || mainHex,
          hex: mainHex,
          source: "reference",
        };
      }
      return {
        mode: "change",
        colorName: observed.colorName || observed.hex,
        hex: observed.hex,
        source: "reference",
      };
    }
  }

  return { mode: "preserve" };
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
  const plan = ensureColorVariantPlan(color);
  const hasPartOrPlan = usesPartRecolor(color) || Boolean(color.regionPlan?.regions?.length);
  const executionMode: RecolorExecutionMode = hasPartOrPlan ? plan.mode : "uniform_body";
  const partOnly = hasPartOrPlan && executionMode === "part_only";
  const rawPlanParts = hasPartOrPlan ? planRegionsToPartOverrides(plan.regions) : [];
  const parts = rawPlanParts.filter((part) => !isButtonPart(`${part.part} ${part.location || ""}`));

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

  const activeProfile = color.referenceRegionAnalysis?.profile || color.colorProfile;
  const buttons = resolveButtonPolicy(color.buttonColorChange, {
    mainColorName: effectiveMainName,
    mainHex: effectiveMainHex,
    profile: partOnly ? undefined : activeProfile,
  });

  if (partOnly && !parts.length && buttons.mode === "preserve")
    throw new Error("局部换色清单只包含纽扣。如需改纽扣，请开启“本次也修改纽扣颜色”并指定目标色；否则请选择服装面料部位");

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

  const materialObservations = [
    color.materialFeatures?.trim(),
    activeProfile?.fabricAppearance?.trim(),
  ].filter(Boolean).join("；") || undefined;
  const specialSurfaceFinish = hasSpecialSurfaceFinish(materialObservations || color.materialFeatures);
  const useVerifiedColorOnly = color.colorSelectionMode === "uniform_override" && color.structureMode !== "explicit_variant" &&
    evidence.regionsAnalyzed && color.referenceRegionAnalysis?.profile.referenceEvidence?.fabricColors === "uniform" &&
    mainAuthority === "selected" && /^#[0-9a-f]{6}$/i.test(effectiveMainHex) &&
    !partOnly && executionMode === "uniform_body" && !specialSurfaceFinish && Object.keys(colorMap).every(part => part === "mainBody");

  const filteredColorMap = filterRecolorMapToArea(colorMap, area);
  const uncertainties: string[] = [];
  const conflicts: string[] = [...(activeProfile?.conflicts || [])];
  if (!materialObservations) uncertainties.push("当前色款缺少可见材质/光泽描述，默认保持母图材质特征");
  if (
    mainAuthority === "selected" &&
    effectiveMainHex &&
    activeProfile?.primaryHex &&
    isValidHex6(activeProfile.primaryHex) &&
    colorDistance(effectiveMainHex, activeProfile.primaryHex) > 18
  ) {
    conflicts.push(
      `人工确认主色（${effectiveMainHex}）与参考图识别主色（${activeProfile.primaryHex}）差异较大，本次按人工确认色执行`,
    );
  }
  const changedRegions: RecolorVariantSpec["changedRegions"] = partOnly
    ? parts.map((item) => ({
        part: item.location ? `${item.part}（${item.location}）` : item.part,
        colorName: item.colorName,
        hex: item.hex,
        source: item.source === "manual" ? "manual" : "plan",
      }))
    : Object.entries(filteredColorMap).map(([part, value]) => ({
        part,
        colorName: part === "mainBody" ? effectiveMainName : value,
        hex: isValidHex6(value) ? normalizeHexColor(value) : undefined,
        source: part === "mainBody" && mainAuthority === "selected" ? "manual" : "reference",
      }));
  if (buttons.mode === "follow_body" || buttons.mode === "change") {
    changedRegions.push({
      part: "盘扣/纽扣",
      colorName: buttons.colorName,
      hex: buttons.hex,
      source: buttons.source,
    });
  }
  const preservedRegions: string[] = ["人物、皮肤、头发、背景与构图"];
  if (buttons.mode === "preserve") preservedRegions.push("原始纽扣/盘扣（明确保留底图原色）");
  preservedRegions.push("拉链、金属五金与未指定配饰");

  const variantSpec: RecolorVariantSpec = {
    targetColorId: color.id || "",
    version: 1,
    referenceImages: useVerifiedColorOnly ? [] : [...evidence.images],
    changedRegions,
    preservedRegions,
    buttonPolicy: buttons.mode,
    materialObservations,
    uncertainties,
    conflicts,
  };

  return {
    version: 1, area,
    executionMode,
    ...(hasPartOrPlan ? { regionPlanSnapshot: plan } : {}),
    variantSpec,
    mainColor: { name: effectiveMainName, hex: effectiveMainHex, authority: mainAuthority },
    referenceImages: useVerifiedColorOnly ? [] : [...evidence.images],
    colorMap: filteredColorMap, parts: structuredClone(parts), partOnly, buttons,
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
  if (task.buttons.mode === "preserve") {
    return `纽扣/盘扣不在改色清单中。每颗纽扣的颜色、材质、光泽、形状、大小、数量与位置，全部保持第${sourceIndex}张底图原样；布料染色不得覆盖纽扣。颜色参考图和其他结果中的纽扣颜色一律忽略。`;
  }
  if (task.buttons.mode === "follow_body") {
    return `本次盘扣/纽扣必须随衣身同步变色为 ${task.buttons.colorName}（${task.buttons.hex}）。所有可见姿势中的盘扣/纽扣均需彻底去除旧色款残留颜色（严禁残留旧红色或其他旧底色），同时保持原有盘扣编结形状、材质光泽、明暗层次、数量与位置；背面或被遮挡不可见的姿势不得强行画出盘扣。`;
  }
  return `本次明确要求盘扣/纽扣改为指定颜色：${task.buttons.colorName}（${task.buttons.hex}）。所有可见姿势中的盘扣/纽扣均须统一呈现该颜色，严禁残留底图旧扣色，也不得误染成衣身主色；盘扣/纽扣的材质、光泽、形状、大小、数量和位置保持第1张底图，不可见的背面姿势不强行画出。`;
}

export function recolorTaskRules(task: RecolorTask, buttonSourceIndex = 1) {
  const area = recolorScopeAreaForDisplay(task.area) || "整套服装";
  const scopeRule = `本次 mainBody 仅指${task.area}的主体面料。${protectedClothingForArea(area)}保持底图原色和外观，不能因参考图或主体目标色而一起改色。参考图不是结构依据，不能带入它的领型、抽绳、门襟、五金或其他设计。`;
  const noResidueRule = `【严格控制原色残留】在本次明确需要变色的服装区域内，不得残留属于旧色款的底色、边缘漏染、接缝旧色或旧配件颜色；同时必须保留自然明暗、褶皱、缎面反光和材质层次，严禁将服装涂抹成毫无层次的纯色色块。`;
  const materialRule = task.variantSpec?.materialObservations
    ? `\n可见材质特征：${task.variantSpec.materialObservations}（严格保持真实光泽、织纹、褶皱与垂坠层次）。`
    : "";
  if (task.sampledStripe) {
    const { name, hex, regions } = task.sampledStripe;
    const target = regions.join("、") || "原图中属于同一配色的既有条纹";
    return `目标服装范围：${task.area}。${scopeRule}${noResidueRule}本次配色以参考图取样的条纹色 ${name}（${hex}）为准，只把${target}改成该色。保留条纹原有的位置、数量、宽度、间距、织纹与明暗层次。其余条纹、底布、领口、袖口、包边、印花、五金及一切未指定区域保持底图原色。人物、姿势、背景和光影保持底图原样。${recolorButtonRule(task, buttonSourceIndex)}`;
  }
  const list = task.partOnly
    ? task.parts.map((part) => `${part.part}${part.location ? `（${part.location}）` : ""}=${part.colorName}${part.hex ? `（${part.hex}）` : ""}`).join("；") || "仅本次指定的纽扣"
    : Object.entries(task.colorMap).map(([part, value]) => `${part}=${value}`).join("；") || task.mainColor.hex || task.mainColor.name;
  return `目标服装范围：${task.area}。${scopeRule}\n${noResidueRule}${materialRule}\n${task.partOnly ? "只修改这些部位，其余面料和主体色保持底图" : `只修改${task.area}面料颜色；该范围内没有单独配色的布质部位与主体面料同色`}：${list}。${task.referenceRegionsVerified ? "\n上述清单由本次色款参考图逐部位识别。主体取色只约束主体；蕾丝纱线、花边、包边、每道条纹、刺绣和拼接必须各用清单中的对应颜色，即使与底图不同也要改到位。不得保留与清单不符的底图旧边饰色，也不得把所有部位染成主色。只改这些区域的颜色，保留原有花纹、镂空、宽度、位置、数量和材质。" : ""}\n${task.partOnly ? "主体不在局部清单中时不得改主体色。" : `主体色${task.mainColor.authority === "selected" ? "按本次人工色号" : "按当前颜色参考图可见面料，色号仅辅助"}：${task.mainColor.name}（${task.mainColor.hex}）。`}\n${recolorButtonRule(task, buttonSourceIndex)}\n拉链、其他五金、非服装配饰、人物、姿势、背景、构图、光影保持第1张底图。${task.occlusion === "visible_only" ? "看不清的局部配色不得猜测。" : "统一色的遮挡区域只延续主体面料色。"}${task.protectedAreas?.length ? `\n额外保护这些区域的结构、材质和纹理：${task.protectedAreas.join("、")}。面料颜色仍只按上述唯一配色清单执行。` : ""}${task.requirements ? `\n本次人工补充（不能覆盖上述配色清单）：${task.requirements}` : ""}`;
}
