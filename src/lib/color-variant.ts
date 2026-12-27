import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { validateUpload, sha, safeSegment } from "./ai/validators";
import { localImage, saveOutput, toDataUrl } from "./ai/storage";
import { resizeToJpeg } from "./image-limits";
import { resolveProductAnalysisModel } from "./ai/provider-settings";
import { requestVisionJson } from "./ai/vision-chat";
import type { ColorReferenceImage, ColorVariantColorProfile } from "./db";
import { extractStructuredColors } from "./structured-color";
import { reconcileVariantPrimaryColor, referenceNeedsReview as profileNeedsReview } from "./color-variant-map";
import { referenceEvidenceIssues } from "./recolor-region-evidence";
import { normalizeColorTextList } from "./ai/color-analysis-normalize";
import { describeColorAnalysisError } from "./ai/color-analysis-error";
import { colorDistance } from "./color-palette";
import { isHardwarePart } from "./recolor-task";
import type { ProviderRuntimeConfig } from "./ai/provider-settings-types";
export {
  buildColorMap,
  colorVariantAnalysisSignature,
} from "./color-variant-map";

export function referenceNeedsReview(profile: ColorVariantColorProfile | undefined) {
  return Boolean(profile && (profileNeedsReview(profile) || referenceEvidenceIssues(profile).length));
}

/**
 * 每个颜色款独立保存自己的参考图（高清 master + 预览 preview + 缩略图 thumbnail）。
 * AI 分析与复色只使用 master（path），缩略图仅用于 UI 列表显示。
 */
export async function saveColorReferenceImage(
  sku: string,
  colorId: string,
  file: File,
): Promise<ColorReferenceImage> {
  const master = await validateUpload(file);
  const id = crypto.randomUUID();
  const folder = `source/color-variants/${safeSegment(colorId)}`;
  const path = await saveOutput(sku, folder, `${id}-master.jpg`, master);
  const preview = await resizeToJpeg(master, 1024, 85);
  const previewPath = await saveOutput(
    sku,
    folder,
    `${id}-preview.jpg`,
    preview,
  );
  const thumbnail = await resizeToJpeg(master, 240, 80);
  const thumbnailPath = await saveOutput(
    sku,
    folder,
    `${id}-thumb.jpg`,
    thumbnail,
  );
  return {
    id,
    path,
    previewPath,
    thumbnailPath,
    hash: sha(master),
    role: "supporting",
    isPrimary: false,
    fileName: file.name,
    uploadedAt: new Date().toISOString(),
  };
}

const regionSchema = z.object({
  part: z.string().max(40),
  colorName: z.string().max(60),
  hex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
});
const hardwareRegionSchema = regionSchema.extend({
  part: z.string().trim().min(1).max(40),
  colorName: z.string().trim().min(1).max(60),
});
const hardwareRegionWithoutHexSchema = hardwareRegionSchema.omit({ hex: true });
const profileSchema = z.object({
  referenceEvidence: z.object({
    targetIsolation: z.enum(["isolated", "separable", "ambiguous"]),
    fabricColors: z.enum(["uniform", "mapped", "uncertain"]),
    observations: z.preprocess(normalizeColorTextList, z.array(z.string().max(200)).max(12).optional().default([])),
  }).optional(),
  isUniformColor: z.boolean().optional(),
  primaryColor: z.string().max(60).optional(),
  primaryHex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  secondaryColors: z.array(regionSchema).max(12).optional().default([]),
  trimColors: z.array(regionSchema).max(12).optional().default([]),
  buttonColors: z.unknown().optional(),
  printColors: z.array(regionSchema).max(12).optional().default([]),
  fabricAppearance: z.string().max(300).optional(),
  designDifferences: z.preprocess(normalizeColorTextList,z
    .array(z.string().max(200))
    .max(12)
    .optional()
    .default([])),
  conflicts: z.preprocess(normalizeColorTextList,z.array(z.string().max(200)).max(12).optional().default([])),
  confidence: z.number().min(0).max(1).optional(),
});

export function parseColorVariantProfile(raw: unknown) {
  const result = profileSchema.safeParse(raw);
  if (!result.success) throw new Error(`颜色参考图识别失败：${describeColorAnalysisError(result.error)}`, { cause: result.error });
  const { buttonColors, referenceEvidence, ...profile } = result.data;
  const hardwareEntries = Array.isArray(buttonColors) ? buttonColors : buttonColors == null ? [] : [buttonColors];
  // 五金颜色只用于参考图观察。复色时纽扣仍按底图和用户显式设置处理。
  let hardwareIncomplete = hardwareEntries.length > 6;
  const hardware = hardwareEntries.flatMap<z.infer<typeof hardwareRegionSchema>>(entry => {
    const parsed = hardwareRegionSchema.safeParse(entry);
    if (parsed.success) return [parsed.data];
    hardwareIncomplete = true;
    const colorWithoutHex = hardwareRegionWithoutHexSchema.safeParse(entry);
    return colorWithoutHex.success ? [colorWithoutHex.data] : [];
  });
  if (hardwareIncomplete && referenceEvidence) {
    referenceEvidence.observations = [
      ...referenceEvidence.observations.slice(0, 11),
      "参考图五金配色返回格式不完整，未采用无法确认的项。",
    ];
  }
  return { ...profile, referenceEvidence, buttonColors: hardware.slice(0, 6) };
}

/**
 * 只从当前唯一生效的独立参考图识别颜色。
 * 原款/三姿势底图不得进入颜色分析，避免其旧颜色污染当前新色款。
 */
export async function analyzeColorVariantReferences(
  referenceImages: ColorReferenceImage[],
  options?: { area?: string; runtime?: ProviderRuntimeConfig },
): Promise<ColorVariantColorProfile> {
  const runtime = options?.runtime || await resolveProductAnalysisModel();
  const active =
    referenceImages.find((image) => image.isPrimary) || referenceImages[0];
  if (!active) throw new Error("缺少当前颜色款参考图");
  const referenceBuffer = await localImage(active.path);
  const normalizedReference = await resizeToJpeg(referenceBuffer, 1280, 88);
  const dataUrl = toDataUrl(normalizedReference, "image/jpeg");

  const system =
    "你是电商服装单一颜色款档案识别助手。只允许分析当前这一张新上传的颜色参考图，并为这一颜色款独立建立完整档案；绝不能引用其他颜色款、历史图片、旧色卡、文件名、标题或原款底图补全。逐部位识别主体、领口、领座、袖口、下摆、门襟、包边、滚边、条纹、拼接、色块、口袋、印花、波点、刺绣、Logo、车线、扣子、拉链和五金的真实可见颜色，同时记录该颜色款可见的面料质感及表面设计关系。参考图可能倾斜、悬挂、折叠或局部遮挡；先理解视角，再校正白平衡、曝光、阴影和高光对颜色的影响。只分析服装，忽略背景、皮肤、头发和道具。衣架、挂绳、吊牌绳、标签贴纸均不是服装配色或抽绳，不得录入色区。看不清的局部不得猜测。";
  const prompt =
    (options?.area ? `【本轮只分析${options.area}的面料配色】与此范围无关的上衣/下装和相邻衣物一律不进入任何配色字段；底图另行负责服装结构。` : "") +
    '用 referenceEvidence 判断目标与配色。targetIsolation 取 isolated（只有目标服装）、separable（有相邻服装，但能明确分开其可见区域）、ambiguous（无法可靠辨别服装归属）。fabricColors 取 uniform（仅有一种可见面料色）、mapped（各异色面料已经逐项列明）、uncertain（有疑似色区但无法确认）。只要 secondaryColors、trimColors 或 printColors 中列出了与主色不同的面料辅色（如条纹、包边、拼接），fabricColors 必须为 mapped，不得填 uniform。只按目标服装判断；纽扣和五金、阴影、高光和针织凹凸不算辅色。' +
    `当前只有这一张新独立参考图，它是本次这一颜色款所有颜色事实的唯一来源。输出 primaryColor 和 primaryHex 时观察服装主体面积最大的真实固有色；不要把背景、高光、阴影、衣架或小面积条纹当成主色。` +
    `【逐部位颜色档案】这一款不能只记录主体色。图中边缘若带有其他挂拍色款，只分析中央占主要面积的当前一件，邻款不作补色依据。蕾丝装饰带、花边纱线、每道运动条纹必须分别列出部位和固有色；白色蕾丝不能被忽略为背景、高光或统一染成主体色。蕾丝的镂空露出的底布与蕾丝纱线要区分，不把透底颜色当成花边颜色。secondaryColors 记录拼接、色块、口袋、车线及其他局部；trimColors 记录领口、领座、袖口、下摆、门襟、包边、滚边和每一道条纹；buttonColors 记录扣子、拉链与五金；printColors 记录波点、印花、刺绣、Logo、字母、花卉等图案中每一种可见颜色。part 必须写清实际部位或图案层，例如“白色波点”“领口包边”“下摆第2道条纹”，同一部位有多色时分别记录，不能合并成笼统辅色。` +
    `上述四个颜色字段均为对象数组，元素格式如 {"part":"前襟纽扣","colorName":"金色","hex":"#C9A961"}。无法可靠判断 HEX 时省略 hex；没有可确认的五金颜色则给 buttonColors 填 []，只在 observations 写可见性观察。` +
    `【材质与设计档案】fabricAppearance 详细记录当前颜色款可见的面料类别、织法/针法、纹理方向与密度、厚薄、光泽、透明度、绒感、弹性观感、褶皱响应和垂感；designDifferences 记录当前颜色款真实可见的色区关系、波点/印花的大小密度与排列、包边/拼接/车线的颜色关系及其他表面设计观察。它们用于核对当前颜色款，但不能凭观察改变同款服装的版型、裁片、结构数量或区域边界。` +
    `【视角归一】图片可能是正面、背面、侧面、细节特写、平铺、上身或倾斜视角：先判断可见范围；每个颜色只记录真实可见的对应部位；同色的明暗变化不能拆成多个颜色；不可见区域不得猜测。此图的职责是提供可见部位的配色，服装完整结构另由原款图负责。单侧裤腿或装饰带特写也可以提供对应区域的可靠颜色证据；不要求颜色图展示整件服装。未出现的领口、袖口、口袋、五金等部位直接不输出，不能仅因它们不可见就认定有颜色冲突。confidence 衡量当前可见颜色证据的可靠性，不衡量整件服装展示的完整程度。` +
    `把可明确分开的邻款、未展示的部位等事实放入 referenceEvidence.observations。conflicts 只记录会阻止可靠映射的事项，比如目标归属不清或可见蕾丝纱线与透底颜色无法分开。用 referenceEvidence.fabricColors 表达单色与多色，不另给可能自相矛盾的 isUniformColor。只返回 JSON：{"referenceEvidence":{"targetIsolation":"separable","fabricColors":"mapped","observations":[]},"primaryColor":"","primaryHex":"#RRGGBB","secondaryColors":[],"trimColors":[],"buttonColors":[],"printColors":[],"fabricAppearance":"","designDifferences":[],"conflicts":[],"confidence":0.9}`;

  const [raw, referenceColors] = await Promise.all([
    requestVisionJson(runtime, dataUrl, system, prompt),
    extractStructuredColors(normalizedReference),
  ]);
  const parsed = parseColorVariantProfile(raw);
  const evidence = parsed.referenceEvidence;
  if (!evidence) throw new Error("颜色参考图识别未明确区分目标服装与局部配色情况，无法可靠建立配色清单");
  const primaryHex = parsed.primaryHex?.toUpperCase();
  const hasDistinctFabricTrim = Boolean(
    primaryHex &&
      [...parsed.secondaryColors, ...parsed.trimColors, ...parsed.printColors].some(
        (entry) =>
          !isHardwarePart(entry.part) &&
          entry.hex &&
          colorDistance(primaryHex, entry.hex.toUpperCase()) >= 12,
      ),
  );
  // 模型有时会照抄模板填 fabricColors="uniform" 同时又在 trimColors 里明确列出了条纹/包边辅色；
  // 当非五金面料辅色已明确列出且与主色有显著差异时，归一化为 mapped，避免自相矛盾拦截整批复色。
  if (evidence.fabricColors === "uniform" && hasDistinctFabricTrim) {
    evidence.fabricColors = "mapped";
    evidence.observations = [
      ...evidence.observations.slice(0, 11),
      "参考图已识别到明确的面料辅色（如条纹/包边），自动归类为多色映射。",
    ];
  }
  const uniform = evidence.fabricColors === "uncertain" ? undefined : evidence.fabricColors === "uniform";
  const profile = reconcileVariantPrimaryColor(
    {
      referenceEvidence: evidence,
      isUniformColor: evidence.fabricColors === "mapped" ? false : (parsed.isUniformColor ?? uniform),
      primaryColor: parsed.primaryColor || undefined,
      primaryHex: parsed.primaryHex?.toUpperCase() || undefined,
      secondaryColors: parsed.secondaryColors.map((s) => ({
        ...s,
        hex: s.hex?.toUpperCase(),
      })),
      trimColors: parsed.trimColors.map((s) => ({
        ...s,
        hex: s.hex?.toUpperCase(),
      })),
      buttonColors: parsed.buttonColors.map((s) => ({
        ...s,
        hex: s.hex?.toUpperCase(),
      })),
      printColors: parsed.printColors.map((s) => ({
        ...s,
        hex: s.hex?.toUpperCase(),
      })),
      fabricAppearance: parsed.fabricAppearance || undefined,
      designDifferences: parsed.designDifferences,
      conflicts: parsed.conflicts,
      confidence: parsed.confidence,
    },
    // 整张裁图取样会把相邻衣物当成主色，分离后的目标色不能用这个结果覆盖。
    evidence.targetIsolation === "isolated" ? referenceColors.primaryColor : undefined,
  );
  return profile;
}
