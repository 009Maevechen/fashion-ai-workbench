import type { GarmentDetailLock, GarmentDetailReference } from "./db";

/** 识别、生成、验收使用相同的证据边界，避免错误识别成为自我验证的答案。 */
export const GARMENT_VISUAL_EVIDENCE_RULE = `【图片事实优先，文字必须逐项核实】产品主图决定选定款式、颜色款和整件结构；正面、背面、侧面图分别证明对应视角；特写只证明框内局部。细节锁、自动说明和历史生成描述都是辅助文字，不是图片事实，置信度高也不能推翻可见画面。文字与图不一致时放弃错误文字，按图复刻；同一部位的图片证据确实互相矛盾或看不清时明确交给人工确认，不得自行融合。
【整件数量与局部数量分开】整件扣子、口袋、条纹总数必须从能看到完整范围的主图或完整正面/背面图逐个核对。局部特写或其备注中的数量默认只表示框内可见数量，不能直接当作整件总数；不得因为局部少拍到一颗扣子，就从结果中删掉那颗。扣子形状、大小、表面工艺由清晰特写补充，颜色仍按选定颜色款，不凭高光猜成金属金色。
【结构分开核实】领片的翻折、领尖、领座分别看图，翻领、立领等不同领型不得互换；袖窿与后背覆盖分别看正背面，不把无袖推断成露背；上衣下摆、左右尖角、开衩、分割线与裤腰分别核对，不把腰部重叠当成上下装缝合，不把两件套画成连体衣。只保留图片确实显示的结构，不套用这些例子。`;

export function garmentReferenceScope(reference: GarmentDetailReference) {
  return ["front", "back", "side"].includes(reference.role)
    ? "只核对本视角真实可见结构；整件数量仅在完整范围可见时成立"
    : "只核对框内局部；备注中的数量不代表整件总数，不能覆盖完整视图";
}

/** 同一份备注同时进入识别和生成，且保留它对应的视角/部位。 */
export function garmentReferenceNoteEvidence(references: GarmentDetailReference[]) {
  return references.flatMap((reference) => reference.note
    ? [`${reference.label}（${garmentReferenceScope(reference)}）：${reference.note}`]
    : []).join("\n");
}

/** 只有局部特写佐证的数量不能成为整件总数硬约束。保留其他结构事实。 */
export function reconcilePartialGarmentCounts(input: Pick<GarmentDetailLock, "fields" | "protectedDetails">) {
  const fields = { ...input.fields };
  const issues: string[] = [];
  const unsupported: RegExp[] = [];
  const countFields = [
    ["buttonCount", "扣子", /扣子|纽扣|颗.*扣|粒.*扣|枚.*扣|button/i],
    ["pocketCount", "口袋", /口袋|贴袋|pocket/i],
    ["stripeCount", "条纹", /条纹|条杠|stripe/i],
  ] as const;
  for (const [key, label, pattern] of countFields) {
    const field = fields[key];
    if (field?.visibility !== "visible" || !field.sourceRoles.length ||
      field.sourceRoles.some((role) => ["garment_primary", "front", "back", "manual_confirmed_profile"].includes(role)) ||
      !/[0-9一二三四五六七八九十两]/.test(field.value)) continue;
    fields[key] = { ...field, value: "局部可见数量不能确认整件总数", confidence: 0, visibility: "not_visible" };
    issues.push(`${label}数量仅有局部特写依据，未当作整件总数；请按完整产品视图核实`);
    unsupported.push(pattern);
  }
  return {
    fields,
    protectedDetails: input.protectedDetails.filter((detail) =>
      !(/[0-9一二三四五六七八九十两]/.test(detail) && unsupported.some((pattern) => pattern.test(detail)))),
    issues,
  };
}

const TRYON_REQUIRED_DETAIL_CHECKS = [
  "singleSourceGarment", "silhouette", "material", "texture", "construction", "details", "color",
  "buttons", "pockets", "stripesTrimStitching", "graphics", "necklineSleeveHem", "symmetry", "extraDesigns", "missingDesigns",
] as const;

/** 换装不能因为模型漏答细节检查而沿用通用 schema 的默认通过值。 */
export function assertCompleteTryonDetailChecks(value: unknown) {
  const checks = value && typeof value === "object" && "checks" in value ? value.checks : undefined;
  const missing = TRYON_REQUIRED_DETAIL_CHECKS.filter((key) =>
    !checks || typeof checks !== "object" || !Object.hasOwn(checks, key) || typeof (checks as Record<string, unknown>)[key] !== "boolean");
  if (missing.length)
    throw new Error(`换装细节质检未完整返回：${missing.join("、")}；未将未检查项默认判为通过，未自动重新生成`);
}
