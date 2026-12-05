import { CONFIRMED_NECKLINE_STRUCTURE_RULE, confirmedGarmentFacts, type ConfirmedGarmentSpec } from "./confirmed-garment";
import type {
  GarmentConsistencyCheck,
  GarmentDetailLock,
  NormalizedCropRegion,
  TryonSubjectFidelityCheck,
} from "./db";
import { GARMENT_DETAIL_FIELD_LABELS, garmentDetailFieldFacts, garmentDetailUserNoteLines } from "./garment-detail-lock";
import { CORRECTION_TOPICS, dropCorrectionConflictSentences, type CorrectionAction } from "./correction-actions";
import { GARMENT_NO_MODEL_FOLDS_RULE, GARMENT_NO_PHOTO_LIGHTING_RULE, GARMENT_REPLACE_NOT_EDIT_RULE } from "./ai/prompts/garment-one-to-one";
import { GARMENT_VISUAL_EVIDENCE_RULE } from "./garment-evidence-policy";
import { lockConfirmedButtonCount, confirmedButtonCountPrompt } from "./garment-button-count";

export type ModelReferenceAnalysis = {
  version: "tryon-model-analysis-v2";
  sourceImage: string;
  personIdentity: string;
  pose: string;
  bodyProportions: string;
  shotType: string;
  composition: string;
  cameraAngle: string;
  background: string;
  lighting: string;
  skinTone: string;
  hairstyle: string;
  faceVisibility: "visible" | "hidden" | "partial";
  /** 画面主要展示服装的哪一面；背面时换装要用产品背面图。 */
  garmentSide?: "front" | "back" | "side" | "unknown";
  protectedSceneDetails: string[];
  needsReview: string[];
  analyzedAt: string;
  model?: string;
};

export function shouldPersistCanonicalModelReferenceAnalysis(input: {
  correctionRequest?: string;
  correctionPlan?: unknown;
}) {
  return !input.correctionRequest?.trim() && !input.correctionPlan;
}

export type GarmentProtectionRules = {
  confirmedButtonCount?: number;
  protectedDetails: string[];
  forbiddenChanges: string[];
  riskWarnings: string[];
  needsReview: string[];
};

export type TryOnEditTask = {
  replacementScope?: { target: string; preserve: string };
  confirmedGarmentSpec?: ConfirmedGarmentSpec;
  confirmedButtonCount?: number;
  version: "tryon-edit-task-v1";
  task: string;
  sourceOfTruth: {
    garment: string;
    personAndScene: string;
    replaceTarget: string;
  };
  mustPreservePerson: string[];
  mustReplaceGarment: string[];
  garmentProtectedDetails: string[];
  forbiddenChanges: string[];
  qualityRequirements: string[];
  reviewWarnings: string[];
};

export const TRYON_SOURCE_PRIORITY =
  "产品主图 > 产品细节图 > 模特图 > 用户 prompt；产品图（产品主图）是服装整体设计的唯一真值，决定选定商品、颜色款、整体版型与结构布局；已确认属于同一件服装的清晰特写，对对应局部的形状、数量、比例和材质拥有更高读取精度，不能因主图缩小看不清而简化特写。细节图只能补充主图中对应局部的可见证据，不能覆盖整体款式、颜色款和结构布局，不得跨款借用结构；模特图只决定人物与画面，不提供服装设计；prompt 只能补充文字要求，不能推翻图片证据。";

export const TRYON_MATERIAL_FIDELITY_REQUIREMENT =
  "服装材质与面料必须与产品原图达到逐项视觉等价：面料类别、纱线粗细、织法/针法、编织单元尺寸与密度、纹理方向和凹凸高度、罗纹宽度、厚薄、绒感、透明度、光泽、硬挺/柔软程度、弹性、重量感、褶皱形成方式和垂感都必须一致。只允许随人体姿势产生自然透视、拉伸、遮挡和褶皱；不得美化、磨平、简化、加粗、变细、变亮、变蓬松或换成相似材质。任一可见材质或纹理不一致都是失败，不得用“相似”放行。";

export type TryOnRepairTarget = {
  type:
    | "buttons"
    | "pockets"
    | "stripes"
    | "trim"
    | "stitching"
    | "print"
    | "embroidery"
    | "paneling"
    | "neckline"
    | "sleeve"
    | "hem"
    | "fabric"
    | "other";
  description: string;
  boundingBox?: NormalizedCropRegion;
  confidence: number;
};

export type TryOnConsistencyReport = {
  status: "pass" | "needs_review" | "needs_redo";
  summary: string;
  issues: string[];
  repairTargets: TryOnRepairTarget[];
  localRepairEligible: boolean;
};

const unique = (values: Array<string | undefined>, limit = 60) =>
  [
    ...new Set(
      values.map((value) => value?.trim()).filter(Boolean) as string[],
    ),
  ].slice(0, limit);

/**
 * “禁止删除/新增/改变数量、位置”这几条通用禁令和用户咒语是正面冲突的：咒语要求去掉口袋，
 * 禁令却说不许删除。有咒语时给它们加上“咒语涉及的部位除外”，以咒语为准。
 */
function exceptCorrectedParts(lines: string[], actions: CorrectionAction[]) {
  if (!actions.length) return lines;
  const labels = [...new Set(actions.map((action) => CORRECTION_TOPICS[action.topic].label))].join("、");
  const exception = `（本次用户咒语要求修改的部位除外：${labels}，这些部位以咒语为准，不受此条限制）`;
  return lines.map((line) =>
    /删除|新增|数量|位置或形状|产品图中真实可见/.test(line) ? `${line}${exception}` : line,
  );
}

export function buildGarmentProtectionRules(
  lock: GarmentDetailLock,
  correctionActions: CorrectionAction[] = [],
): GarmentProtectionRules {
  const visibleFacts = garmentDetailFieldFacts(lock);
  const buttonCorrection = correctionActions.find((action) => action.topic === "button");
  const confirmedCount = buttonCorrection
    ? buttonCorrection.kind === "remove" ? 0 : buttonCorrection.count
    : lockConfirmedButtonCount(lock);
  const uncertainFacts = Object.entries(lock.fields).flatMap(([key, field]) =>
    field?.visibility === "not_visible" || field?.confidence < 0.7
      ? [
          `${GARMENT_DETAIL_FIELD_LABELS[key as keyof typeof GARMENT_DETAIL_FIELD_LABELS]}：${field.value || "无法从图片确认"}`,
        ]
      : [],
  );
  return {
    ...(confirmedCount === undefined ? {} : { confirmedButtonCount: confirmedCount }),
    protectedDetails: unique([
      ...(confirmedCount === undefined ? [] : [confirmedButtonCountPrompt(confirmedCount)]),
      ...visibleFacts,
      ...lock.protectedDetails,
      ...garmentDetailUserNoteLines(lock),
    ]),
    forbiddenChanges: unique(exceptCorrectedParts([
      "禁止用相似款、近似款或模型自行理解的替代款冒充产品图服装",
      "禁止新增产品图中不存在的服装结构或装饰",
      "禁止删除产品图中真实可见的服装结构或装饰",
      "禁止沿用或混入参考模特原服装的颜色、版型、材质、纹理与细节",
      "禁止改变商品类别、版型、廓形、长度和覆盖范围",
      "禁止改变扣子、口袋、条纹、包边、拼接、印花、刺绣和车线的数量、位置或形状",
      "禁止改变波点、圆点、亮片、珠片、水钻、格纹、满印、字母、Logo或其他重复图案的单体尺寸、颜色、横纵间距、排列节奏、密度、覆盖范围及裁片边界处的截断与续接关系",
      "禁止改变任何可见细节的相对比例、方向、间距、颜色关系与材质关系",
      "禁止根据不可见区域猜测或补造服装细节",
    ], correctionActions)),
    riskWarnings: unique(lock.issues),
    needsReview: unique(uncertainFacts),
  };
}

/** 保存本次唯一资料快照；质检读取同一份快照，不再重新解释旧属性。 */
export function buildConfirmedTryOnEditTask(spec: ConfirmedGarmentSpec, correctionActions: CorrectionAction[] = []): TryOnEditTask {
  const effective = structuredClone(spec);
  for (const key of ["mainColor", "neckline", "sleeve", "hem", "pockets", "construction", "material", "notes"] as const)
    effective[key] = dropCorrectionConflictSentences(effective[key], correctionActions) || "";
  const button = correctionActions.find(action => action.topic === "button");
  if (button) effective.buttonCount = button.kind === "remove" ? 0 : button.count;
  const scope = effective.productType === "上衣"
    ? { target: "上衣", preserve: "第1张模特图的裤子、短裤、半身裙等下装及其穿着位置、长度和覆盖范围原样保留。" }
    : effective.productType === "裤装" || effective.productType === "半身裙"
      ? { target: effective.productType, preserve: "第1张模特图的上衣及其穿着位置、领口、衣长和覆盖范围原样保留。" }
      : { target: effective.productType, preserve: "选定商品实际覆盖范围以外的原有穿搭原样保留；鞋子、配饰和道具不变。" };
  return {
    version: "tryon-edit-task-v1", confirmedGarmentSpec: effective, confirmedButtonCount: effective.buttonCount,
    replacementScope: scope,
    task: `在第1张模特图的同一画面上，只将${scope.target}替换为第2张产品图中的选定商品，输出完整穿着的单张电商照片。`,
    sourceOfTruth: { garment: "本次确认资料与产品图片", personAndScene: "第1张模特图", replaceTarget: `仅选定的${scope.target}` },
    mustPreservePerson: ["保持第1张图的人物身份、姿势、身材、构图、背景和光线。", scope.preserve],
    mustReplaceGarment: [
      `仅编辑选定的${scope.target}及其真实穿着所需的相邻遮挡区域，其他衣物不参与替换。`,
      "产品图决定目标商品的真实面料、轮廓、开口和穿着覆盖范围，不扩大开口或额外改变覆盖范围；直接完成服装替换并保持完整穿着。",
      "第2张只提供选定商品的设计和颜色，不复制其中的人物、其他衣物、其他颜色款或画面布局。",
    ],
    garmentProtectedDetails: confirmedGarmentFacts(effective), forbiddenChanges: [],
    qualityRequirements: [
      "按产品图保留可见结构、材质纹理、图案、颜色及相对比例，只允许随姿势产生自然透视、遮挡和褶皱；不复制产品照片的环境阴影，不编造看不清的细节。",
      CONFIRMED_NECKLINE_STRUCTURE_RULE,
      "输出单张清晰完整实拍图，人物皮肤、手脚与衣物边缘自然。",
    ],
    reviewWarnings: [],
  };
}

export function buildTryOnEditTask(input: {
  garmentRules: GarmentProtectionRules;
  modelAnalysis: ModelReferenceAnalysis;
}): TryOnEditTask {
  const { garmentRules, modelAnalysis } = input;
  return {
    version: "tryon-edit-task-v1",
    ...(garmentRules.confirmedButtonCount === undefined ? {} : { confirmedButtonCount: garmentRules.confirmedButtonCount }),
    task: "以参考模特图为基础图片，把模特原服装整体替换为产品图中的选定服装，新服装的形状和覆盖范围完全按产品图，不受原服装轮廓限制，全程保持人物身体由完整服装覆盖。",
    sourceOfTruth: {
      garment:
        `服装证据优先级固定为${TRYON_SOURCE_PRIORITY}`,
      personAndScene:
        "参考模特图是人物身份、姿势、身体比例、景别、构图、角度、背景、光线和露脸状态的唯一真值。",
      replaceTarget:
        "参考模特原服装只是待删除、待替换区域，绝不是服装设计参考。",
    },
    mustPreservePerson: unique([
      `人物身份：${modelAnalysis.personIdentity}`,
      `姿势与动作：${modelAnalysis.pose}`,
      `身体比例：${modelAnalysis.bodyProportions}（这只是人物的身材，不代表服装的松紧：模特纤细不等于衣服修身，衣服的松量和垂坠按产品图）`,
      `景别：${modelAnalysis.shotType}`,
      `构图：${modelAnalysis.composition}`,
      `拍摄角度：${modelAnalysis.cameraAngle}`,
      `背景：${modelAnalysis.background}`,
      `光线：${modelAnalysis.lighting}`,
      `肤色与皮肤质感：${modelAnalysis.skinTone}`,
      `发型：${modelAnalysis.hairstyle}`,
      `露脸状态：${modelAnalysis.faceVisibility}`,
      ...modelAnalysis.protectedSceneDetails,
    ]),
    mustReplaceGarment: [
      "把参考模特图视为仅提供人体、姿势和场景的身体画布；参考模特原衣不拥有任何服装事实",
      "整体替换原服装的颜色、外轮廓、覆盖范围、结构、纹理和装饰，不保留原衣设计信息；原衣只用来确定身体位置，不限制新服装的形状和范围",
      "新服装的领口形状、肩带或袖子、肩宽、袖窿、门襟、下摆和覆盖范围只来自产品图，不得沿用模特原服装的挂脖、吊带、无肩带、露肩、领型或剪裁；原衣与产品剪裁不同时，原衣独有的覆盖区域按人物真实皮肤自然露出，产品独有的覆盖区域按产品剪裁补全，不能为了贴合原衣轮廓改变产品的款式",
      "在同一人物、同一姿势、同一画面上换入产品图服装",
      "只允许修改原服装区域以及新服装真实覆盖所需要的像素，范围由产品图的剪裁决定；原服装之外的人物脸部、头发、手臂、背景和光影保持不变",
      "服装的松紧度、松量和外轮廓只来自产品图，不得继承模特原服装的贴身程度或被人体曲线收紧；产品服装比原衣宽松时，必须保持产品图的宽松直落和垂坠，允许超出原衣轮廓覆盖相邻像素，但人物身体、姿势和背景不变",
      "编辑过程和输出都必须保持目标服装真实、连续、完整覆盖，不生成无衣、透明、缺失或额外裸露的过渡画面",
    ],
    garmentProtectedDetails: garmentRules.protectedDetails,
    forbiddenChanges: garmentRules.forbiddenChanges,
    qualityRequirements: [
      "产品服装必须达到逐项视觉等价，不接受只是相似或大致接近的款式",
      "除人体贴合产生的必要透视、遮挡和自然褶皱外，所有可见服装事实必须与产品证据一致",
      "服装外轮廓、长度、松量、裁片比例、结构线和覆盖范围必须与产品图一致",
      "服装的实际大小和比例必须与产品图一致，衣长、衣身宽度、肩宽、翻领或领口宽度相对人物身体的占比不得因模特体型、姿势或景别被放大或缩小",
      "按身体部位对应产品图：产品图里上衣下摆落在模特的髋/腰/大腿哪一处、裤脚落在脚踝上方多少或盖住鞋面哪里、袖口落在手腕或肘部哪里，输出里换到参考模特身上后要落在同样的身体位置，不能因为参考模特的腿长、身高或原衣长度而变长或变短；套装里每一件都按产品图对应",
      "模特原服装的紧身程度、胸腰贴合度不得转移给产品服装；宽松款不得画成紧身或贴体款，紧身款也不得被放宽",
      "每个可见细节的数量、相对位置、方向、形状、尺寸比例、颜色和材质关系必须一致",
      TRYON_MATERIAL_FIDELITY_REQUIREMENT,
      "亮片、珠片、水钻是逐颗独立可见的元素，必须按产品图的行列网格或散落方式排列，每颗的大小、间距和疏密与产品图一致，不得画成随机闪点、成簇闪粉或模糊光斑",
      "波点和重复图案必须逐项视觉等价：元素形状与颜色、波点直径、横纵间距、行列关系、疏密度、覆盖范围和边界截断方式均与选定颜色款一致，不得随机增删、缩放、漂移或重排",
      "输出单张完整高清电商实拍图，不裁掉服装",
      "人物皮肤自然细腻，无脏感、涂抹感、塑料感和明显AI痕迹",
      "服装面料纹理、材质、光泽、垂感、车线和边缘清晰真实",
      "手脚、肢体、遮挡关系和服装边缘自然，无畸形、粘连、重复或杂质",
    ],
    reviewWarnings: unique([
      ...garmentRules.riskWarnings,
      ...garmentRules.needsReview.map((item) => `服装证据待确认：${item}`),
      ...modelAnalysis.needsReview.map((item) => `模特图证据待确认：${item}`),
    ]),
  };
}

function section(title: string, values: string[]) {
  return `${title}\n${values.map((value) => `- ${value}`).join("\n") || "- 无"}`;
}

export function tryOnEditTaskPrompt(
  task: TryOnEditTask,
  garmentDescription?: string,
) {
  if (task.confirmedGarmentSpec) return [
    task.task,
    ...task.mustPreservePerson, ...task.mustReplaceGarment,
    `【本次确认资料 · 第${task.confirmedGarmentSpec.revision}版】`,
    ...confirmedGarmentFacts(task.confirmedGarmentSpec),
    ...task.qualityRequirements,
  ].join("\n");
  return [
    "【服装换装结构化编辑任务】",
    GARMENT_VISUAL_EVIDENCE_RULE,
    `task\n- ${task.task}`,
    section("sourceOfTruth", [
      `garment: ${task.sourceOfTruth.garment}`,
      `personAndScene: ${task.sourceOfTruth.personAndScene}`,
      `replaceTarget: ${task.sourceOfTruth.replaceTarget}`,
    ]),
    section("mustPreservePerson", task.mustPreservePerson),
    section("mustReplaceGarment", task.mustReplaceGarment),
    section("garmentProtectedDetails", task.garmentProtectedDetails),
    section("forbiddenChanges", task.forbiddenChanges),
    section("qualityRequirements", task.qualityRequirements),
    section("reviewWarnings", task.reviewWarnings),
    garmentDescription ? `garmentDescription\n- ${garmentDescription}` : "",
    "执行方式：把第1张参考模特图作为需要编辑的基础图和人体画布；把原服装整体替换为第2张产品图中的服装，新服装的形状和范围完全按产品图，始终保持人物身体由完整、不透明的服装连续覆盖，不产生无衣过渡状态。第2张产品图及后续细节图只提供服装事实。模特原服装的款式、剪裁、领口、肩带、材质和颜色都不是参考，新服装的形状完全以产品图为准，不得被原衣轮廓限制或影响。不要自由重画整张画面。产品服装在新人体上的必要透视与自然褶皱可以变化，但商品设计事实不得变化；不得以相似款或近似细节代替。",
    GARMENT_REPLACE_NOT_EDIT_RULE,
    GARMENT_NO_MODEL_FOLDS_RULE,
    GARMENT_NO_PHOTO_LIGHTING_RULE,
    `证据优先级再次确认：${TRYON_SOURCE_PRIORITY}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function resolveTryOnConsistencyReport(input: {
  subject: TryonSubjectFidelityCheck;
  garment: GarmentConsistencyCheck;
  repairTargets?: TryOnRepairTarget[];
}): TryOnConsistencyReport {
  const issues = unique([...input.subject.issues, ...input.garment.issues], 24);
  const subjectBroken =
    input.subject.status === "failed" ||
    !input.subject.basedOnModel ||
    !input.subject.poseMatch ||
    !input.subject.shotMatch ||
    input.subject.originalGarmentLeak;
  const garmentBroken = ["needs_redo", "failed"].includes(input.garment.status);
  const status =
    subjectBroken || garmentBroken
      ? "needs_redo"
      : input.subject.status === "needs_review" ||
          input.garment.status === "needs_review"
        ? "needs_review"
        : "pass";
  const repairTargets = (input.repairTargets || []).filter(
    (target) => target.confidence >= 0.65,
  );
  const localRepairEligible =
    status === "needs_redo" &&
    !subjectBroken &&
    repairTargets.length > 0 &&
    repairTargets.every((target) => Boolean(target.boundingBox));
  return {
    status,
    summary:
      status === "pass"
        ? "人物与画面保持稳定，产品服装设计一致性通过"
        : status === "needs_review"
          ? "存在不可可靠判断的项目，需要人工确认"
          : subjectBroken
            ? "人物、姿势、构图或模特原服装替换不完整，不能用局部修复掩盖整体错误"
            : "服装局部细节不一致，可在定位可靠时执行局部修复",
    issues,
    repairTargets,
    localRepairEligible,
  };
}

export function buildLocalRepairPrompt(input: {
  task: TryOnEditTask;
  targets: TryOnRepairTarget[];
  attempt: number;
  hasMask: boolean;
}) {
  return [
    `【换装局部修复 · 第${input.attempt}轮】`,
    `只修复这些已定位错误：${input.targets.map((target) => `${target.type}=${target.description}`).join("；")}`,
    input.hasMask
      ? "已提供透明编辑蒙版：只允许修改蒙版透明区域及必要的1至3像素过渡边缘。"
      : "当前模型不支持显式蒙版；必须把第1张候选图作为编辑底图，只修改上述明确部位，禁止整张重绘。",
    "其他已正确内容全部保持：人物身份、脸、皮肤、发型、姿势、身体比例、景别、构图、背景、光线、未出错服装区域和画质不得变化。",
    "修复后的对应细节必须与产品证据在数量、相对位置、方向、形状、比例、颜色和材质关系上逐项一致；相似或接近仍视为未修复。",
    section("garmentProtectedDetails", input.task.garmentProtectedDetails),
    section("forbiddenChanges", input.task.forbiddenChanges),
    "输出一张与待修复候选同尺寸、同构图的完整高清图片，不输出对比图、文字或水印。",
  ].join("\n\n");
}

export async function runTryOnEdit<T>(input: {
  task: TryOnEditTask;
  execute: (prompt: string) => Promise<T>;
  garmentDescription?: string;
}) {
  return input.execute(
    tryOnEditTaskPrompt(input.task, input.garmentDescription),
  );
}

export async function runLocalRepair<T>(input: {
  task: TryOnEditTask;
  targets: TryOnRepairTarget[];
  attempt: number;
  hasMask: boolean;
  execute: (prompt: string) => Promise<T>;
}) {
  if (!input.targets.length)
    throw new Error("没有可定位的局部错误，禁止盲目重绘");
  return input.execute(buildLocalRepairPrompt(input));
}
