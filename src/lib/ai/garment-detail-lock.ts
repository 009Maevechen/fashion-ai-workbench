import "server-only";
import { z } from "zod";
import type { GarmentDetailLock, Project } from "@/lib/db";
import {
  GARMENT_DETAIL_FIELD_KEYS,
  GARMENT_DETAIL_FIELD_LABELS,
  buildGarmentDetailProtectedDetails,
  buildManualGarmentDetailLock,
  collectGarmentDetailReferences,
  garmentDetailSourceSignature,
  reconcileUnsupportedPocketClaims,
} from "@/lib/garment-detail-lock";
import { resolveProductAnalysisModel } from "./provider-settings";
import { localImage, toDataUrl } from "./storage";
import { prepareProviderInput } from "./validators";
import { requestMultiVisionJson, requestVisionJson } from "./vision-chat";
import { runTryOnVisionAnalysis } from "./tryon-vision-retry";
import { GARMENT_VISUAL_EVIDENCE_RULE, garmentReferenceNoteEvidence, reconcilePartialGarmentCounts } from "../garment-evidence-policy";
import { applyConfirmedButtonCount, assertConfirmedButtonCount, confirmedButtonCountPrompt, stripButtonCountText } from "../garment-button-count";

const fieldSchema = z.object({
  value: z
    .string()
    .min(1)
    .max(600)
    .transform((value) => value.trim().slice(0, 300)),
  confidence: z.coerce.number().min(0).max(1),
  visibility: z.enum(["visible", "not_visible", "not_applicable"]),
  sourceRoles: z.array(z.string().min(1).max(60)).max(6).default([]),
});
const responseSchema = z.object({
  fields: z.record(z.string(), fieldSchema),
  hasMultipleGarments: z.boolean(),
  primaryView: z.enum(["front", "back", "side", "unknown"]).optional().default("unknown"),
  freshProduct: z.object({
    productType: z.enum(["上衣", "裤装", "连衣裙", "半身裙", "套装"]).nullable(),
    mainColor: z.string().trim().max(180),
    usable: z.boolean(),
    buttonCountFullyVisible: z.boolean(),
  }).optional(),
  protectedDetails: z
    .array(
      z
        .string()
        .min(1)
        .max(600)
        .transform((value) => value.trim().slice(0, 300)),
    )
    .max(30)
    .default([]),
  issues: z
    .array(
      z
        .string()
        .min(1)
        .max(600)
        .transform((value) => value.trim().slice(0, 300)),
    )
    .max(20)
    .default([]),
});

async function compact(url: string) {
  // 与生图使用同一份正式像素，避免识别时先把细车线、拉头和织纹压掉。
  const source = await prepareProviderInput(await localImage(url));
  return toDataUrl(source.buffer, source.mime);
}

export async function analyzeGarmentDesign(
  project: Project,
  primaryImage: string,
  freshPhoto = false,
): Promise<GarmentDetailLock> {
  const confirmedCount = assertConfirmedButtonCount(project.profile);
  const sourceSignature = garmentDetailSourceSignature(project, primaryImage);
  if (
    project.garmentDetailLock?.version === "garment-detail-lock-v2" &&
    project.garmentDetailLock.sourceSignature === sourceSignature
  )
    return applyConfirmedButtonCount(project.garmentDetailLock, project.profile);
  const manual = buildManualGarmentDetailLock(project, primaryImage);
  let runtime;
  try {
    runtime = await resolveProductAnalysisModel();
  } catch (error) {
    if (manual) return applyConfirmedButtonCount(manual, project.profile);
    throw new Error(
      `无法建立服装细节锁：${error instanceof Error ? error.message : "商品视觉识别模型未配置"}`,
    );
  }
  const detailReferences = collectGarmentDetailReferences(
    project,
    primaryImage,
  ).map((reference) => confirmedCount !== undefined && reference.note
    ? { ...reference, note: stripButtonCountText(reference.note) || undefined } : reference);
  const inputs = [
    primaryImage,
    ...detailReferences.map((reference) => reference.image),
  ];
  const roleLines = [
    "第1张=服装产品主依据",
    ...detailReferences.map(
      (reference, index) =>
        `第${index + 2}张=${reference.label}（role=${reference.role}）`,
    ),
  ].join("；");
  const fieldLines = GARMENT_DETAIL_FIELD_KEYS.map(
    (key) => `${key}=${GARMENT_DETAIL_FIELD_LABELS[key]}`,
  ).join("、");
  const noteEvidence = garmentReferenceNoteEvidence(detailReferences);
  const countAuthority = confirmedCount === undefined ? "" : confirmedButtonCountPrompt(confirmedCount);
  const prompt = `${roleLines}。\n请逐项提取并锁定核心服装，不要把图片中的模特、非目标商品的搭配服装、饰品、衣架或背景当成商品结构。若主图明确展示本次选定的上下装套装，必须分别记录上衣和裤子的可见结构，不得默认忽略下装，也不得把上下装重叠误认为连体剪裁。字段：${fieldLines}。\n多件/多色隔离规则：如果主图同时出现多件服装或同款多个颜色，只能选定一件完整、清晰、与项目商品类型相符的服装；主图若已是用户框选裁图，就只认框内这一件。全部字段必须来自同一件、同一颜色款，严禁把不同颜色款的颜色、扣子、口袋、条纹、包边、面料或结构拼在一起。补充特写只有在确定属于该选定款式时才可使用；用户框选的细节特写可以是其他颜色款，颜色不同不算冲突，只读取其中的结构与设计细节，颜色字段一律以第1张主图选定的那一件为准；款式、结构或细节本身有冲突时写入 issues，不得自行融合。\n规则：1）产品主图中选定的单件服装决定整体版型和结构；对应特写对该局部拥有更高精度，冲突时以属于同一件服装的清晰特写为准。2）商品类别、商品子类、版型、廓形、长度必须分开记录。3）扣子必须分别写数量、相对位置、形状；口袋必须分别写数量、位置、形状。口袋形状必须写清：有没有袋盖/翻盖、袋盖是否从腰头折下或压在腰头上、袋口方向、袋身是否有竖向压线或分格、口袋相对腰头的上下位置（例如“袋盖从腰头上沿折下，袋身压住腰头下缘”）；不能只写“矩形贴袋”。腰头在背面同样可见，背面图里也必须记录腰头宽度、形状和拼接。4）条纹必须分别写数量和位置；包边、车线、印花、刺绣、拼接必须写数量、方向、相对位置和布局。5）面料必须分别写纹理/织法/厚薄、光泽与垂感，裤装还要写裤型。面料带金属感涂层、烫金/烫银箔、珠光、闪粉、亮片、漆皮或 PU 涂层时，fabricGloss 必须写成“表面工艺：<涂层类型>；底布：<底布颜色>；涂层：<涂层颜色>；覆盖方式：<斑驳做旧/均匀/局部>”，fabricTexture 写底布织法，并在 protectedDetails 里写一条“保留<涂层类型>的颜色、覆盖位置和反光，不得画成普通纯色面料”；不得把这类涂层写成“轻微光泽”“微光泽”或水洗效果。产品图是带光影拍的：窗格投下的斜条明暗、衣褶阴影、局部高光、暗角和整图偏色都是拍摄环境，不是服装本身，不得把它们记成条纹、拼接、色块、印花、水洗做旧或面料纹理，颜色按去掉阴影和高光后的固有色记录。6）看不到就 visibility=not_visible、value=无法从图片确认，严禁猜测；明确没有则 visibility=not_applicable、value=无。7）sourceRoles 默认不要输出（视为产品主图）；只有该项主要依据补充特写时才填写，且只能填写上述图片 role。8）primaryView 写产品主图（第一张）展示的是服装哪一面：front/back/side/unknown。9）fields 必须包含全部 ${GARMENT_DETAIL_FIELD_KEYS.length} 个英文键。10）输出长度有硬性上限，必须精简：每个 value 不超过 36 个字（金属涂层的 fabricGloss 除外），只写数量、位置、形状、颜色等关键事实，不写解释、形容词堆叠或推理过程；看不到固定写“无法从图片确认”，不存在固定写“无”；protectedDetails 最多 8 条、每条不超过 30 字，只写最关键的结构约束，不重复 fields 已有内容；issues 最多 5 条、每条不超过 30 字；输出压缩为单行 JSON，不加缩进和换行。只返回 JSON：{"primaryView":"front|back|side|unknown","fields":{"category":{"value":"...","confidence":0到1,"visibility":"visible|not_visible|not_applicable"}},"protectedDetails":["..."],"issues":["..."]}`;
  const freshRules = freshPhoto ? "按当前图片判断，忽略此前商品类型。第1张决定服装颜色和整体款式，其他图片仅用于核对同款服装的对应部位。没有实测数据时不估算具体尺寸，不凭外观猜测纤维成分。补充输出 hasMultipleGarments（布尔值）：同套上衣加裤子计为一套；不同款或不同色、无法唯一选定时为 true；同款同色正背图不算不同套。另输出 freshProduct 对象：productType 为上衣/裤装/连衣裙/半身裙/套装之一，看不清填 null；mainColor 写所选服装布料固有色，忽略纽扣、背景、阴影，无法确认填空字符串；usable 仅当图上能看清整个目标款的轮廓且能确认类别和颜色才为 true；buttonCountFullyVisible 仅当所有纽扣区域完整清晰才为 true，此时 buttonCount.value 只写阿拉伯数字，确认整件无纽扣时写0。局部数不得当作总数。领下开口、首扣位置及门襟衔接可见就分字段记录，不清楚不要补写。" : "";
  const dataUrls = await Promise.all(inputs.map(compact));
  const raw = await runTryOnVisionAnalysis(() =>
    dataUrls.length > 1
      ? requestMultiVisionJson(
          runtime,
          dataUrls,
          "你是严格的电商服装制版与质检专家。只记录图片真实可见事实，不得补全、设计或猜测。",
          `${prompt}\n${DESIGN_EVIDENCE_RULES}\n${GARMENT_VISUAL_EVIDENCE_RULE}\n已保存的对应部位说明（先核对对应图片，不将局部数量当总数）：\n${noteEvidence || "无"}\n${countAuthority}\n${freshRules}`,
        )
      : requestVisionJson(
          runtime,
          dataUrls[0],
          "你是严格的电商服装制版与质检专家。只记录图片真实可见事实，不得补全、设计或猜测。",
          `${prompt}\n${DESIGN_EVIDENCE_RULES}\n${GARMENT_VISUAL_EVIDENCE_RULE}\n已保存的对应部位说明（先核对对应图片，不将局部数量当总数）：\n${noteEvidence || "无"}\n${countAuthority}\n${freshRules}`,
        ),
  );
  const parsed = responseSchema.parse(raw);
  const allowedRoles = new Set([
    "garment_primary",
    ...detailReferences.map((reference) => reference.role),
  ]);
  const extractedFields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => {
      const value = parsed.fields[key] || {
        value: "无法从图片确认",
        confidence: 0,
        visibility: "not_visible" as const,
        sourceRoles: [],
      };
      const sourceRoles = value.sourceRoles.filter((role) =>
        allowedRoles.has(role),
      );
      return [
        key,
        {
          ...value,
          sourceRoles: sourceRoles.length ? sourceRoles : ["garment_primary"],
        },
      ];
    }),
  ) as GarmentDetailLock["fields"];
  const pocketCheck = reconcileUnsupportedPocketClaims({
    fields: extractedFields,
    protectedDetails: parsed.protectedDetails,
    detailReferences,
    profile: project.profile,
  });
  const countCheck = reconcilePartialGarmentCounts(pocketCheck);
  const fields = countCheck.fields;
  const lowConfidence = GARMENT_DETAIL_FIELD_KEYS.filter(
    (key) =>
      fields[key].visibility !== "not_visible" && fields[key].confidence < 0.7,
  );
  const notVisible = GARMENT_DETAIL_FIELD_KEYS.filter(
    (key) => fields[key].visibility === "not_visible",
  );
  const issues = [
    ...new Set([
      ...parsed.issues,
      ...pocketCheck.issues,
      ...countCheck.issues,
      ...lowConfidence.map(
        (key) => `${GARMENT_DETAIL_FIELD_LABELS[key]}置信度低，需要人工确认`,
      ),
      ...notVisible.map(
        (key) => `${GARMENT_DETAIL_FIELD_LABELS[key]}在产品证据中不可见，禁止猜测，需要补充图片或人工确认`,
      ),
    ]),
  ];
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: issues.length || lowConfidence.length ? "needs_review" : "locked",
    sourceImage: primaryImage,
    sourceSignature,
    productType: project.productType,
    fields,
    protectedDetails: countCheck.protectedDetails,
    primaryView: parsed.primaryView,
    hasMultipleGarments: parsed.hasMultipleGarments,
    ...(freshPhoto ? { freshProduct: parsed.freshProduct } : {}),
    detailReferences,
    issues,
    lockedAt: new Date().toISOString(),
    model: runtime.model,
  };
  // 提前构建一次可执行文本，确保异常数据不会进入生图阶段。
  const finalLock = applyConfirmedButtonCount(lock, project.profile);
  buildGarmentDetailProtectedDetails(finalLock);
  return finalLock;
}

/** 兼容现有 API 名称；新换装管线使用 analyzeGarmentDesign。 */
export const analyzeGarmentDetailLock = analyzeGarmentDesign;

const DESIGN_EVIDENCE_RULES = `
必须额外返回顶层布尔字段 hasMultipleGarments：第一张主图包含多件服装、多个颜色款或商品拼图时为 true，即使你已经在文字中选定其中一件也不能写 false。只含单件目标服装时为 false；模特搭配的非销售下装不计为第二件目标服装。同一套搭配、一起销售的上衣加下装（如马甲加阔腿裤套装）是同一商品，不算多件，hasMultipleGarments 写 false；只有出现不同款式的多个商品或同款多个颜色时才为 true。
除通用名称外，记录最能区分相似款的可见构造（仍须遵守 value 字数上限，只写最关键的区分点）：
- neckline：领座/翻领高度、领尖形状、翻折宽度、领口开口终点相对胸线的位置，不得只写“翻领”。
- placket：拉链或扣门襟的可见起止点、拉头数量/形状/材质、链带宽度、开合状态和前中位置；不要把内搭领口算成商品门襟。
- paneling/stitching：每条可见结构线从哪个部位到哪个部位、有几条、弯曲方向、交会关系，以及明线与裁片缝的区别；没有可靠证据的装饰线不得补造。
- sleeve/hem：袖口是否有拇指孔或开口、收口宽度，衣摆直线/弧线/尖角、前后长差和相对腰线位置；只记录画面能看到的事实。
- fit/silhouette：松紧只按服装自身的剪裁判断，看衣身与身体之间的空隙、侧缝是否直落、下摆是否外扩、肩线和袖窿位置；模特身材偏瘦或衣服穿在身上显得合身，不能据此写“修身/贴身”。主图只有穿着照、无法区分松紧时，confidence 不得高于0.6，并在 issues 写明“松紧需人工确认”。
- buttonColor：扣子和五金（拉链头、扣环、铆钉）的颜色与材质必须单独写，例如“金色金属圆扣”“黑色树脂扣”“同色包布扣”，不能混在形状里，更不能默认写“与面料同色”。先看扣子本身的实际颜色：和衣身颜色明显不同（金色、银色、黑色、白色等）就写出它自己的颜色和是否有金属光泽；只有确认扣子是用衣身面料包出来的、整体颜色完全一致时才写“同色包布扣”。有扣子特写时以特写为准。看不清扣子颜色就写 visibility=not_visible，不要猜。
- buttonCount/placket：扣子数量必须逐颗数，不能凭“双排扣”“西装款”估算。先在主图里从上到下、左右分别数每一颗可见的扣子，有扣子特写时再对照特写核对；总数须从完整门襟/完整衣身的主图或正面图确认，扣子局部特写默认只证明框内可见数量，不能覆盖整件总数；主图和完整视图确有冲突时在 issues 写明“主图与特写扣子数量不一致”并注明完整/局部范围，不能凭局部裁图自行选择一个数字。双排扣只有一侧是功能扣、另一侧是装饰扣时，写清各是几颗。数不清就写 visibility=not_visible，不要猜数字。
- length/hem/trouserShape：衣长和裤长必须用身体部位说明位置，不能只写“短款”“长款”。写清下摆落在腰/髋/大腿哪一处，裤脚落在脚踝上方多少、盖住鞋面哪里或拖地，裤腿是直筒/阔腿/锥形及脚口宽度。主图是套装（上衣加下装）时，上衣和下装的长度都要写，不能只写被框选的那一件；某一件在图里被遮挡或没拍到，就写 not_visible，不要猜。
- edgeDetail：必须放大逐条检查每一条条纹、饰带、包边、拼接缝和下摆的边缘轮廓，判断它是笔直光滑的实线，还是带齿痕/锯齿/波浪/扇贝/花边/蕾丝/珠边/绳边等小细节。有的就写清：形状（小圆齿、尖锯齿、波浪、镂空花边）、齿的大小相对条带宽度的比例、排列疏密、条带本身宽度、颜色，以及它出现在哪几条上；例如“侧缝白色织带，宽约1cm，两侧带密排小圆齿花边，每侧一条”。不能因为远看像一条白线，就写成“白色直条”。边缘确实笔直光滑才写“边缘平直光滑”；分辨率不够、无法判断时写 visibility=not_visible，不得猜测，也不得省略。有齿痕花边时 protectedDetails 里必须单独写一条“保留<位置>条带的<齿痕形状>边缘，不得画成平滑直线条”。
- fabricTexture：记录真实可辨的纹理，不把平滑弹力布猜成罗纹、针织或斜纹。
明确确认不存在的结构写 visibility=not_applicable、value=无，并给出基于图片的置信度；看不清必须写 not_visible，绝不把“看不清”当作“没有”。protectedDetails 只放置信度至少0.7的可见事实或明确不存在的事实；低置信度推测放 issues，不得在 protectedDetails 重复并强化为硬要求。
同一件服装的清晰特写决定局部读取精度，主图决定整体款式、颜色款和结构布局。细节特写的颜色可以与主图不同，只读取结构，颜色以主图为准；款式或结构的真实冲突写入 issues，不融合不同款。`;
