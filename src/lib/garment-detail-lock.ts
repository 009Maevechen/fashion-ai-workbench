import crypto from "node:crypto";
import { GARMENT_DETAIL_NOTE_MAX_LENGTH, normalizeGarmentDetailNote } from "./garment-detail-note";
import { GARMENT_VISUAL_EVIDENCE_RULE, garmentReferenceScope } from "./garment-evidence-policy";
import { getConfirmedButtonCount } from "./garment-button-count";
import type {
  GarmentDetailLock,
  GarmentDetailLockFieldKey,
  GarmentDetailLockValue,
  GarmentDetailReference,
  ProductAssetEvidence,
  ProductDetailAssetKey,
  Project,
} from "./db";

export const GARMENT_DETAIL_FIELD_KEYS = [
  "category",
  "subcategory",
  "fit",
  "silhouette",
  "length",
  "neckline",
  "sleeve",
  "placket",
  "buttonCount",
  "buttonPosition",
  "buttonShape",
  "buttonColor",
  "pocketCount",
  "pocketPosition",
  "pocketShape",
  "stripeCount",
  "stripePosition",
  "stripes",
  "trim",
  "edgeDetail",
  "stitching",
  "print",
  "embroidery",
  "paneling",
  "fabricTexture",
  "fabricGloss",
  "drape",
  "drawstring",
  "waistband",
  "trouserShape",
  "slit",
  "hem",
  "symmetry",
  "otherDetails",
] as const satisfies readonly GarmentDetailLockFieldKey[];

export const GARMENT_DETAIL_FIELD_LABELS: Record<
  GarmentDetailLockFieldKey,
  string
> = {
  category: "商品类别",
  subcategory: "商品子类",
  fit: "版型",
  silhouette: "廓形",
  length: "衣长/裤长",
  neckline: "领口",
  sleeve: "袖型/袖口",
  placket: "门襟",
  buttonCount: "扣子数量",
  buttonPosition: "扣子位置",
  buttonShape: "扣子形状",
  buttonColor: "扣子颜色与材质",
  pocketCount: "口袋数量",
  pocketPosition: "口袋位置",
  pocketShape: "口袋形状",
  stripeCount: "条纹数量",
  stripePosition: "条纹位置",
  stripes: "条纹布局",
  trim: "包边",
  edgeDetail: "边缘与微观纹理（齿痕/锯齿/波浪/花边/珠边）",
  stitching: "车线",
  print: "印花",
  embroidery: "刺绣",
  paneling: "拼接",
  fabricTexture: "面料纹理与垂感",
  fabricGloss: "面料光泽",
  drape: "垂感",
  drawstring: "抽绳",
  waistband: "腰头",
  trouserShape: "裤型",
  slit: "开叉",
  hem: "下摆/裤脚",
  symmetry: "左右结构",
  otherDetails: "其他关键设计细节",
};

const REFERENCE_DEFINITIONS = [
  ["productFrontImage", "front", "产品正面图", 100],
  ["productBackImage", "back", "产品背面图", 96],
  ["productSideImage", "side", "产品侧面图", 95],
  ["buttonCloseupImage", "buttons", "纽扣特写", 94],
  ["pocketCloseupImage", "pockets", "口袋特写", 93],
  ["necklineCloseupImage", "neckline", "领口特写", 92],
  ["sleeveCloseupImage", "sleeve", "袖口特写", 91],
  ["hemCloseupImage", "hem", "下摆/裤脚特写", 90],
  ["printCloseupImage", "print", "印花/刺绣特写", 89],
  ["fabricTextureImage", "fabric", "面料特写", 88],
  ["stitchingCloseupImage", "stitching", "车线特写", 87],
  ["productDetailImage", "structure_detail", "综合结构细节图", 86],
] as const;

export { GARMENT_DETAIL_NOTE_MAX_LENGTH, normalizeGarmentDetailNote };

export function collectGarmentDetailReferences(
  project: Project,
  primaryImage: string,
): GarmentDetailReference[] {
  const seen = new Set([primaryImage]);
  const references: GarmentDetailReference[] = [];
  for (const [assetKey, role, label, priority] of REFERENCE_DEFINITIONS) {
    const image = project.assets[assetKey];
    if (!image || seen.has(image)) continue;
    const evidence = project.assetEvidence?.[assetKey];
    // AI 只负责给出第一版裁图。用户没有确认前，它不能成为换装的硬约束证据。
    if (evidence?.source === "ai_crop" && !evidence.confirmed) continue;
    seen.add(image);
    const humanPriority =
      evidence?.source === "manual_crop"
        ? 200
        : evidence?.source === "manual"
          ? 180
          : evidence?.source === "ai_crop" && evidence.confirmed
            ? 120
            : 0;
    const sourceLabel =
      evidence?.source === "manual_crop"
        ? "用户从主图框选确认"
        : evidence?.source === "manual"
          ? "用户上传确认"
          : evidence?.source === "ai_crop" && evidence.confirmed
            ? "AI裁图并经用户确认"
            : "历史已保存素材";
    const note = normalizeGarmentDetailNote(evidence?.note);
    references.push({
      role,
      label: `${label}（${sourceLabel}）`,
      image,
      priority: priority + humanPriority,
      ...(note ? { note } : {}),
    });
  }
  // Seedream 多图输入总数最多按 10 张控制：模特 + 主服装 + 最多 8 张细节证据。
  return references.sort((a, b) => b.priority - a.priority).slice(0, 8);
}

/**
 * AI 裁图必须由用户确认或替换后才允许进入换装。返回待确认的真实素材名称，
 * 供服务端在生成前阻止“识别了但静默不用”的情况。
 */
export function pendingAiGarmentDetailLabels(project: Project) {
  return REFERENCE_DEFINITIONS.flatMap(([assetKey, , label]) => {
    const evidence = project.assetEvidence?.[assetKey];
    return project.assets[assetKey] &&
      evidence?.source === "ai_crop" &&
      !evidence.confirmed
      ? [label]
      : [];
  });
}

/**
 * 把用户已经逐张检查过的细节证据一次性写成确认状态。先完整校验，避免批量操作只成功一部分。
 */
export function confirmGarmentDetailEvidence(
  project: Project,
  assetKeys: ProductDetailAssetKey[],
  reviewedAt: string,
): Partial<Record<ProductDetailAssetKey, ProductAssetEvidence>> {
  const keys = [...new Set(assetKeys)];
  if (!keys.length) throw new Error("没有需要确认的细节图");
  for (const assetKey of keys) {
    if (!project.assets[assetKey])
      throw new Error("该补充素材还没有可确认的图片");
    if (!project.assetEvidence?.[assetKey])
      throw new Error("该补充素材没有可确认的来源信息，请重新上传或从主图框选");
  }
  const confirmed = { ...(project.assetEvidence || {}) };
  for (const assetKey of keys) {
    const evidence = project.assetEvidence![assetKey]!;
    confirmed[assetKey] = {
      ...evidence,
      needsReview: false,
      confirmed: true,
      reason:
        evidence.source === "ai_crop"
          ? "AI建议裁图已经用户人工确认"
          : evidence.reason,
      reviewedAt,
    };
  }
  return confirmed;
}

/** 确保细节证据既进入多图请求，也在提示词中有明确的逐图职责。 */
export function assertGarmentDetailReferencesApplied(args: {
  images: string[];
  prompt: string;
  references: GarmentDetailReference[];
  referenceBoardImage?: string;
}) {
  if (!args.references.length) return;
  const boardMissing =
    args.referenceBoardImage && !args.images.includes(args.referenceBoardImage);
  const missingImages = args.referenceBoardImage
    ? boardMissing
      ? args.references
      : []
    : args.references.filter((reference) => !args.images.includes(reference.image));
  const missingRoles = args.references.filter(
    (reference) => !args.prompt.includes(reference.label),
  );
  if (missingImages.length || missingRoles.length) {
    const missing = [
      ...missingImages.map((reference) => `${reference.label}未进入多图请求`),
      ...missingRoles.map((reference) => `${reference.label}未标注图片职责`),
    ];
    throw new Error(
      `换装已停止：已确认细节参考没有完整应用（${missing.join("；")}）`,
    );
  }
}

/** 识别规则版本；规则改动（例如新增涂层/箔面识别）后旧的识别结果要重新识别。 */
export const GARMENT_DETAIL_RULES_VERSION = "rules-v7-visual-evidence-scope";

export function garmentDetailSourceSignature(
  project: Project,
  primaryImage: string,
) {
  const references = collectGarmentDetailReferences(project, primaryImage);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ primaryImage, productType: project.productType, references, confirmedButtonCount: getConfirmedButtonCount(project.profile), rules: GARMENT_DETAIL_RULES_VERSION }))
    .digest("hex");
}

const ABSENCE_DETAIL_FIELDS = new Set<GarmentDetailLockFieldKey>([
  "placket", "buttonCount", "buttonPosition", "buttonShape", "buttonColor",
  "pocketCount", "pocketPosition", "pocketShape", "stripeCount",
  "stripePosition", "stripes", "trim", "edgeDetail", "stitching", "print",
  "embroidery", "paneling", "drawstring", "waistband", "slit",
  "otherDetails",
]);

/** 不可见/低置信度是未知，不等于没有；明确不存在也是必须保留的产品事实。 */
export function garmentDetailFieldFacts(lock: GarmentDetailLock) {
  return GARMENT_DETAIL_FIELD_KEYS.flatMap((key) => {
    const field = lock.fields[key];
    if (!field || field.confidence < 0.7 || !field.value.trim() ||
      field.visibility === "not_visible")
      return [];
    const absent = ABSENCE_DETAIL_FIELDS.has(key) &&
      /^(?:无|没有|不存在|none|absent|not present)[。.!！\s]*$/i.test(field.value.trim());
    if (absent)
      return [`${GARMENT_DETAIL_FIELD_LABELS[key]}：无（产品证据已确认不存在，禁止添加）`];
    if (field.visibility !== "visible") return [];
    return [`${GARMENT_DETAIL_FIELD_LABELS[key]}：${field.value}`];
  });
}

export function buildGarmentDetailProtectedDetails(lock: GarmentDetailLock) {
  return [
    "【服装细节锁定层 · 最高服装约束】以下逐项事实来自产品主图和对应特写；自然穿着形变可以发生，但数量、相对位置、形状、比例、材质关系不得改变。",
    GARMENT_VISUAL_EVIDENCE_RULE,
    ...garmentDetailFieldFacts(lock),
    ...lock.protectedDetails.map((item) => `必须保护：${item}`),
    "禁止新增产品证据中不存在的扣子、口袋、条纹、包边、车线、印花、刺绣、拼接或其他装饰；不可见项不得猜测。",
    "以上文字是识别结果，可能有误：与产品图实际画面不一致时，一律照产品图画面；已确认属于同一件服装的清晰特写决定对应局部的可见细节，不能因主图缩小看不清就把它简化。低置信度或不可见项仅待核实，不能当成确定事实，也不能据此新增结构。",
    ...garmentDetailUserNoteLines(lock),
  ].join("\n");
}

/**
 * 用户在框选细节时亲手写下的要求，是人工确认的事实，不属于上面可能有误的识别结果。
 * 只约束形状、数量、位置、材质与“不存在的结构”；颜色仍以产品主图选定的那件为准。
 */
export function garmentDetailUserNoteLines(lock: GarmentDetailLock) {
  const notes = lock.detailReferences.flatMap((reference) =>
    reference.note ? [`${reference.label}（${garmentReferenceScope(reference)}）：${reference.note}`] : [],
  );
  if (!notes.length) return [];
  return [
    "【用户对框选细节的具体要求 · 人工确认，必须逐条照做】",
    ...notes.map((note) => `- ${note}`),
    "以上要求只约束对应局部的形状、数量、位置、尺寸比例、材质与结构；写明“没有/不要”的结构一律不得出现；颜色不取自这些要求，一律以产品主图选定的颜色款为准。",
  ];
}

const CORE_STRUCTURE_FIELDS = [
  "fit",
  "silhouette",
  "length",
  "neckline",
  "sleeve",
  "placket",
  "hem",
] as const satisfies readonly GarmentDetailLockFieldKey[];

/** 局部细节看不清时继续生成并待人工复核；只有服装主体也无法辨认才阻止。 */
export function garmentDetailLockBlockingIssues(lock: GarmentDetailLock) {
  const category = lock.fields.category;
  const categoryKnown =
    category?.visibility === "visible" &&
    category.confidence >= 0.55 &&
    Boolean(category.value.trim());
  const structureKnown = CORE_STRUCTURE_FIELDS.some((key) => {
    const field = lock.fields[key];
    return (
      field?.visibility === "visible" &&
      field.confidence >= 0.55 &&
      Boolean(field.value.trim())
    );
  });
  const blocking: string[] = [];
  if (!categoryKnown) blocking.push("商品类别无法从产品证据中可靠确认");
  if (!structureKnown)
    blocking.push("版型、廓形、长度、领袖或门襟等主体结构均无法可靠确认");
  return blocking;
}

/** 多件/多色拼图不能直接作为换装真值；文字提示无法可靠隔离其他款。 */
export type SingleGarmentCropReason = "colorways" | "garments";

/**
 * 需要重新框选时返回原因，不需要时返回 undefined。
 * 用户已经框选过裁图就是人工确认，不再采信模型的 hasMultipleGarments：
 * 模型会把同一套装的上衣加下装也记成多件，导致框选后仍被拦截。
 */
export function singleGarmentCropReason(
  project: Pick<Project, "assets" | "profile" | "targetColors">,
  lock: GarmentDetailLock,
): SingleGarmentCropReason | undefined {
  if (project.assets.garmentCropImage) return;
  const issueText = lock.issues.join("；");
  const mainColor = project.profile?.attributes?.mainColor || "";
  const colorwayIssue = /(?:多色|多个颜色|不同颜色款|同款不同色)/.test(issueText);
  const manyNamedColors = mainColor.split(/[、,，/]/).filter(Boolean).length > 1;
  const multipleExtractedColorways = (project.targetColors?.length || 0) > 1;
  if (colorwayIssue || (manyNamedColors && multipleExtractedColorways))
    return "colorways";
  if (lock.hasMultipleGarments) return "garments";
  if (/(?:多件|展示\s*[2-9一二三四五六七八九十]+\s*种)/.test(issueText))
    return "garments";
}

export function requiresSingleGarmentCrop(
  project: Pick<Project, "assets" | "profile" | "targetColors">,
  lock: GarmentDetailLock,
) {
  return Boolean(singleGarmentCropReason(project, lock));
}

/** 图案/装饰款在自动视觉质检不可用时不能被当作普通待确认结果放行。 */
export function requiresStrictGarmentVisualValidation(lock?: GarmentDetailLock) {
  if (!lock) return false;
  return (["print", "stripes", "trim", "edgeDetail", "embroidery", "paneling"] as const).some(
    (key) => {
      const field = lock.fields[key];
      return (
        field?.visibility === "visible" &&
        field.confidence >= 0.55 &&
        Boolean(field.value.trim()) &&
        !/^(?:无|没有|不适用|none)$/i.test(field.value.trim())
      );
    },
  );
}

const emptyValue = (): GarmentDetailLockValue => ({
  value: "无法从图片确认",
  confidence: 0,
  visibility: "not_visible",
  sourceRoles: [],
});

const POCKET_FIELD_KEYS = [
  "pocketCount",
  "pocketPosition",
  "pocketShape",
] as const satisfies readonly GarmentDetailLockFieldKey[];
const POCKET_TEXT = /口袋|贴袋|袋盖|插袋|袋口|pocket/i;
const NO_POCKET_TEXT = /^(?:无|没有|不存在|none|absent|not present)[。.!！\s]*$/i;

/**
 * 视觉模型会把腰侧的衣褶、下摆圆角或阴影当成口袋。口袋是“新增风险”最高的结构：
 * 只有口袋特写或人工确认过的商品资料才能证明“有口袋”；没有这类证据时，
 * 模型读出的口袋一律降级为“无法确认”，不进入锁定，也不进入必须保护的细节。
 */
export function reconcileUnsupportedPocketClaims(input: {
  fields: Record<GarmentDetailLockFieldKey, GarmentDetailLockValue>;
  protectedDetails: string[];
  detailReferences: GarmentDetailReference[];
  profile?: Project["profile"];
}) {
  const claimed = POCKET_FIELD_KEYS.filter((key) => {
    const field = input.fields[key];
    const value = field?.value.trim() || "";
    return (
      field?.visibility === "visible" &&
      Boolean(value) &&
      !NO_POCKET_TEXT.test(value) &&
      !value.includes("无法从图片确认")
    );
  });
  if (!claimed.length)
    return { fields: input.fields, protectedDetails: input.protectedDetails, issues: [] as string[] };
  const hasCloseup = input.detailReferences.some(
    (reference) => reference.role === "pockets",
  );
  const profilePocket = input.profile?.attributes?.pocketDetails?.trim() || "";
  const profileConfirmsPocket =
    input.profile?.reviewStatus === "confirmed" &&
    Boolean(profilePocket) &&
    !NO_POCKET_TEXT.test(profilePocket) &&
    !profilePocket.includes("无法从图片确认");
  if (hasCloseup || profileConfirmsPocket)
    return { fields: input.fields, protectedDetails: input.protectedDetails, issues: [] as string[] };
  const fields = { ...input.fields };
  for (const key of POCKET_FIELD_KEYS) fields[key] = emptyValue();
  return {
    fields,
    protectedDetails: input.protectedDetails.filter(
      (item) => !POCKET_TEXT.test(item),
    ),
    issues: ["识别到口袋但没有口袋特写或人工确认资料佐证，已按“无法确认”处理，不会作为口袋依据"],
  };
}

export function buildManualGarmentDetailLock(
  project: Project,
  primaryImage: string,
): GarmentDetailLock | undefined {
  const profile = project.profile;
  if (profile?.reviewStatus !== "confirmed") return;
  const attributes = profile.attributes || {};
  const mapped: Partial<Record<GarmentDetailLockFieldKey, string | undefined>> =
    {
      category: project.productType,
      fit: attributes.fit,
      length: attributes.garmentLength,
      neckline: attributes.neckline,
      sleeve: attributes.sleeveType,
      placket: attributes.placketType,
      buttonCount: attributes.buttonCount,
      pocketPosition: attributes.pocketDetails,
      trim: attributes.trimColor,
      print: [attributes.printType, attributes.printPosition]
        .filter(Boolean)
        .join("；"),
      paneling: attributes.colorBlockLayout,
      fabricTexture: [
        attributes.fabric,
        attributes.fabricTexture,
        attributes.weaveStructure,
      ]
        .filter(Boolean)
        .join("；"),
      drawstring: attributes.drawstring,
      waistband: attributes.belt,
      slit: attributes.slit,
      hem: attributes.specialDesign,
      symmetry: attributes.asymmetry,
    };
  const visibleCount = Object.values(mapped).filter(
    (value) => value && !value.includes("无法从图片确认"),
  ).length;
  if (visibleCount < 6) return;
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => {
      const value = mapped[key];
      return [
        key,
        value && !value.includes("无法从图片确认")
          ? {
              value,
              confidence: 1,
              visibility: "visible" as const,
              sourceRoles: ["manual_confirmed_profile"],
            }
          : emptyValue(),
      ];
    }),
  ) as Record<GarmentDetailLockFieldKey, GarmentDetailLockValue>;
  const issues = GARMENT_DETAIL_FIELD_KEYS.filter(
    (key) => fields[key].visibility === "not_visible",
  ).map((key) => `${GARMENT_DETAIL_FIELD_LABELS[key]}未由人工确认资料覆盖`);
  const detailReferences = collectGarmentDetailReferences(
    project,
    primaryImage,
  );
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: issues.length ? "needs_review" : "locked",
    sourceImage: primaryImage,
    sourceSignature: garmentDetailSourceSignature(project, primaryImage),
    productType: project.productType,
    fields,
    protectedDetails: [
      ...new Set(
        [
          ...(profile.protectionItems || []),
          profile.detailDescription || "",
        ].filter(Boolean),
      ),
    ],
    detailReferences,
    issues,
    lockedAt: new Date().toISOString(),
  };
  return lock;
}

export type TryonDetailChecks = {
  singleSourceGarment: boolean;
  silhouette: boolean;
  material: boolean;
  texture: boolean;
  construction: boolean;
  details: boolean;
  color: boolean;
  buttons: boolean;
  pockets: boolean;
  stripesTrimStitching: boolean;
  graphics: boolean;
  necklineSleeveHem: boolean;
  symmetry: boolean;
  extraDesigns: boolean;
  missingDesigns: boolean;
};

export function resolveTryonDetailStatus(input: {
  consistent: boolean;
  score: number;
  checks: TryonDetailChecks;
}) {
  // 换装中的每一项都是产品事实，而不是可被质量评分抵消的软指标。
  // 任一明确的不一致都必须重做；只有各项全部通过但整体可信度仍不足时，
  // 才交给人工复核。
  const allGarmentFacts = [
    input.checks.singleSourceGarment,
    input.checks.silhouette,
    input.checks.material,
    input.checks.texture,
    input.checks.construction,
    input.checks.details,
    input.checks.color,
    input.checks.buttons,
    input.checks.pockets,
    input.checks.stripesTrimStitching,
    input.checks.graphics,
    input.checks.necklineSleeveHem,
    input.checks.symmetry,
    input.checks.extraDesigns,
    input.checks.missingDesigns,
  ];
  if (
    !input.consistent ||
    input.score < 85 ||
    allGarmentFacts.some((passed) => !passed)
  )
    return "needs_redo" as const;
  if (input.score < 95) return "needs_review" as const;
  return "passed" as const;
}

export function buildTryonDetailRepairPrompt(lock: GarmentDetailLock) {
  return (
    `任务：只修复当前换装候选中的服装细节，不重新设计整张图片。\n` +
    `第1张是待修复候选图，锁定人物、脸、皮肤、发型、身体、姿势、手脚、牛仔裤/下装、配饰、背景、光线、景别和构图，全部不得改变。\n` +
    `第2张是服装产品主依据；后续图片是按名称标注的细节证据。产品图和特写拥有全部服装设计事实。\n` +
    `${buildGarmentDetailProtectedDetails(lock)}\n` +
    `服装只能对应第2张产品依据中的同一件、同一颜色款；若产品依据包含多件或多色，禁止从第二件服装借用颜色、图案、面料或细节。` +
    `只纠正错误的服装局部：扣子、口袋、条纹、包边、车线、印花、刺绣、拼接、领口、袖口、下摆、面料纹理。对应细节必须与产品证据在数量、相对位置、方向、形状、比例、颜色和材质关系上逐项一致，相似或接近仍视为失败。未出错区域保持候选图像素和质感。输出一张完整高清实拍图，不输出对比图、文字或水印。`
  );
}
