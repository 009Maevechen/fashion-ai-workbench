import "server-only";
import sharp from "sharp";
import { z } from "zod";
import { resolveProductAnalysisModel } from "./provider-settings";
import { localImage, toDataUrl } from "./storage";
import { requestMultiVisionJson, requestVisionJson } from "./vision-chat";
import { colorDistance, extractColorPalette, readableColorName } from "../color-palette";
import { extractStructuredColors } from "../structured-color";
import { resizeToJpeg } from "../image-limits";
import { chooseSpecificColorName, generationColorName, isComplexColorPart, normalizeColorAnalysisPayload, normalizeMaterialFeatures, normalizeTrimPart } from "./color-analysis-normalize";
import {recolorStructureNeedsReview,resolveRecolorStructureMode} from "../recolor-structure";
import {localColorFallbackResult,visualFailureReason} from "./color-analysis-fallback";
import { colorAnalysisCacheKey, getCachedColorAnalysis, putCachedColorAnalysis } from "../color-analysis-cache";
import { surfaceFinishMaterialText } from "../surface-finish";
import { auditColorCount, nameContradictsHex } from "../color-count-audit";
import { detectAutoStripeColorFromRegion, resolveAutoStripeColor } from "../auto-stripe-color";
import { detectAutoColorCropRegion } from "../auto-color-crop";
import type { TargetColor } from "../db";
import { describeColorAnalysisError } from "./color-analysis-error";
import type { ColorAnalysisImageSize } from "./color-analysis-normalize";

const normalizedBox = z.object({
  x: z.coerce.number().min(0).max(1),
  y: z.coerce.number().min(0).max(1),
  width: z.coerce.number().positive().max(1),
  height: z.coerce.number().positive().max(1),
}).refine((box) => box.x + box.width <= 1.01 && box.y + box.height <= 1.01, "颜色款区域越界");

const shortName = z.string().min(1).max(200).transform((value) => value.trim().slice(0, 30));
const optionalShortName = z.preprocess((value) => value == null ? "" : value, z.string().max(200).transform((value) => value.trim().slice(0, 30)));
const shortDesignDetail = z.string().min(1).max(400).transform((value) => value.trim().slice(0, 80));
const shortMaterial = z.string().max(1200).transform((value) => value.trim().slice(0, 300));
const colorRegion = z.object({
  part: z.string().min(1).max(120).transform((value) => value.trim().slice(0, 40)),
  colorName: shortName,
  hex: z.preprocess((value) => value == null ? "" : value, z.union([z.literal(""),z.string().regex(/^#[0-9A-Fa-f]{6}$/)])),
  confidence: z.number().min(0).max(1).optional().default(0.5),
});
const colorItem = z.object({
  name: shortName,
  hex: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  trimColorName: optionalShortName,
  trimHex: z.preprocess((value) => value == null ? "" : value, z.union([z.literal(""),z.string().regex(/^#[0-9A-Fa-f]{6}$/)])),
  trimPart: optionalShortName,
  confidence: z.number().min(0).max(1).optional().default(0.5),
  boundingBox: normalizedBox.optional(),
  stripeSampleBoxes: z.array(normalizedBox.optional().catch(undefined)).max(6).optional().default([]),
  designDetails: z.array(shortDesignDetail).max(16).optional().default([]),
  materialFeatures: z.preprocess(normalizeMaterialFeatures, shortMaterial),
  surfaceFinish: z.enum(["none","metallic","foil","pearlescent","glitter","sequin","patent","coated"]).optional().default("none"),
  baseColorName: optionalShortName.optional().default(""),
  baseHex: z.preprocess((value) => value == null ? "" : value, z.union([z.literal(""),z.string().regex(/^#[0-9A-Fa-f]{6}$/)])).optional().default(""),
  coatingColorName: optionalShortName.optional().default(""),
  coatingHex: z.preprocess((value) => value == null ? "" : value, z.union([z.literal(""),z.string().regex(/^#[0-9A-Fa-f]{6}$/)])).optional().default(""),
  coatingCoverage: z.string().max(200).optional().default("").transform((value) => value.trim().slice(0, 80)),
  colorRegions: z.array(colorRegion).max(20).optional().default([]),
  isUniformColor: z.boolean().optional().default(false),
  uniformColorConfidence: z.number().min(0).max(1).optional().default(0.5),
  occlusion: z.enum(["none","partial","heavy"]).optional().default("none"),
  occlusionReason: z.string().max(400).optional().default("").transform((value) => value.trim().slice(0, 160)),
  styleRelation: z.enum(["same","explicit_difference","uncertain"]).optional().default("uncertain"),
  structureDifferenceConfidence: z.number().min(0).max(1).optional().default(0.5),
  structureDifferences: z.array(shortDesignDetail).max(12).optional().default([]),
});
const MAX_COLORWAYS = 12;
const schema = z.object({
  /** 模型先数出的“图里一共有几件不同颜色的服装”，用来核对后面列出的色款数。 */
  garmentCount: z.coerce.number().int().min(1).max(MAX_COLORWAYS).optional(),
  colors: z.array(colorItem).min(1).max(MAX_COLORWAYS),
});

export function parseColorAnalysisPayload(value: unknown, imageSize?: ColorAnalysisImageSize) {
  return schema.parse(normalizeColorAnalysisPayload(value, imageSize));
}

type NormalizedColorBox = { x:number; y:number; width:number; height:number };

async function extractColorwayPalette(buffer:Buffer,box?:NormalizedColorBox){
  if(!box)return [];
  const metadata=await sharp(buffer).metadata();
  const imageWidth=metadata.width||0,imageHeight=metadata.height||0;
  if(!imageWidth||!imageHeight)return [];
  // 向内收缩，避免相邻颜色款、背景与人物皮肤污染主体色取样。
  const insetX=box.width*.08,insetY=box.height*.06;
  const normalizedX=Math.max(0,box.x+insetX),normalizedY=Math.max(0,box.y+insetY);
  const normalizedWidth=Math.max(.01,Math.min(1-normalizedX,box.width-insetX*2));
  const normalizedHeight=Math.max(.01,Math.min(1-normalizedY,box.height-insetY*2));
  const left=Math.min(imageWidth-1,Math.max(0,Math.floor(normalizedX*imageWidth)));
  const top=Math.min(imageHeight-1,Math.max(0,Math.floor(normalizedY*imageHeight)));
  const width=Math.max(1,Math.min(imageWidth-left,Math.round(normalizedWidth*imageWidth)));
  const height=Math.max(1,Math.min(imageHeight-top,Math.round(normalizedHeight*imageHeight)));
  const {data,info}=await sharp(buffer)
    .extract({left,top,width,height})
    .resize({width:360,height:360,fit:"inside",withoutEnlargement:true})
    .raw()
    .toBuffer({resolveWithObject:true});
  return extractColorPalette(data,info.channels,8);
}

export type GarmentColorResult = {
  primaryColor: { name: string; hex: string; confidence: number } | null;
  secondaryColors: Array<{ name: string; hex: string; confidence: number }>;
  accentColors: Array<{ name: string; hex: string; confidence: number }>;
  colorVariants: Array<{ name: string; hex: string; order: number; confidence: number }>;
  confidence: number;
  needsReview: boolean;
  reviewReason?: string;
  /** 这次结果是谁给出的：视觉模型、仅本地像素分析，还是沿用缓存。界面据此如实说明，不再显示百分比。 */
  analysisSource?: "vision" | "local-pixels" | "cache";
  /** 视觉模型失败时的原因（仅 local-pixels）。 */
  failureReason?: string;
  /** 图中服装件数核对：模型数出的件数、实际列出的款数、有问题时的说明，以及是否重试过。 */
  countCheck?: { declared?: number; listed: number; problem?: string; retried: boolean };
  /** 兼容旧接口：复色流程使用的色卡列表 */
  colors: Array<{ name: string; generationName:string; hex: string; trimColorName: string; trimHex: string; trimPart:string; confidence: number; boundingBox?: {x:number;y:number;width:number;height:number}; designDetails:string[]; materialFeatures:string; colorRegions:Array<{part:string;colorName:string;hex:string;confidence:number}>; isUniformColor:boolean; uniformColorConfidence:number; occlusion:"none"|"partial"|"heavy"; occlusionPolicy:"visible_only"|"extend_uniform"; occlusionReason:string; styleRelation:"same"|"explicit_difference"|"uncertain"; structureMode:"same_style"|"explicit_variant"; structureDifferenceConfidence:number; structureDifferences:string[]; needsReview:boolean; reviewReason?:string; sampledStripe?: TargetColor["sampledStripe"]; stripeNeedsReview?: boolean }>;
};

export async function analyzeGarmentColors(
  imageUrl: string,
  baseStyleImageUrl?: string,
  options: { force?: boolean } = {},
): Promise<GarmentColorResult> {
  const [visionRuntime, fallbackRuntime, input, baseInput] = await Promise.all([
    resolveProductAnalysisModel(),
    resolveProductAnalysisModel("fallback").catch(()=>undefined),
    localImage(imageUrl),
    baseStyleImageUrl&&baseStyleImageUrl!==imageUrl?localImage(baseStyleImageUrl):Promise.resolve(undefined),
  ]);
  const cacheKey = colorAnalysisCacheKey(input, baseInput);
  if (!options.force) {
    const cached = await getCachedColorAnalysis<GarmentColorResult>(cacheKey);
    if (cached?.colors?.length) return { ...cached, analysisSource: "cache" };
  }
  const [normalized,normalizedBase]=await Promise.all([
    resizeToJpeg(input,960,82),
    baseInput?resizeToJpeg(baseInput,960,82):Promise.resolve(undefined),
  ]);

  try {
    const imageSize = await sharp(normalized).metadata();
    const coordinateSize = { width: imageSize.width || 0, height: imageSize.height || 0 };
    // 视觉模型：定位服装区域并给出标准颜色名与边饰色
    const system="你是电商服装同款多色识别助手。必须把参考图中的每一个颜色款分别建立独立档案，绝不能假设各颜色款只有主体色不同，也不能把某一款的局部配色、材质观察或表面设计套给另一款。每一颜色款必须拆分为主体大面积颜色和真实可见的不同设计部位颜色。逐部位识别领口、领座、袖口、下摆、门襟、包边、滚边、条纹、拼接、撞色、口袋、印花、波点、刺绣、Logo、车线、扣子、拉链及其他五金的颜色；只有该部位与主体确实不同色时才记录。还要分别记录每一款可见的面料类别、织法/针法、纹理、厚薄、光泽、透明度、绒感、褶皱响应、垂感，以及波点/印花大小密度、排列、拼接与包边关系等表面设计细节。参考图可能是正面/背面/侧面/细节/平铺/上身等任意视角，必须先判断视角与可见范围，再只依据真实可见内容识别，不因角度、褶皱、透视、阴影或高光把同一固有色误判成不同颜色。必须忽略人物、背景、皮肤、头发、鞋子、道具、衣架和无关文字。默认所有颜色款都是同款不同色：原款结构与部位边界保持不变；只提取每一款自己的对应部位颜色和可见表面表现，不允许把颜色或拍摄差异误判成版型结构差异。";
    const observationPrompt=`${normalizedBase?"图片顺序：第1张是三姿势已确认图/原款结构与部位布局基准，第2张是多颜色参考图。第1张锁定款式、结构、部位数量与位置；第2张提供每一颜色款各自独立的主体色、设计部位颜色、材质观察与表面设计细节。":"当前只有颜色参考图，无法与原款直接比对，因此所有颜色款默认按同款结构处理。"}\n先逐个圈定每个颜色款的整件范围并独立处理，禁止跨框借色或借细节。对每一款先识别主体大面积颜色，再逐项检查领口、袖口、下摆、门襟、包边、条纹、拼接、撞色、口袋、印花、波点、刺绣、Logo、车线、扣子、拉链和五金。每一款必须先明确判断“真正纯色”或“存在波点/条纹/格纹/印花/刺绣/Logo等图案”，然后再命名；不能只根据主体色命名。对深色、酒红色、深棕色、藏蓝色等低明度款必须放大检查低对比图案：即使波点只比底色深或浅一点、受压缩后不醒目，只要能看到重复圆点、规律间距或连续排列，就必须识别为波点款，写入 colorRegions 和 designDetails，isUniformColor 必须为 false；只有放大检查后完全没有任何重复图案证据，才允许标为纯色。若同图其他颜色款呈现相同图案布局，只能把它当作“提醒仔细检查当前款”的线索，最终仍须在当前款自身像素中看到证据，禁止无证据照搬。凡与主体色不同且清晰可见的部位都写入该款自己的 colorRegions，part 必须是明确部位名称，不能只写“辅色”。同一部位多道不同颜色分别编号记录；波点或印花存在多色时每种颜色分别记录。扣子或五金仅在其颜色确实随该颜色款变化且证据清晰时记录；看不清则沿用原款并降低置信度。普通真正统一单色款的 colorRegions 才为空。每一款的 designDetails 必须记录其可见色区关系、波点/印花的颜色与大小密度排列、包边/拼接/车线等表面设计观察；materialFeatures 必须记录该款可见的面料、织法、纹理、厚薄、光泽、透明度、绒感、褶皱响应和垂感。不得把小面积阴影、普通高光或面料纹理当成另一种配色，也不得把拍摄光线造成的观感差异误判成换材质。\n【特殊表面工艺 · 必须单独识别】先判断每一款有没有金属感涂层、烫金/烫银箔、珠光、闪粉、亮片、漆皮或 PU 涂层：这类反光是固定在布面上的材质（在褶皱凹处、平面和边缘都存在，颜色与底布明显不同，常呈斑驳、做旧或大面积覆盖），不是光线高光。有这类工艺时 surfaceFinish 必须填对应值（metallic/foil/pearlescent/glitter/sequin/patent/coated），并分别填写 baseColorName/baseHex=涂层下面露出的底布颜色、coatingColorName/coatingHex=涂层本身的颜色（如金色、银色），coatingCoverage 写覆盖方式（如“斑驳做旧覆盖全身”“均匀覆盖”）；name 必须同时体现两者，例如“金箔蓝牛仔”“银色涂层浅蓝牛仔”，不能只写底布色或只写涂层色；hex 写整体观感的主色；isUniformColor 必须为 false。没有这类工艺时 surfaceFinish 为 none，其余四项为空。\n重点区分相近颜色：黑色/深灰/炭灰、白色/米白/奶白、棕色/深棕/咖色、卡其/驼色/杏色/米色、蓝色/深蓝/藏蓝/牛仔蓝、绿色/军绿/墨绿/橄榄绿，以及酒红色/勃艮第红/枣红色/暗红色/棕红色。name 只写主体行业颜色名；完整作图名称由系统根据 colorRegions 自动组合，例如酒红色主体配深色波点应显示为“酒红色深色波点”，绝不能显示“酒红色纯色”。【先数件数，再逐件识别】先仔细数一遍：图里一共摆着/挂着/穿着几件不同颜色的服装（颜色相近的也各算一件，例如米白、象牙白、奶油白是三件；被遮挡一部分但能看出是独立一件的也要算；同一件的正反面、同一件的局部特写不重复算）。把这个数字写进 garmentCount，然后 colors 必须恰好列出这么多项，一件一项，按从左到右、从上到下排序，每一项都必须给出 boundingBox。不得把两件合并成一项，也不得漏掉任何一件。每一项的 name 必须和它自己的 hex 对得上：粉色的衣服不能叫米白色，名字只描述这一件的颜色。只返回 {"garmentCount":数字,"colors":[...]}，colors 最多12项。每项字段类型必须严格为：name:string，hex:"#RRGGBB"，trimColorName:string，trimHex:"#RRGGBB"或""，trimPart:string，confidence:0到1数字，boundingBox:{x,y,width,height}（0到1），designDetails:string[]，materialFeatures:string，surfaceFinish:"none"|"metallic"|"foil"|"pearlescent"|"glitter"|"sequin"|"patent"|"coated"，baseColorName:string，baseHex:"#RRGGBB"或""，coatingColorName:string，coatingHex:"#RRGGBB"或""，coatingCoverage:string，colorRegions:[{part:string,colorName:string,hex:"#RRGGBB"或"",confidence:0到1数字}]，isUniformColor:boolean，uniformColorConfidence:0到1数字，occlusion:"none"|"partial"|"heavy"，occlusionReason:string，styleRelation:"same"|"explicit_difference"|"uncertain"，structureDifferenceConfidence:0到1数字，structureDifferences:string[]。数组和枚举类型必须严格遵守。styleRelation 默认 same；只有清晰、直接且不是遮挡、折叠或视角造成的差异才可为 explicit_difference。${normalizedBase?"必须以第1张原款图作为版型和结构布局基准。":"没有原款对比图时禁止判定 explicit_difference。"}无法确认时降低置信度，不得猜测。`;
    const stripePrompt = `${observationPrompt}\n【定位坐标】颜色参考图尺寸为 ${coordinateSize.width}×${coordinateSize.height}；所有框只相对于这张颜色参考图，不能使用原款图的坐标。原点在左上角；x、width 是图宽的比例，y、height 是图高的比例，四个值全部必须是 0～1 小数，不输出像素、百分数或千分坐标。逐框检查 x+width≤1、y+height≤1，款号或行号不能写入 y。合法示例：{"x":0.1,"y":0.15,"width":0.12,"height":0.8}。无法定位时省略 boundingBox，保留颜色信息供人工框选。\n【同底色条纹款】衣身底色相同但条纹颜色不同的服装各算一个色款。逐件给出自己的整件 boundingBox，在 colorRegions 记录条纹部位与估计 HEX，并额外返回 stripeSampleBoxes（2 至 6 个 {x,y,width,height} 小框，坐标按颜色参考图归一化）。每个小框只覆盖本件一条可见条纹内部的平整像素，分布在不同高度，避开底布、相邻服装、条纹边缘、阴影和反光。多种条纹色混合或位置不确定时留空数组。遮挡时沿用底图布局，仅识别看得见的颜色。`;
    const requestAnalysis=(runtime:typeof visionRuntime)=>normalizedBase
      ?requestMultiVisionJson(runtime,[toDataUrl(normalizedBase,"image/jpeg"),toDataUrl(normalized,"image/jpeg")],system,stripePrompt)
      :requestVisionJson(runtime,toDataUrl(normalized,"image/jpeg"),system,stripePrompt);
    const distinctFallback=fallbackRuntime&&(
      fallbackRuntime.id!==visionRuntime.id||fallbackRuntime.model!==visionRuntime.model
    )?fallbackRuntime:undefined;
    const visionRequest=requestAnalysis(visionRuntime).catch(async primaryError=>{
      if(!distinctFallback)throw primaryError;
      try{return await requestAnalysis(distinctFallback)}catch(fallbackError){
        throw new Error(`主视觉模型失败：${visualFailureReason(primaryError)}；备用视觉模型失败：${visualFailureReason(fallbackError)}`);
      }
    });
    // 本地白平衡/聚类与远程视觉识别并行，减少一次识别的总等待时间。
    const [structured,remoteAnalysis]=await Promise.all([
      extractStructuredColors(normalized),
      visionRequest.then(raw=>({ok:true as const,raw})).catch(error=>({ok:false as const,error})),
    ]);
    if(!remoteAnalysis.ok)return {...localColorFallbackResult(structured,remoteAnalysis.error),analysisSource:"local-pixels" as const,failureReason:visualFailureReason(remoteAnalysis.error)};
    let parsed = parseColorAnalysisPayload(remoteAnalysis.raw, coordinateSize);
    // 仅在真正漏件或多件（countProblem）时重跑一次；颜色与命名一律以框内真实像素吸色为准，不再白跑第二次大模型。
    let audit = auditColorCount(parsed.garmentCount, parsed.colors);
    let retried = false;
    if (audit.countProblem && audit.retryHint) {
      retried = true;
      try {
        const retryPrompt = `${stripePrompt}\n【上一次识别有误，请重新数并纠正】${audit.retryHint}。请重新仔细数一遍图中不同颜色的服装件数，逐件列出，不要漏件，名字必须和色值一致。`;
        const retryRaw = normalizedBase
          ? await requestMultiVisionJson(visionRuntime, [toDataUrl(normalizedBase, "image/jpeg"), toDataUrl(normalized, "image/jpeg")], system, retryPrompt)
          : await requestVisionJson(visionRuntime, toDataUrl(normalized, "image/jpeg"), system, retryPrompt);
        const retryParsed = parseColorAnalysisPayload(retryRaw, coordinateSize);
        const retryAudit = auditColorCount(retryParsed.garmentCount, retryParsed.colors);
        const better =
          (retryAudit.countProblem ? 1 : 0) + retryAudit.nameMismatches.length <
          (audit.countProblem ? 1 : 0) + audit.nameMismatches.length;
        if (better) {
          parsed = retryParsed;
          audit = retryAudit;
        }
      } catch {
        /* 重试失败不影响第一次的结果，下面会按第一次的自检结果标记人工确认 */
      }
    }

    // 视觉语义与本地 Lab 感知色差表交叉校准，不再额外调用一次颜色命名模型。
    const detectedNames=new Map(parsed.colors.map(item=>[item.hex.toUpperCase(),item.name]));
    // 始终解码像素图，保证每一款都能在框内精准汲取主体色与条纹色（不再依赖模型是否返回 stripeSampleBoxes）
    const stripePixels = await sharp(input).rotate().resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true })
      .toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const allAutoCropCandidates = parsed.colors.map((item, idx) => ({
      id: `variant-${idx}`,
      name: item.name,
      hex: item.hex.toUpperCase(),
    }));
    const resolvedColors = await Promise.all(parsed.colors.map(async (item, index) => {
      const remoteHex = item.hex.toUpperCase();
      // 若模型未给出有效 boundingBox，先用本地像素算法自动定位该色款区域
      let effectiveBox = item.boundingBox;
      if (!effectiveBox || effectiveBox.width < 0.05 || effectiveBox.height < 0.08) {
        const autoLocated = await detectAutoColorCropRegion(
          normalized,
          allAutoCropCandidates[index],
          allAutoCropCandidates,
        );
        effectiveBox = autoLocated.region;
      }
      const localPalette=await extractColorwayPalette(normalized,effectiveBox);
      // 每一款强制从原图框内真实像素吸取主体色（按像素占比最高的主色簇优先，不再用模型猜测色覆盖真实像素色）
      const dominantLocal=[...localPalette].sort((left,right)=>right.pixelRatio-left.pixelRatio)[0];
      const closestLocal=[...localPalette].sort((left,right)=>colorDistance(left.hex,remoteHex)-colorDistance(right.hex,remoteHex))[0];
      const pickedLocal=
        closestLocal && closestLocal.pixelRatio>=.12 && colorDistance(closestLocal.hex,remoteHex)<=24
          ? closestLocal
          : dominantLocal;
      const evidenceDistance=pickedLocal?colorDistance(pickedLocal.hex,remoteHex):Number.POSITIVE_INFINITY;
      const reliablePixelEvidence=Boolean(pickedLocal&&pickedLocal.pixelRatio>=.015);
      // 只要框内有真实像素，就强制使用实拍吸取的真实 HEX
      const upper=reliablePixelEvidence?pickedLocal!.hex.toUpperCase():remoteHex;
      const evidenceConfidence=reliablePixelEvidence
        ?Math.max(.72,Math.min(.98,.72+pickedLocal!.pixelRatio*.26))
        :(effectiveBox?.width&&effectiveBox?.height ? .5 : .4);
      const confidence=Math.min(.98,Number((item.confidence*.5+evidenceConfidence*.5).toFixed(3)));
      const hexName=readableColorName(upper,[]);
      const nameConflictsWithHex=nameContradictsHex(item.name,upper);
      // 模型起的名字和实拍吸取的真实色值对不上时，直接以实拍吸取的色值为准自动命名。
      const name=nameConflictsWithHex?hexName:chooseSpecificColorName(item.name,hexName);
      const detectedTrimPart=normalizeTrimPart(item.trimPart,item.designDetails);
      // 优先使用像素级“上下衣身夹心条纹带”自动识别精准条纹色（排除了相邻色款和背景干扰）
      const pixelStripe = effectiveBox
        ? detectAutoStripeColorFromRegion(
            { data: stripePixels.data, width: stripePixels.info.width, height: stripePixels.info.height, channels: stripePixels.info.channels },
            effectiveBox,
            upper,
          )
        : undefined;
      // 若款内存在明显对比色簇（条纹/包边），优先采用像素级条纹识别结果，其次回退到局部对比色簇
      const contrastLocal=pixelStripe
        ? { hex: pixelStripe.hex, pixelRatio: 0.1 }
        : (reliablePixelEvidence
          ? [...localPalette]
              .filter(entry=>entry.pixelRatio>=.02&&colorDistance(entry.hex,upper)>=26)
              .sort((left,right)=>right.pixelRatio-left.pixelRatio)[0]
          : undefined);
      const colorRegions=item.colorRegions.map(region=>({
        ...region,
        colorName: contrastLocal&&isComplexColorPart(region.part)?readableColorName(contrastLocal.hex,[]):region.colorName,
        hex:(contrastLocal&&isComplexColorPart(region.part)?contrastLocal.hex:region.hex).toUpperCase(),
      }));
      const detectedStrongStripe = Boolean(pixelStripe && pixelStripe.sampleCount >= 20);
      const complexColorway=isComplexColorPart(detectedTrimPart)||colorRegions.some(region=>isComplexColorPart(region.part))||detectedStrongStripe;
      const trimPart=complexColorway?(detectedTrimPart || (detectedStrongStripe ? "条纹" : "")):"";
      const trimColorName=complexColorway?(contrastLocal?readableColorName(contrastLocal.hex,[]):item.trimColorName):"";
      const trimHex=complexColorway?(contrastLocal?contrastLocal.hex.toUpperCase():item.trimHex.toUpperCase()):"";
      const hasVisiblePattern=colorRegions.some(region=>isComplexColorPart(region.part))||item.designDetails.some(detail=>/波点|圆点|条纹|格纹|印花|刺绣|Logo|字母|花卉/i.test(detail))||detectedStrongStripe;
      const specialFinish=item.surfaceFinish!=="none";
      const isUniformColor=item.isUniformColor&&!specialFinish&&!hasVisiblePattern&&colorRegions.length===0;
      // 特殊表面工艺写进 materialFeatures，复色提示词和验收都读这一段。
      const materialFeatures=surfaceFinishMaterialText({surfaceFinish:item.surfaceFinish,baseColorName:item.baseColorName,baseHex:item.baseHex.toUpperCase(),coatingColorName:item.coatingColorName,coatingHex:item.coatingHex.toUpperCase(),coatingCoverage:item.coatingCoverage,materialFeatures:item.materialFeatures});
      const occlusionPolicy:"visible_only"|"extend_uniform"=item.occlusion!=="none"&&isUniformColor&&item.uniformColorConfidence>=0.75?"extend_uniform":"visible_only";
      const occlusionNeedsReview=item.occlusion!=="none"&&occlusionPolicy!=="extend_uniform";
      const structureMode=resolveRecolorStructureMode(item.styleRelation,item.structureDifferenceConfidence,item.structureDifferences);
      const structureNeedsReview=recolorStructureNeedsReview(item.styleRelation,item.structureDifferenceConfidence,item.structureDifferences,item.occlusion);
      const colorEvidenceNeedsReview=!reliablePixelEvidence;
      const reviewReason=colorEvidenceNeedsReview
        ?"当前颜色款缺少可靠的框内像素证据，请重新框选完整单件服装"
        :structureNeedsReview
        ?"颜色款结构差异证据不足或被遮挡，请确认；未确认前必须沿用原款布局"
        :occlusionNeedsReview
        ?item.occlusionReason||"参考图存在遮挡，且无法确认整件服装为统一颜色，禁止自动推断遮挡区域"
        :undefined;
      void evidenceDistance;
      const nameReviewReason=nameConflictsWithHex?`模型给这件起的名字“${item.name}”与色值 ${upper} 对不上，已改用按色值得出的“${name}”，请核对`:undefined;
      const hasStripe = /条纹|stripe/i.test(trimPart) || colorRegions.some(({ part }) => /条纹|stripe/i.test(part));
      const boxStripe = hasStripe && !specialFinish && effectiveBox && !audit.countProblem
        ? resolveAutoStripeColor({ data: stripePixels.data, width: stripePixels.info.width, height: stripePixels.info.height }, {
          hex: upper, trimPart, trimHex, colorRegions, boundingBox: effectiveBox,
          stripeSampleBoxes: item.stripeSampleBoxes.filter((box) => box !== undefined),
        })
        : undefined;
      const stripe = boxStripe || (hasStripe && !specialFinish && pixelStripe && !audit.countProblem
        ? { name: pixelStripe.name, hex: pixelStripe.hex, regions: pixelStripe.regions }
        : undefined);
      const otherPattern = colorRegions.some(({ part }) =>
        isComplexColorPart(part) && !/条纹|stripe/i.test(part),
      ) || (isComplexColorPart(trimPart) && !/条纹|stripe/i.test(trimPart));
      // 仅当模型明确提供了多点条纹采样框且无其他图案时标为“纯同底色条纹款”sampledStripe；
      // 多底色条纹款（如 R19589 6色）保留主体色名，通过 trimColorName/trimHex 精准保存条纹色。
      const verifiedStripe = boxStripe && !otherPattern && reliablePixelEvidence && structureMode === "same_style" &&
        !structureNeedsReview && !item.structureDifferences.length;
      const calibratedRegions = stripe ? colorRegions.map((region) =>
        stripe.regions.includes(region.part) || /条纹|stripe/i.test(region.part)
          ? { ...region, colorName: stripe.name, hex: stripe.hex }
          : region,
      ) : colorRegions;
      const calibratedTrim = stripe && /条纹|stripe/i.test(trimPart)
        ? { trimColorName: stripe.name, trimHex: stripe.hex }
        : { trimColorName, trimHex };
      const stripeNeedsReview = hasStripe && !stripe;
      return {
        ...item, boundingBox: effectiveBox, hex: upper, confidence, ...calibratedTrim, name, trimPart,
        colorRegions: calibratedRegions, isUniformColor, materialFeatures,
        generationName: verifiedStripe ? `${boxStripe.name}条纹` : generationColorName(name, calibratedTrim.trimColorName, trimPart, calibratedRegions),
        occlusionPolicy, structureMode,
        ...(verifiedStripe ? { sampledStripe: { ...boxStripe, source: "automatic" as const } } : {}),
        stripeNeedsReview,
        needsReview: !verifiedStripe && (colorEvidenceNeedsReview || occlusionNeedsReview || structureNeedsReview || nameConflictsWithHex || stripeNeedsReview),
        reviewReason: verifiedStripe ? undefined : reviewReason || nameReviewReason || (stripeNeedsReview ? "条纹取样证据不足，请核对颜色或手动校色" : undefined),
      };
    }));
    const nameOf = (hex: string) => {
      const upper = hex.toUpperCase();
      return chooseSpecificColorName(detectedNames.get(upper),readableColorName(upper, []));
    };

    const primaryHex = structured.primaryColor?.hex.toUpperCase();
    const visionPrimary = resolvedColors[0];
    const primaryColor = primaryHex
      ? {
          name: chooseSpecificColorName(
            detectedNames.get(primaryHex) || visionPrimary?.name,
            readableColorName(primaryHex, []),
          ),
          hex: primaryHex,
          confidence: structured.primaryColor!.confidence,
        }
      : null;

    const secondaryColors = structured.secondaryColors.map((item) => ({
      name: nameOf(item.hex),
      hex: item.hex,
      confidence: item.confidence,
    }));
    const accentColors = structured.accentColors.map((item) => ({
      name: nameOf(item.hex),
      hex: item.hex,
      confidence: item.confidence,
    }));
    const colorVariants = structured.colorVariants.map((item) => ({
      name: nameOf(item.hex),
      hex: item.hex,
      order: item.order,
      confidence: item.confidence,
    }));

    // 多色款：如果视觉模型识别到多个颜色，且本地聚类也确认了多种主色，合并为变体列表
    const missingVariantBox = resolvedColors.some((item) => !item.boundingBox);
    const missingTrimPart = resolvedColors.some((item) => Boolean(item.trimColorName) && !item.trimPart);
    const missingRegionColorName = resolvedColors.some((item) =>
      item.colorRegions.some((region) => region.colorName === "待人工确认"),
    );
    const needsReview = structured.needsReview || resolvedColors.some((item) => item.needsReview || (item.confidence ?? 0.5) < 0.65) || Boolean(audit.countProblem) || missingVariantBox || missingTrimPart || missingRegionColorName;
    const reviewReason = audit.countProblem
      ? `${audit.countProblem}${retried ? "（已自动重新识别一次仍未解决）" : ""}，请对照图片补充或手动添加遗漏的颜色款`
      : structured.needsReview
      ? structured.reviewReason
      : missingVariantBox
        ? "部分颜色款未可靠定位，需要人工框选该颜色款的整件服装"
      : missingTrimPart
        ? "识别到了辅色，但未能确认辅色位于包边、条纹或其他部位，需要人工确认"
      : missingRegionColorName
        ? "部分局部颜色名称无法从参考图可靠确认，需要人工检查"
      : resolvedColors.some((item) => item.needsReview)
        ? resolvedColors.find((item) => item.needsReview)?.reviewReason || "部分颜色款存在遮挡或不可见区域，需要人工确认"
      : resolvedColors.some((item) => (item.confidence ?? 0.5) < 0.65)
        ? "存在颜色置信度较低或相近色，建议人工确认"
        : undefined;

    const perColorConfidence=Math.round(resolvedColors.reduce((sum,item)=>sum+item.confidence,0)/Math.max(1,resolvedColors.length)*100);
    const result: GarmentColorResult = {
      primaryColor,
      secondaryColors,
      accentColors,
      colorVariants,
      // 整体置信度代表每个颜色款均有可靠证据，而不是整张图最大色块的置信度。
      confidence: Math.min(98,perColorConfidence),
      needsReview,
      reviewReason,
      analysisSource: "vision",
      countCheck: { declared: audit.declared, listed: resolvedColors.length, problem: audit.countProblem, retried },
      colors: resolvedColors,
    };
    await putCachedColorAnalysis(cacheKey, result);
    return result;
  } catch (error) {
    throw new Error(`颜色识别失败：${describeColorAnalysisError(error)}`, { cause: error });
  }
}
