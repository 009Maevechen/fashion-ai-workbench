import crypto from "node:crypto";
import type { CorrectionQualityCheck } from "./correction-quality";
import type { EraseMeasure } from "./garment-erase-measure";
import type { EraseFit } from "./garment-erase-fit";

/** 抹除步骤的提示词版本；提示词或判定规则改动后，旧缓存自动失效。 */
export const GARMENT_ERASE_PROMPT_VERSION = "garment-erase-v3";

/** 校验规则版本，只用于说明；校验规则变化不影响已通过校验的缓存抹除图。 */
export const GARMENT_ERASE_CHECK_VERSION = "erase-check-v2-region-aware";

/**
 * 把模特原服装换成一件没有任何设计的中性底衣。
 * 目的：换装时模型面对的底图上没有原衣的领口、罗纹、纹理和褶皱可抄。
 * 画质是硬要求：只改衣服，不重画人物，皮肤、头发、背景和配饰像素级保持。
 */
export function garmentErasePrompt(productType?: string, fit: EraseFit = "fitted") {
  const area =
    productType === "裤装" || productType === "半身裙"
      ? "下装"
      : productType === "套装"
        ? "上装和下装"
        : "上装";
  return [
    `任务：只处理这张图里模特身上的${area}，其余一切保持原样。`,
    `把模特身上原来的${area}整件替换成一件完全没有设计的中性底衣：纯色（与原衣最接近的中性浅灰或肤感浅色）、哑光、表面绝对平滑、没有任何纹理、织纹、罗纹、褶皱、缝线、领口造型、领边、袖口收口、下摆收口、口袋、纽扣、图案和装饰。`,
    fit === "loose"
      ? `这件底衣只用来占位，要换上去的产品是宽松款，所以底衣做成不贴身、没有腰线的直筒轮廓：衣身从肩到下摆自然垂直落下，胸、腰、髋处都和身体留出空隙，不收腰、不显出腰线和胸型，袖子是宽松的直筒；肩线可以略往外落。原衣是合体、收腰、紧身的，这些贴身的轮廓一概不要保留，不能顺着人体曲线贴出身形。`
      : `这件底衣只用来占位，做成一层紧贴身体的薄打底：顺着人体的肩、胸、腰、手臂曲线贴合，像第二层皮肤，不带任何衣服自己的体积。原衣是宽松、落肩、短款、泡泡袖、蝙蝠袖、加厚或蓬松的，这些轮廓和松量一概不要保留；肩线落在身体自然的肩点上，袖子是顺着手臂的平滑筒状，衣身贴着躯干，不鼓、不垂、不堆。`,
    `覆盖范围只允许“和原衣一样或更多”，绝不能更少：领口开口的位置和宽度、袖子到手腕/手肘的位置、下摆落在腰/髋/大腿的位置，都与原衣盖住的范围一致。下摆是一条平直利落的边，不加罗纹边、不加松紧、不加收口；袖口同样是平直的边，不加罗纹边、不加褶皱堆叠；领口是最简单的圆形开口，不加领边、不加领座、不加罗纹。不得露出原来被衣服盖住的皮肤，露出的皮肤范围不能多于原图。`,
    `必须逐像素保持不变：人物的脸（如果可见）、五官、皮肤的毛孔和细腻质感与肤色、手和手指、头发的发丝、身体比例与姿势、项链手表耳环等全部配饰、背景、光线与阴影、画面的裁切和构图。`,
    `画质硬要求：输出分辨率不得低于输入图，清晰度、锐度、皮肤细节、色彩饱和度和明暗层次都不得低于输入图；不得磨皮、平滑皮肤、降噪、模糊、涂抹、压缩感或发灰；不得改变人物的肤色。`,
    `不要保留原衣的任何特征：原衣的颜色、领型、罗纹、袖口、下摆、面料纹理、图案、褶皱走向都不能在底衣上出现。`,
  ].join("\n");
}

/** 同一张模特图、同一模型和同一提示词版本，抹除结果可复用。 */
export function garmentEraseCacheKey(input: {
  imageBuffer: Buffer;
  model: string;
  productType?: string;
  /** 底衣类型也要参与缓存键：合体款抹出的贴身底衣，不能被宽松款复用。 */
  fit?: EraseFit;
}) {
  return crypto
    .createHash("sha256")
    .update(input.imageBuffer)
    .update(`\n${input.model}\n${input.productType || ""}\n${input.fit || "fitted"}\n${GARMENT_ERASE_PROMPT_VERSION}`)
    .digest("hex")
    .slice(0, 24);
}

export type GarmentEraseVisionCheck = {
  garmentRemoved: boolean;
  residualOriginalFeatures: boolean;
  identityPreserved: boolean;
  poseAndBackgroundPreserved: boolean;
  skinDetailPreserved: boolean;
  accessoriesPreserved: boolean;
  overExposed: boolean;
  summary: string;
  issues: string[];
};

/** 客观指标的判定线，来自真实抹除图和几组对照图的实测（见 tests/garment-erase.test.ts）。 */
export const ERASE_THRESHOLDS = {
  /** 改动面积低于它：基本没动，衣服没被抹掉 */
  minChangedRatio: 0.04,
  /** 改动面积高于它：改得太多，连人物和背景都被重画 */
  maxChangedRatio: 0.65,
  /** 衣服以外区域的平均像素差高于它：人物或背景被改动 */
  maxOutsideMeanDiff: 10,
  /** 衣服以外区域的细节量低于它：皮肤、头发或背景被磨平 */
  minOutsideDetailRatio: 0.75,
  /** 衣服区域平均颜色差达到它：算作衣服真的换了颜色 */
  replacedColorDelta: 20,
  /** 衣服区域纹理细节量降到它以下：算作织纹/罗纹被抹平 */
  replacedDetailRatio: 0.6,
  /** 衣服区域纹理几乎没降且颜色没变：织纹还在，抹除无效 */
  untouchedDetailRatio: 0.95,
} as const;

/** 这些画质提示针对的是整张图。抹除时衣服从有色有纹理变成平滑中性底衣，整图的亮度、层次、色彩和锐度必然下降，不代表画质变差。 */
const WHOLE_IMAGE_TONE_ISSUE = /明显变暗|层次明显下降|色彩活力明显下降|灰色污染|清晰度明显下降/;

/**
 * 抹除结果能否进入换装。
 *
 * 有像素对比数据（measure）时，画质按“衣服以外的区域”判断，衣服是否真的被换掉也用像素数据核实，
 * 视觉模型对“残留原衣特征”的主观判断只在像素数据也显示衣服没换掉时才采信；
 * 没有像素对比数据时退回原来的整图规则，更严格。
 * 不通过就停下并给出真实原因，不会静默退回原图继续生成。
 */
export function evaluateGarmentErase(input: {
  quality: CorrectionQualityCheck;
  vision: GarmentEraseVisionCheck;
  measure?: EraseMeasure;
}) {
  const issues: string[] = [];
  const { vision, measure } = input;
  const T = ERASE_THRESHOLDS;
  const note = (text: string) => {
    if (!issues.includes(text)) issues.push(text);
  };

  // 画质：分辨率、模糊这类与衣服无关的问题始终拦；整图色调和锐度的下降在有像素对比时不再单独拦。
  for (const issue of input.quality.issues) {
    if (measure && WHOLE_IMAGE_TONE_ISSUE.test(issue)) continue;
    note(issue);
  }

  let objectivelyReplaced: boolean | undefined;
  if (measure) {
    if (measure.changedRatio < T.minChangedRatio)
      note(`抹除图和原图几乎没有区别（只有 ${(measure.changedRatio * 100).toFixed(1)}% 的画面发生变化），原服装没有被抹掉`);
    if (measure.changedRatio > T.maxChangedRatio)
      note(`抹除改动了 ${(measure.changedRatio * 100).toFixed(0)}% 的画面，远超衣服本身的范围，人物或背景被重画`);
    if (measure.outsideMeanDiff > T.maxOutsideMeanDiff)
      note(`衣服以外的区域发生了变化（平均像素差 ${measure.outsideMeanDiff}），人物或背景被改动`);
    if (measure.outsideDetailRatio < T.minOutsideDetailRatio)
      note(`衣服以外的区域细节明显下降（保留 ${(measure.outsideDetailRatio * 100).toFixed(0)}%），皮肤、头发或背景被磨平`);
    objectivelyReplaced =
      measure.changedRatio >= T.minChangedRatio &&
      (measure.insideColorDelta >= T.replacedColorDelta || measure.insideDetailRatio <= T.replacedDetailRatio);
  }

  // 衣服有没有被换掉：像素数据明确显示已经换了，就不采信视觉模型“没换掉/有残留”的判断。
  if (!vision.garmentRemoved && objectivelyReplaced !== true) note("原服装没有被替换成中性底衣");
  if (vision.residualOriginalFeatures && objectivelyReplaced !== true)
    note("底衣上还残留原服装的领口、罗纹、纹理或图案");
  if (measure && measure.changedRatio >= T.minChangedRatio &&
      measure.insideColorDelta < T.replacedColorDelta && measure.insideDetailRatio >= T.untouchedDetailRatio)
    note("衣服区域的颜色和织纹都没有明显变化，原服装的纹理还在");

  if (!vision.identityPreserved) note("人物的脸或身份特征发生了变化");
  if (!vision.poseAndBackgroundPreserved) note("姿势、构图或背景发生了变化");
  if (!vision.skinDetailPreserved) note("皮肤细节被磨平或肤色改变");
  if (!vision.accessoriesPreserved) note("项链、手表等配饰发生了变化");
  if (vision.overExposed) note("抹除后皮肤暴露范围明显多于原图");
  // 视觉模型的自由描述只在已经有其它不通过原因时作为补充说明，不单独拦截：
  // 它常把底衣自然的领口缝线、袖口褶皱说成“残留罗纹”。
  if (issues.length) for (const issue of vision.issues) note(issue);
  return { passed: issues.length === 0, issues };
}
