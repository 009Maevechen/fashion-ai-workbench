import type { ColorVariantColorProfile, TargetColor } from "./db";
import { isComplexColorway } from "./color-sets";

export const RECOLOR_REGION_ANALYSIS_VERSION = "reference-regions-v3-target-isolation";

/** 只使用状态字段判断是否缺少证据。相邻衣物等观察不参与通过/失败判定。 */
export function referenceEvidenceIssues(profile: ColorVariantColorProfile) {
  const evidence = profile.referenceEvidence;
  if (!evidence) return [];
  const issues: string[] = [];
  if (evidence.targetIsolation === "ambiguous") issues.push("参考图中目标色款和相邻衣物无法可靠分开");
  if (evidence.fabricColors === "uncertain") issues.push("目标面料存在尚未确认的局部配色");
  else if (profile.isUniformColor !== undefined && profile.isUniformColor !== (evidence.fabricColors === "uniform"))
    issues.push("统一单色与局部配色的识别结论相互矛盾");
  return issues;
}

/** 取主色不能清除同一参考图中蕾丝、条纹、包边等独立配色。 */
export function needsReferenceRegionAnalysis(color: TargetColor) {
  return Boolean(!color.sampledStripe && !color.partRecolor?.enabled &&
    Boolean(color.cropImage || color.referenceImages?.length) &&
    (Boolean(color.recolorRoundId) || color.isUniformColor === false || isComplexColorway(color) ||
      color.colorRegions?.some(region => /蕾丝|lace/i.test(region.part)) ||
      color.colorProfile?.trimColors?.length || color.colorProfile?.secondaryColors?.length || color.colorProfile?.printColors?.length ||
      Object.keys(color.colorMap || {}).some(part => /蕾丝|包边|条纹|拼接|印花|lace|trim|stripe|piping|embroidery|print|panel/i.test(part))));
}

export function currentReferenceRegionProfile(color: TargetColor | undefined, image: string | undefined): ColorVariantColorProfile | undefined {
  const analysis = color?.referenceRegionAnalysis;
  return analysis && analysis.version === RECOLOR_REGION_ANALYSIS_VERSION && analysis.image === image
    ? analysis.profile : undefined;
}

export type RecolorRegionCheck = { part: string; matched: boolean; reason?: string };
export function auditRecolorRegions(colorMap: Record<string, string>, raw: unknown): RecolorRegionCheck[] {
  if (!Array.isArray(raw)) throw new Error("复色质检缺少逐区域配色验收，不能判为通过");
  return Object.keys(colorMap).map(part => {
    const matches = raw.filter(item => item && typeof item === "object" && item.part === part);
    if (matches.length !== 1 || typeof matches[0].matched !== "boolean") throw new Error(`复色质检没有完整核对“${part}”的目标色，不能判为通过`);
    return { part, matched: matches[0].matched, reason: typeof matches[0].reason === "string" ? matches[0].reason.slice(0, 120) : undefined };
  });
}
