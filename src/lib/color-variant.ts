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
import { reconcileVariantPrimaryColor } from "./color-variant-map";
export {
  buildColorMap,
  colorVariantAnalysisSignature,
  referenceNeedsReview,
} from "./color-variant-map";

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
const profileSchema = z.object({
  primaryColor: z.string().max(60).optional(),
  primaryHex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  secondaryColors: z.array(regionSchema).max(12).optional().default([]),
  trimColors: z.array(regionSchema).max(12).optional().default([]),
  buttonColors: z.array(regionSchema).max(6).optional().default([]),
  printColors: z.array(regionSchema).max(12).optional().default([]),
  fabricAppearance: z.string().max(300).optional(),
  designDifferences: z
    .array(z.string().max(200))
    .max(12)
    .optional()
    .default([]),
  conflicts: z.array(z.string().max(200)).max(12).optional().default([]),
  confidence: z.number().min(0).max(1).optional(),
});

/**
 * 只从当前唯一生效的独立参考图识别颜色。
 * 原款/三姿势底图不得进入颜色分析，避免其旧颜色污染当前新色款。
 */
export async function analyzeColorVariantReferences(
  referenceImages: ColorReferenceImage[],
): Promise<ColorVariantColorProfile> {
  const runtime = await resolveProductAnalysisModel();
  const active =
    referenceImages.find((image) => image.isPrimary) || referenceImages[0];
  if (!active) throw new Error("缺少当前颜色款参考图");
  const referenceBuffer = await localImage(active.path);
  const normalizedReference = await resizeToJpeg(referenceBuffer, 1280, 88);
  const dataUrl = toDataUrl(normalizedReference, "image/jpeg");

  const system =
    "你是电商服装单一颜色款档案识别助手。只允许分析当前这一张新上传的颜色参考图，并为这一颜色款独立建立完整档案；绝不能引用其他颜色款、历史图片、旧色卡、文件名、标题或原款底图补全。逐部位识别主体、领口、领座、袖口、下摆、门襟、包边、滚边、条纹、拼接、色块、口袋、印花、波点、刺绣、Logo、车线、扣子、拉链和五金的真实可见颜色，同时记录该颜色款可见的面料质感及表面设计关系。参考图可能倾斜、悬挂、折叠或局部遮挡；先理解视角，再校正白平衡、曝光、阴影和高光对颜色的影响。只分析服装，忽略背景、皮肤、头发和道具。看不清的局部不得猜测。";
  const prompt =
    `当前只有这一张新独立参考图，它是本次这一颜色款所有颜色事实的唯一来源。输出 primaryColor 和 primaryHex 时观察服装主体面积最大的真实固有色；不要把背景、高光、阴影、衣架或小面积条纹当成主色。` +
    `【逐部位颜色档案】这一款不能只记录主体色。secondaryColors 记录拼接、色块、口袋、车线及其他局部；trimColors 记录领口、领座、袖口、下摆、门襟、包边、滚边和每一道条纹；buttonColors 记录扣子、拉链与五金；printColors 记录波点、印花、刺绣、Logo、字母、花卉等图案中每一种可见颜色。part 必须写清实际部位或图案层，例如“白色波点”“领口包边”“下摆第2道条纹”，同一部位有多色时分别记录，不能合并成笼统辅色。` +
    `【材质与设计档案】fabricAppearance 详细记录当前颜色款可见的面料类别、织法/针法、纹理方向与密度、厚薄、光泽、透明度、绒感、弹性观感、褶皱响应和垂感；designDifferences 记录当前颜色款真实可见的色区关系、波点/印花的大小密度与排列、包边/拼接/车线的颜色关系及其他表面设计观察。它们用于核对当前颜色款，但不能凭观察改变同款服装的版型、裁片、结构数量或区域边界。` +
    `【视角归一】图片可能是正面、背面、侧面、细节特写、平铺、上身或倾斜视角：先判断可见范围；每个颜色只记录真实可见的对应部位；同色的明暗变化不能拆成多个颜色；不可见区域不得猜测。` +
    `输出：primaryColor、primaryHex、secondaryColors、trimColors、buttonColors、printColors、fabricAppearance、designDifferences、conflicts、confidence。conflicts 必须为空数组，因为只有一张生效参考图。只返回 JSON：{"primaryColor":"","primaryHex":"#RRGGBB","secondaryColors":[{"part":"","colorName":"","hex":""}],"trimColors":[],"buttonColors":[],"printColors":[],"fabricAppearance":"","designDifferences":[],"conflicts":[],"confidence":0.9}`;

  const [raw, referenceColors] = await Promise.all([
    requestVisionJson(runtime, dataUrl, system, prompt),
    extractStructuredColors(normalizedReference),
  ]);
  const parsed = profileSchema.parse(raw);
  const profile = reconcileVariantPrimaryColor(
    {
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
    referenceColors.primaryColor,
  );
  return profile;
}
