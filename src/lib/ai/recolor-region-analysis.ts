import "server-only";
import { createHash } from "node:crypto";
import type { ColorVariantColorProfile, TargetColor } from "../db";
import { getProject, updateProjectWith } from "../db";
import { analyzeColorVariantReferences } from "../color-variant";
import { buildColorMap } from "../color-variant-map";
import { selectedRecolorMainColor } from "../color-sets";
import { activeIndependentReference } from "../recolor-reference-source";
import { needsReferenceRegionAnalysis, referenceEvidenceIssues, RECOLOR_REGION_ANALYSIS_VERSION } from "../recolor-region-evidence";
import { isHardwarePart } from "../recolor-task";
import { localImage } from "./storage";
import { resolveProductAnalysisModel } from "./provider-settings";
import { filterRecolorMapToArea } from "../recolor-scope";
import { colorDistance } from "../color-palette";

const source = (color: TargetColor) => activeIndependentReference(color)?.path || color.cropImage;
const fingerprint = (color: TargetColor) => JSON.stringify([source(color), selectedRecolorMainColor(color), color.colorSelectionMode, color.partRecolor, color.sampledStripe]);
const pending = new Map<string, Promise<ColorVariantColorProfile>>();

/** 每个色款先观察自己的参考图，再生成；同一参考只识别一次，不让底图旧配色混入。 */
export async function ensureRecolorRegionAnalysis(projectId: string, colorId: string,
  analyze: typeof analyzeColorVariantReferences = analyzeColorVariantReferences,
  context?: { roundId?: string; area?: string }) {
  const project = await getProject(projectId);
  const color = project?.targetColors?.find(item => item.id === colorId);
  if (!project || !color) throw new Error("复色商品或颜色款不存在");
  if (context?.roundId && project.recolorRound?.id !== context.roundId) throw new Error("复色轮次已变化，旧识别结果不会写入新一轮");
  if (!needsReferenceRegionAnalysis(color)) return color;
  const image = source(color)!;
  const hash = createHash("sha256").update(await localImage(image)).digest("hex");
  const runtime = analyze === analyzeColorVariantReferences ? await resolveProductAnalysisModel() : undefined;
  const identity = runtime ? `${runtime.id}:${runtime.model}:${runtime.baseUrl}` : "injected-analysis";
  const signature = `${RECOLOR_REGION_ANALYSIS_VERSION}:${context?.roundId || "legacy"}:${context?.area || "整套服装"}:${identity}:${image}:${hash}`;
  if (color.referenceRegionAnalysis?.signature === signature && color.referenceRegionAnalysis.version === RECOLOR_REGION_ANALYSIS_VERSION) return color;
  const key = `${projectId}:${colorId}:${signature}`;
  let work = pending.get(key);
  if (!work) {
    const active = activeIndependentReference(color);
    work = analyze([{ id: active?.id || color.id, path: image, hash, role: "primary", isPrimary: true, uploadedAt: active?.uploadedAt || "" }], { area: context?.area, runtime });
    pending.set(key, work);
  }
  let profile: ColorVariantColorProfile;
  try { profile = await work; } finally { if (pending.get(key) === work) pending.delete(key); }
  const map = filterRecolorMapToArea(buildColorMap(profile, selectedRecolorMainColor(color)), context?.area || "整套服装");
  const regions = Object.entries(map).filter(([part]) => part !== "mainBody" && !isHardwarePart(part));
  const needsLace = color.colorRegions?.some(region => /蕾丝|lace/i.test(region.part));
  const fabricColors = profile.referenceEvidence?.fabricColors;
  const uniform = fabricColors ? fabricColors === "uniform" : profile.isUniformColor;
  const observedMap = filterRecolorMapToArea(buildColorMap(profile), context?.area || "整套服装");
  const observedPrimary = profile.primaryHex;
  const hasDistinctFabricColor = observedPrimary && Object.entries(observedMap).some(([part, value]) =>
    part !== "mainBody" && !isHardwarePart(part) && /^#[0-9a-f]{6}$/i.test(value) &&
    colorDistance(observedPrimary, value) >= 12,
  );
  const issues = [
    ...((profile.confidence ?? 0) < .8 ? ["当前可见配色的识别把握不足"] : []),
    ...referenceEvidenceIssues(profile),
    ...(profile.conflicts || []),
    ...(!map.mainBody ? ["当前色款缺少可靠的主体颜色"] : []),
    ...(!regions.length && uniform !== true ? ["尚未确认面料为统一单色，也没有可靠的局部配色"] : []),
    ...(uniform && hasDistinctFabricColor ? ["识别为统一单色，但清单中有独立的面料辅色，请核对"] : []),
    ...(needsLace && !regions.some(([part]) => /蕾丝|lace/i.test(part)) ? ["参考图中需要核对的蕾丝纱线颜色没有可靠证据"] : []),
  ];
  if (issues.length) {
    await updateProjectWith(projectId, current => {
      if (context?.roundId && current.recolorRound?.id !== context.roundId) throw new Error("复色轮次已变化，旧识别结果不会写入新一轮");
      return { targetColors: current.targetColors!.map(item => item.id === colorId && fingerprint(item) === fingerprint(color) ? {
        ...item, referenceRegionReview: { roundId: context?.roundId, image, model: runtime?.model, area: context?.area, profile, issues, analyzedAt: new Date().toISOString() },
      } : item) };
    });
    throw new Error(`颜色款“${color.userConfirmedName || color.name}”的本轮配色尚未可靠识别：${issues.join("；")}；请核对当前色款参考，图片生成尚未提交`);
  }
  const updated = await updateProjectWith(projectId, current => {
    const latest = current.targetColors?.find(item => item.id === colorId);
    if (!latest || fingerprint(latest) !== fingerprint(color) || (context?.roundId && current.recolorRound?.id !== context.roundId)) throw new Error("颜色识别期间参考图、轮次或目标配色已变化，请按当前色款重新生成；图片生成尚未提交");
    return { targetColors: current.targetColors!.map(item => item.id !== colorId ? item : {
      ...item, referenceRegionAnalysis: { version: RECOLOR_REGION_ANALYSIS_VERSION, image, signature, profile, analyzedAt: new Date().toISOString() },
      referenceRegionReview: undefined,
      colorMap: map,
      isUniformColor: uniform,
      colorRegions: regions.map(([part, hex]) => ({ part, hex: /^#[0-9a-f]{6}$/i.test(hex) ? hex : undefined, colorName: part, confidence: profile.confidence! })),
    }) };
  });
  return updated.targetColors!.find(item => item.id === colorId)!;
}
