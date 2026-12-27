import "server-only";
import sharp from "sharp";
import { z } from "zod";
import type { GarmentAiDetails } from "@/lib/confirmed-garment";
import { CONFIRMED_DETAIL_KEYS, CONFIRMED_DETAIL_LABELS } from "@/lib/confirmed-garment";

type ConfirmedDetailKey = (typeof CONFIRMED_DETAIL_KEYS)[number];
import { resolveProductAnalysisModel } from "./provider-settings";
import { localImage, toDataUrl } from "./storage";
import { requestMultiVisionJson, requestVisionJson } from "./vision-chat";
import { runTryOnVisionAnalysis } from "./tryon-vision-retry";

const fastGarmentResponseSchema = z.object({
  needsManualCrop: z.boolean().optional().default(false),
  productType: z.enum(["上衣", "裤装", "连衣裙", "半身裙", "套装"]).nullable().optional(),
  mainColor: z.string().max(180).optional().default(""),
  buttonCount: z.union([z.number().int().min(0).max(999), z.null()]).optional(),
  neckline: z.string().max(180).optional().default(""),
  sleeve: z.string().max(180).optional().default(""),
  hem: z.string().max(180).optional().default(""),
  pockets: z.string().max(180).optional().default(""),
  construction: z.string().max(180).optional().default(""),
  material: z.string().max(180).optional().default(""),
  notes: z.string().max(600).optional().default(""),
});

export type FastGarmentRecognitionResult = {
  details: GarmentAiDetails;
  needsManualCrop: boolean;
  elapsedMs: number;
  cached: boolean;
};

type CacheEntry = {
  details: GarmentAiDetails;
  needsManualCrop: boolean;
  cachedAt: number;
};

const FAST_CACHE = new Map<string, CacheEntry>();
const MAX_CACHE_ENTRIES = 60;

function trimCache() {
  if (FAST_CACHE.size <= MAX_CACHE_ENTRIES) return;
  const oldestKey = FAST_CACHE.keys().next().value;
  if (oldestKey) FAST_CACHE.delete(oldestKey);
}

/**
 * 为视觉模型生成轻量化高清图（主图最长边 1280px、特写 960px，JPEG q=86）。
 * 体积通常仅 90–170KB，既保留坑条/针织/走线/抽绳纹理，又大幅降低上传与视觉编码耗时。
 */
async function compactForFastVision(url: string, maxEdge: number): Promise<string> {
  const raw = await localImage(url);
  const buffer = await sharp(raw)
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  return toDataUrl(buffer, "image/jpeg");
}

function cleanText(raw: string | undefined, maxLen: number): string {
  const v = (raw || "").trim().replace(/\s+/g, " ");
  if (!v || /^(?:无明显|无法从图片确认|无法确认|未知|不确定|不适用|n\/a|none|null)$/i.test(v)) {
    return "";
  }
  return v.slice(0, maxLen);
}

/**
 * 专用于「商品资料 → AI 填写资料」的快准狠识别：
 * 直接输出 10 个表单字段（约 200–350 tokens，速度比 30 字段全量锁快 3–5 倍），
 * 并针对电商拼图（主模特 + 局部材质/腰头特写 + 多色排图）自动锁定主售单品、深度读取面料材质与工艺。
 */
export async function analyzeConfirmedGarmentFast(params: {
  primaryImage: string;
  detailImages: Array<{ key: ConfirmedDetailKey; url: string; note?: string }>;
  sourceSignature: string;
}): Promise<FastGarmentRecognitionResult> {
  const startedAt = Date.now();
  const runtime = await resolveProductAnalysisModel();
  const cacheKey = `${runtime.baseUrl}:${runtime.model}:${params.sourceSignature}`;
  const hit = FAST_CACHE.get(cacheKey);
  if (hit && Date.now() - hit.cachedAt < 30 * 60 * 1000) {
    return {
      details: hit.details,
      needsManualCrop: hit.needsManualCrop,
      elapsedMs: Date.now() - startedAt,
      cached: true,
    };
  }

  const imageTasks = [
    compactForFastVision(params.primaryImage, 1280),
    ...params.detailImages.slice(0, 6).map((item) => compactForFastVision(item.url, 960)),
  ];
  const dataUrls = await Promise.all(imageTasks);

  const roleLines = [
    "图1=商品主图",
    ...params.detailImages.slice(0, 6).map(
      (item, idx) =>
        `图${idx + 2}=${CONFIRMED_DETAIL_LABELS[item.key]}${item.note ? `（用户备注：${item.note}）` : ""}`,
    ),
  ].join("；");

  const systemPrompt =
    "你是资深跨境女装/服饰商品制版与面料质检专家。严格依据图片真实可见特征，快速、精准、精炼地输出单行合法 JSON，不写废话，不编造成分百分比或实测尺码。";

  const userPrompt = `${roleLines}。
请直接提取本次售卖主商品的准确资料并输出单行 JSON：
{"needsManualCrop":false,"productType":"上衣|裤装|连衣裙|半身裙|套装|null","mainColor":"","buttonCount":null,"neckline":"","sleeve":"","hem":"","pockets":"","construction":"","material":"","notes":""}

核心判定规则（务必快、准、狠）：
1. 【电商拼图智能锁定】若图1是商品拼图（例如：左侧模特穿着主款 + 右上/局部面料或腰头特写 + 右下/侧面多色陈列图），不要报错！请自动锁定模特身上展示的主售单品为主色与主版型，并充分利用同图中的局部特写格来精准判断面料织法、肌理、腰头、抽绳、纽扣、走线，把 needsManualCrop 设为 false。只有当图中并排出现多套同等大小、完全不同款式且无法分辨主售款时，才将 needsManualCrop 设为 true。
2. 【精准判定服装类型（productType）】结合局部特写与多色陈列判断实际售卖的是单品还是套装：例如特写和多色陈列全部都是裤子、模特上身只是基础白T恤搭配时，productType 必须是 "裤装"（绝不能误判为"套装"），此时 neckline 与 sleeve 留空 ""；同理半身裙或单件上衣也只描述目标单品本身。
3. 【面料与表面工艺（material）重点提准】必须仔细查看主图褶皱及所有特写区域，用 15–60 字精准写清：① 织法与肌理（如竖向细坑条/罗纹针织、平纹棉麻质感、斜纹梭织、顺滑雪纺、华夫格、压褶、灯芯绒、微弹牛仔等）；② 厚薄与垂坠感（如轻薄透气、中厚挺括、柔软垂顺有垂感）；③ 表面光泽与工艺（如哑光无光泽、柔和微光、金属涂层/烫金/亮片/做旧水洗）。严禁臆造“100%棉/聚酯纤维”等无法肉眼确认的成分百分比。
4. 【各字段精炼规范】
   - mainColor：去光影后的主售单品固有色（如“浅卡其色”“燕麦米色”“藏青色”“深酒红色”）。
   - buttonCount：整件清晰确认无纽扣填 0；全部纽扣完整可见时填准确整数；被遮挡或看不清填 null。
   - neckline / sleeve：仅上衣/连衣裙/套装填写（如“V领撞色包边”“无袖宽肩带”），裤装/半身裙填 ""。
   - hem：写下摆或裤脚特征（如“宽松直筒阔腿长裤脚，平直自然垂坠”或“双道黑色条纹罗纹裤脚”）。
   - pockets：写清口袋数量、位置与形态（如“两侧隐形斜插袋”或“无外贴袋”）。
   - construction：写版型、廓形、腰头/门襟/闭合方式与衣长/裤长（如“高腰松紧腰头配同色系带抽绳；宽松直筒阔腿拖地长裤”）。
   - notes：仅补充上面未写到的必须保留特征（如条纹根数位置、系带样式、特殊缝线、印花/刺绣）；不要重复已填字段。`;

  const raw = await runTryOnVisionAnalysis(() =>
    dataUrls.length > 1
      ? requestMultiVisionJson(runtime, dataUrls, systemPrompt, userPrompt)
      : requestVisionJson(runtime, dataUrls[0], systemPrompt, userPrompt),
  );

  const parsed = fastGarmentResponseSchema.parse(raw);

  // 裤装/半身裙自动清空领口和袖型，防止误把搭配上衣写进裤装资料
  const isBottomOnly = parsed.productType === "裤装" || parsed.productType === "半身裙";

  const details: GarmentAiDetails = {
    productType: parsed.productType ?? undefined,
    mainColor: cleanText(parsed.mainColor, 180),
    buttonCount: typeof parsed.buttonCount === "number" ? parsed.buttonCount : undefined,
    neckline: isBottomOnly ? "" : cleanText(parsed.neckline, 180),
    sleeve: isBottomOnly ? "" : cleanText(parsed.sleeve, 180),
    hem: cleanText(parsed.hem, 180),
    pockets: cleanText(parsed.pockets, 180),
    construction: cleanText(parsed.construction, 180),
    material: cleanText(parsed.material, 180),
    notes: cleanText(parsed.notes, 600),
  };

  FAST_CACHE.set(cacheKey, {
    details,
    needsManualCrop: parsed.needsManualCrop,
    cachedAt: Date.now(),
  });
  trimCache();

  return {
    details,
    needsManualCrop: parsed.needsManualCrop,
    elapsedMs: Date.now() - startedAt,
    cached: false,
  };
}
