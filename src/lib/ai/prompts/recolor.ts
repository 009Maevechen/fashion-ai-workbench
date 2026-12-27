import {
  PHOTOREAL_QUALITY_PROMPT,
  QUALITY_SELF_CHECK_PROMPT,
} from "./image-quality";
import {
  protectedClothingForArea,
  type RecolorGarmentArea,
} from "../../recolor-scope";
import type { RecolorStructureMode } from "../../recolor-structure";
import type { ProductType } from "../../db";
import { COMMERCIAL_FASHION_CONTEXT_PROMPT } from "./commercial-fashion";
import { hasSpecialSurfaceFinish } from "../../surface-finish";
import { CANVAS_EXTEND_NOT_STRETCH_RULE, GARMENT_NO_PHOTO_LIGHTING_RULE, GARMENT_ONE_TO_ONE_RULE, GARMENT_PLACEMENT_ANCHOR_RULE, GARMENT_SCALE_CONSISTENCY_RULE, RECOLOR_COLOR_UNIFORMITY_RULE } from "./garment-one-to-one";
import { recolorPartPrompt } from "./recolor-part";
import type { PartColorOverride } from "../../db";

export const RECOLOR_PROMPT_VERSION = "recolor-v28-part-recolor";
export const RECOLOR_SAME_STYLE_RULE =
  "同款不同色默认规则：第一张图片中的服装是款式、版型、结构、裁片、比例、面料、纹理、垂感和全部设计布局的唯一基准。默认只允许改变对应服装区域的颜色，口袋、条纹、拼接、扣子、印花、包边、车线、下摆、袖口、门襟、领口的数量、形状、尺寸、位置和边界必须与第一张图逐像素语义对齐。第二张颜色参考图不得替换或重做第一张图的款式，颜色不同绝不等于设计不同。";
export const RECOLOR_EXPLICIT_VARIANT_RULE =
  "明确颜色款差异规则：视觉分析与人工确认已证明当前颜色款存在真实结构差异；只允许把已列明的差异映射到第一张图的对应服装部位。未列明的版型、结构、口袋、条纹、拼接、包边、扣子、印花、车线、面料、下摆、袖口、门襟和领口仍必须保持第一张图不变。不得把折叠、遮挡、拍摄角度、穿着褶皱或颜色差异误当成款式差异。";
export const RECOLOR_CONSISTENCY_RULE =
  "同款颜色设计一致性 · 最高规则：同一颜色款的多张输出图必须使用完全相同的款式与颜色分区；扣子数量与位置、口袋、条纹、拼接、包边、印花、车线、面料分区必须逐张一致，绝对不允许多一块少一块，不允许任何一张出现局部错位。";

export const RECOLOR_MICRO_DETAIL_LOCK =
  "【微细节与五金锁定】拉链类型、齿链、拉头形状与位置；扣子/按扣的数量、大小、材质、间距与位置；金属件的金色/银色/枪色表面；品牌标、洗标、刺绣、印字的内容、尺寸与位置；铆钉、搭扣、钩扣、腰袢、抽绳、绳头、褶裥、抽褶、贴布、门襟、明线和装饰车线都必须直接继承第1张底图。除当前颜色参考明确授权的原有布料色区外，这些细节一律不得改色、简化、增删、移动或重画。";

function garmentTypeDetailLock(productType?: ProductType) {
  switch (productType) {
    case "裤装":
      return "【裤装结构锁】必须保持两条独立裤腿、裆缝、内外侧缝、腰头、门襟、腰袢、褶线、口袋、裤脚和原裤长；阔腿/直筒/紧身/喇叭廓形及松量完全不变，绝不能变成裙装。";
    case "半身裙":
      return "【半身裙结构锁】必须保持无裤腿分离的原裙片结构、腰头、褶裥、开衩、层次、荷叶边、口袋、闭合方式、裙摆形状和原裙长；A字/铅笔/百褶/裹身等廓形完全不变，绝不能变成裤装。";
    case "连衣裙":
      return "【连衣裙结构锁】必须保持上下身一体关系、腰线、领口、袖型、门襟、胸省/腰省、裙摆、开衩、长度和原有松量；不得拆成上衣与半身裙，也不得改变覆盖范围。";
    case "套装":
      return "【套装结构锁】必须保持每一件单品的类别、层叠顺序、遮挡关系、边界、长度与相对比例；只给指定服装和指定色区复色，绝不能把上下装合并、互换颜色或污染未指定单品。";
    case "上衣":
      return "【上衣结构锁】必须保持肩线、领口、领座/翻领、袖窿、袖型、袖长、袖口、门襟、胸省、下摆、衣长和原有松量；领型的高度、宽度、翻折、硬挺度、领尖、驳头宽度与缺口位置不得有任何变化。";
    default:
      return "【品类结构锁】服装类别、覆盖范围、开合方式和全部裁片关系必须与第1张底图一致，不得跨品类重做。";
  }
}

/**
 * 用户已确认某一姿势的复色结果准确时，把它作为最后一张参考图交给其余姿势。
 * 它只提供服装的颜色、条纹/拼接配色和设计细节，不提供人物、姿势、背景。
 */
export function recolorApprovedResultRule(imageCount: number) {
  return `【已确认准确的复色结果 · 第${imageCount}张】第${imageCount}张是同一款服装、同一颜色款的另一个姿势的复色结果，已由用户人工确认颜色和设计准确。本次要让第1张底图的服装与它一致：主体色、领口/袖口/下摆/条纹/拼接/包边的每一处配色、条纹的黑白或各色顺序、面料纹理和色调，都以它为准，不得再自行换成别的配色。第${imageCount}张里的人物、脸、姿势、动作、构图、背景、光线和道具一律不得使用；人物、姿势、背景、画布比例和服装结构仍只服从第1张底图。若它与第1张底图的服装结构不同（例如条纹道数、领型），结构以第1张为准，只借用颜色。`;
}

export function recolorPrompt(
  area: string,
  color: string,
  hex: string,
  protectedAreas: string[],
  extra: string,
  _showFace?: boolean,
  trimColorName = "",
  trimHex = "",
  variantDesignDetails: string[] = [],
  variantMaterialFeatures = "",
  colorNameRule = "",
  _recolorMode: "uniform" | "perVariant" = "perVariant",
  variantColorRegions: Array<{
    part: string;
    colorName: string;
    hex?: string;
    confidence: number;
  }> = [],
  isUniformColor = false,
  uniformColorConfidence = 0,
  occlusion: "none" | "partial" | "heavy" = "none",
  occlusionPolicy: "visible_only" | "extend_uniform" = "visible_only",
  occlusionReason = "",
  _structureMode: RecolorStructureMode = "same_style",
  structureDifferences: string[] = [],
  structureDifferenceConfidence = 0,
  colorMap: Record<string, string> = {},
  referenceMode: "independent" | "shared" | "selected" = "shared",
  mainColorAuthority: "selected" | "reference" = "reference",
  productType?: ProductType,
  partOverrides: PartColorOverride[] = [],
) {
  // 只有“主体未在清单中改色”的纯局部换色才走 recolorPartPrompt；若主体与局部同时改色，走分区整件复色规则。
  const hasBodyInOverrides = partOverrides.some((item) => item.part === "body");
  if (partOverrides.length && !hasBodyInOverrides)
    return recolorPartPrompt({
      area,
      parts: partOverrides,
      hasReferenceImage: referenceMode !== "selected",
      extra,
    });
  // 保留参数兼容现有调用，但所有结构变更请求都被当前复色规则强制拒绝。
  void _structureMode;
  const lockedArea = area as RecolorGarmentArea;
  const inputModeLabel =
    _recolorMode === "uniform" ? "统一颜色输入" : "逐款颜色参考输入";
  // 当前复色路径强制只改颜色。任何参考图都不得获得改款权限。
  const explicitVariant = false;
  const structureRule = RECOLOR_SAME_STYLE_RULE;
  const usableRegions = variantColorRegions;
  const complexColorway =
    explicitVariant ||
    usableRegions.length > 0 ||
    Object.keys(colorMap).some(
      (part) => part !== "mainBody" && part !== "buttons",
    );
  const mapping =
    complexColorway && usableRegions.length
      ? usableRegions
          .map(
            (region) =>
              `${region.part}=${region.colorName}${region.hex ? `(${region.hex})` : ""}，置信度${Math.round(region.confidence * 100)}%`,
          )
          .join("；")
      : `统一单色=${color}${hex ? `(${hex})` : ""}；衣身、领口、袖口、下摆、门襟、布质口袋及口袋盖、布质包边和装饰车线等全部可染色面料区域必须使用同一主体色`;
  const microDetailRule = complexColorway
    ? RECOLOR_MICRO_DETAIL_LOCK
    : "【统一单色微细节与五金锁定】拉链类型、齿链、拉头形状与位置，扣子/按扣的数量、大小、材质、间距与位置，铆钉、搭扣、钩扣、腰袢、抽绳、品牌标、洗标、刺绣、印字和其他金属件的结构直接继承第1张底图，并保留其非布料材质色。布质口袋及口袋盖、布质包边、滚边、门襟布片、明线和装饰车线只锁定形状、尺寸、位置与纹理，其颜色必须统一为当前主体色，不得继承底图异色。";
  const colorMapText = Object.keys(colorMap).length
    ? `已识别部位颜色映射（逐项执行，不得越界）：${Object.entries(colorMap)
        .map(([part, value]) => `${part}=${value}`)
        .join("；")}。`
    : "";
  const occlusionRule =
    occlusionPolicy === "extend_uniform" &&
    isUniformColor &&
    uniformColorConfidence >= 0.75
      ? `参考图可见证据以${Math.round(uniformColorConfidence * 100)}%置信度确认该颜色款是统一单色。遮挡部分继续使用第一张图的原款布局，并只把可见主体色延展到同一个服装主体区域；不得改变任何结构或虚构异色细节。`
      : occlusion === "none"
        ? "参考图未发现影响配色判断的明显遮挡；仍须按第一张图的原款布局进行颜色映射。"
        : `参考图存在${occlusion === "heavy" ? "明显" : "部分"}遮挡：${occlusionReason || "部分颜色或结构不可见"}。看不见的结构必须沿用第一张图；只允许映射真实可见且能对应到原款相同部位的颜色。无法确认的颜色必须标记人工审核，禁止猜色、乱分区或把整个区域粗暴改成同色。`;
  const selectedMainColor = mainColorAuthority === "selected";
  const referenceAuthority =
    referenceMode === "independent"
      ? selectedMainColor
        ? "【人工主体色 + 当前颜色款独立档案】用户人工取色/改色是主体色唯一标准；第2张当前色款独立参考图只负责刺绣、包边、条纹、拼接、口袋、波点/印花、Logo、车线、扣子与五金等已确认局部配色及位置。参考图旧主体色、旧标题、历史色卡和旧结果全部失效，不得把主体改回修改前的颜色。该档案只允许控制对应局部颜色与有证据的表面表现，绝无权限改变原款版型、裁片或结构边界。"
        : "【当前颜色款独立档案 = 唯一颜色标准】当前只传入这一颜色款的一张生效参考图（第2张）。它独立决定本次主体、领口、袖口、下摆、门襟、包边、条纹、拼接、口袋、波点/印花、刺绣、Logo、车线、扣子与五金等全部真实可见部位颜色，同时提供这一颜色款的材质表面观察和设计关系。历史独立图、旧共享图、其他颜色款、产品页多色拼图、旧结果、颜色标题和旧色卡逻辑必须全部忽略，不得借用、平均、融合或回退。该档案只允许控制对应部位颜色与有证据的表面表现，绝无权限改变原款版型、裁片或结构边界。"
      : referenceMode === "selected"
        ? "【简单款统一单色复色】当前没有独立颜色参考图，也没有共享裁图；按用户选定基本色统一覆盖全部可染色服装面料区域，包括衣身、领口、袖口、下摆、门襟、布质口袋及口袋盖、布质包边和装饰车线。只保留纽扣、拉链、金属件等非布料材质色；不得保留底图中的异色布料色块。"
        : "【未上传独立参考图 · 使用共享参考】继续以第1张已确认底图锁定同一个设计款式；第2张是从共享颜色参考图中取得的当前色款依据。普通款读取主体色，复杂款可读取其真实可见的条纹、包边、拼接、印花等局部配色并映射到第1张的对应区域，但不得改变服装结构、面料、纹理或设计细节。";
  const mainColorRule = selectedMainColor
    ? `【人工基本色锁定 · 主体色最高优先】用户已经在色卡中选定基本色“${color}”${hex ? `（${hex}）` : ""}。${complexColorway ? "它是衣身主体区域的唯一生成目标；已明确登记的复杂局部色区继续按映射执行。" : "当前没有启用复杂局部配色，因此它是全部可染色服装面料区域的唯一生成目标；衣身、领口、袖口、下摆、门襟、布质口袋及口袋盖、布质包边和装饰车线必须统一为该颜色。"}优先级高于参考照片的像素取色、曝光、白平衡、阴影、高光和相机色差。生成时保留自然明暗、针织纹理和真实光照，不能把阴影当成另一种颜色。`
    : referenceMode === "selected"
      ? `【简单款基本色依据】主体色只按用户选定的“${color}”${hex ? `（${hex}）` : ""}执行，不得猜测额外局部色。`
      : hex
        ? `【校准主体色锁定】当前唯一参考图已经完成逐色款像素校准，主体固有色目标为“${color}”（${hex}）。生成后的自然高光与阴影可以随第1张底图光照变化，但中间调主体色必须稳定对准 ${hex}；不得改成名称相近但色相、明度或饱和度不同的颜色，也不得参考任何历史色款。`
        : "【照片主体色依据】主体色必须根据当前唯一生效参考图在校正白平衡、曝光、阴影和高光后判断；未取得可靠主体色值时不得猜色。";
  const perspectiveRule =
    "【参考图姿态归一】颜色参考图即使斜拍、悬挂、折叠、局部遮挡或透视变形，也只用于提取可见的颜色关系。必须在理解上将其对齐到第1张原款的正向服装布局：主体、领口、袖口、下摆、条纹和拼接分别映射到第1张已有的同名区域；禁止复制参考图的角度、褶皱、裁切、轮廓或摆放方式，禁止把斜拍造成的位置偏移当成新设计。";

  return `任务：电商服装“同款不同色”精准复色。
${COMMERCIAL_FASHION_CONTEXT_PROMPT}
【只允许局部改颜色 · 最高规则】这是基于第1张确认底图的颜色编辑，不是重新设计、重新换装或整图重绘。只修改当前服装对应色区的色相与必要明暗，所有色区边界、款式结构、针织纹理、线迹、褶皱、人物像素和背景像素必须保留。单独上传的当前色款图片拥有局部颜色证据最高优先级，但绝无权限改变服装设计。若无法在不改设计、不降清晰度的前提下完成，必须判定失败，不能输出模糊近似图。
【图片职责不可互换】
第1张图片：上一流程已经确认的姿势/换装结果（三姿势已确认图），是人物、露脸状态、姿势、动作、身体比例、景别、构图、背景、光影、服装款式、版型、结构、面料纹理、垂感以及颜色区域布局的唯一基础底图。
${referenceMode === "selected" ? "当前没有第2张颜色参考图：只允许按用户基本色处理简单单色款。" : "第2张图片：当前唯一生效的颜色参考图，提供主体、领口、袖口、下摆、门襟、包边、条纹、拼接、撞色、印花、刺绣、Logo、车线、扣子与五金等真实可见的逐部位配色关系。没有第3张补充图，任何历史图都不参与。"}扣子、纽扣和五金只有在参考图明确显示与主体不同且已进入部位颜色映射时才按对应颜色修改；否则继承第1张图。参考图不得重做、替换或改变第1张图的任何服装设计。
${referenceAuthority}
${mainColorRule}
${perspectiveRule}

【先锁布局，再映射颜色】
先在第1张图锁定目标服装和非服装边界。${complexColorway ? "当前属于复杂颜色款：继续锁定主体、包边、条纹、拼接、印花等原始区域，再把当前唯一新参考图可见颜色映射回相同位置；只改颜色，不改这些区域的形状、数量或位置。" : "当前未启用任何复杂局部配色：把目标主体色统一映射到第1张图全部可染色服装面料区域，消除原图异色口袋盖、异色布质包边和异色装饰布片；结构、边界、纹理、自然光影不变，纽扣、拉链和金属件材质色不变。"}禁止颜色越界，禁止污染人物、背景或其他服饰。

【每个颜色款都是独立配色方案 · 最高规则】${complexColorway ? "当前款已启用复杂局部配色，必须逐项执行档案中的主体与局部颜色映射；没有出现在当前款档案中的其他颜色款配色一律无效。当前款已经明确的局部颜色不得沿用上一款、默认款或第1张底图旧色。" : "当前款未启用复杂局部配色，必须把全部可染色服装面料统一为主体色；禁止从上一款、默认款、第1张底图或其他颜色款继承任何异色布料配色。"}

【结构锁定 vs 颜色映射 · 严格拆分，绝不串用】
结构（只能来自第1张三姿势底图，逐像素锁定，绝不被参考图改变）：条纹的道数、位置、宽度、间距、顺序；领口/袖口/下摆罗纹的位置、宽度、圈数；版型、裁片、比例、面料纹理与垂感。
颜色（主体与局部分权）：${complexColorway ? `${selectedMainColor ? `主体身片只能使用人工选定的“${color}”${hex ? `（${hex}）` : ""}；` : "主体身片颜色来自参考图校色后的固有色；"}领口罗纹、袖口罗纹、下摆罗纹、每一道条纹、拼接区和印花等局部区域按已确认映射执行。` : `当前没有局部分权；全部可染色服装面料区域统一使用“${color}”${hex ? `（${hex}）` : ""}，底图中的异色布料不得保留。`}
严禁：沿用三姿势底图的原主体颜色；${selectedMainColor ? "用参考照片的色差或采样 HEX 覆盖人工基本色；" : referenceMode === "selected" ? "在没有图片依据时猜测复杂局部配色；" : "用标题、文件名、历史参考图或历史结果代替当前唯一新参考图；"}用 SKU 级多色图或其他颜色款的图覆盖当前色款。条纹的结构锁死、颜色按当前款映射，二者不能混为一谈。

【每张图职责 · 权威分级，越权即失败】
- 模特底图只负责：人物身份、脸、姿势、身体、场景、背景、镜头、构图和整体画幅；不负责任何服装细节。
- 原始正面商品图只负责：正面版型、领口、袖子、肩宽、腰线、下摆、口袋、缝线、五金、图案、Logo、文字和材质。
- 原始背面商品图只负责：后片结构、后背图案、Logo、后袋、后缝、开合和后摆。
- 纯色卡只负责底色，不负责服装形状、材质或图案。
- 中间生成图（历史结果、上一轮输出）绝不能成为任何服装细节的权威来源，只作参考、不作依据。
任何一张图越权决定不属于它的内容都判失败。

【图案拆分控制 · 绝对规则】
- 图案的布局、位置、数量、密度、大小、方向、间距、边缘和所在衣片，一律以原始商品图为准。
- 图案的颜色，一律以当前目标色号为准，按当前颜色款参考图重新映射。
- 禁止把原图图案像素直接贴回，否则旧图案颜色会被锁死；图案材质（刺绣 / 亮片 / 印刷 / 针织 / 织物纹理）不得改变。

【画布比例锁定】输出必须保持与第1张底图相同的画布方向、宽高比、裁切范围、相机距离、镜头和透视；人物头部、肩部、髋部和脚部保持在同一位置；不旋转、不重新构图，人物身体比例不得拉长、压扁或改变头身比。
${CANVAS_EXTEND_NOT_STRETCH_RULE}

【文字与 Logo 锁定】商品上的文字、字母、Logo 的拼写、字形、线宽、位置、大小和方向必须与原始商品图完全一致，不得变形、缺字、糊掉或被重画。

目标服装区域：${area}
${area==="整套服装"?"【整套同时复色】本次要复色整套服装：上衣（含马甲、背心、外套）和下装（裤子、半裙）都必须改成当前颜色款的对应颜色，不得只改其中一件而让另一件保留原色；每一件都要按第2张参考图和部位颜色映射逐件核对，漏改任何一件都视为失败。":area==="下装"?"【只复色下半身】本次只改下装（裤子或半裙）；上衣、内搭、外套必须保持第1张图的原色原样，不得改色。":""}
输入组织模式：${inputModeLabel}；无论输入模式如何，都必须执行同款结构锁定和逐部位颜色映射。
${selectedMainColor ? "用户选定基本色" : "参考图辅助名称"}：${color}
${selectedMainColor ? "用户选定基本色 HEX" : "参考图辅助 HEX"}：${hex || "未指定"}
【颜色来源分权 · 最高优先】${selectedMainColor || referenceMode === "selected" ? "主体色只服从用户选定基本色。" : hex ? `主体色以当前唯一参考图完成校准后的 ${hex} 为固有色目标；参考图继续负责判断自然光影和局部配色，但不得把曝光、阴影或白平衡偏色重新覆盖该目标。` : "主体色根据当前唯一新参考图校正拍摄色差后判断；没有可靠色值时禁止猜测。"}${referenceMode === "selected" ? "没有独立参考图时禁止生成复杂辅色布局。" : "辅色、包边、条纹、拼接、印花等局部颜色只以当前唯一新参考图真实可见的颜色关系为准，并逐区域对齐到第1张原款布局。"}第1张图始终负责款式结构和区域布局，并锁定所有区域边界。
${colorNameRule ? `名称辅助解析（不得覆盖图片）：${colorNameRule}` : ""}
${structureRule}
${garmentTypeDetailLock(productType)}
${microDetailRule}
结构处理结论：${explicitVariant ? `允许的明确差异仅限：${structureDifferences.join("；")}；结构差异置信度 ${Math.round(structureDifferenceConfidence * 100)}%。` : "当前颜色款按同款不同色处理，所有结构与第一张图完全一致；没有达到明确证据门槛的疑似差异一律忽略。"}
当前颜色款独立设计档案（用于核对色区、图案、包边、拼接、车线等表面设计关系，不授权改变版型与结构边界）：${variantDesignDetails.length ? variantDesignDetails.join("；") : "未识别到额外表面设计说明，按当前部位颜色映射及原款布局执行"}。
当前颜色款独立材质档案：${variantMaterialFeatures || "未提供清晰的当前款材质观察，完整继承第1张原款材质"}。${hasSpecialSurfaceFinish(variantMaterialFeatures) ? `
【特殊表面工艺 · 必须一比一复刻】当前颜色款是带涂层/箔面/金属感等特殊表面工艺的面料，不是普通纯色布。成品必须同时呈现“底布颜色”和“表面涂层颜色与反光”，涂层的覆盖位置、斑驳做旧纹理、深浅分布、反光强弱必须照第2张参考图；禁止把它画成一块均匀纯色、禁止去掉涂层只留底布、禁止把涂层画成整块金属片。原款牛仔/布料的织纹、车线、口袋、五金仍按第1张保留。` : ""}面料类别、织法结构、纹理几何、厚薄与垂感以第1张原款为结构基准；当前参考图清晰可见的固有色下光泽、透明度、绒感和表面颜色响应用于校准这一颜色款。不得把拍摄曝光、白平衡、阴影、高光或压缩噪点当成材质差异，也不得把另一颜色款的材质观感套入当前款。
颜色处理模式：${complexColorway ? "复杂款逐部位映射" : "普通款主体色快速映射"}。
当前颜色映射：${mapping}。
${colorMapText}遮挡执行规则：${occlusionRule}
${RECOLOR_CONSISTENCY_RULE}

【绝对锁定】
只修改第1张图中“${area}”服装的对应颜色区域。背景、皮肤、头发、鞋子、道具以及脸、手脚、配饰、地面、阴影、高光和其他服饰全部禁止修改。绝对不得改色的其他服饰：${protectedClothingForArea(lockedArea)}。以下区域必须保持不变：${protectedAreas.join("、")}。
${complexColorway ? `多部位配色：${trimColorName || "按第2张参考图及部位颜色映射逐项处理"}${trimHex ? `（${trimHex}）` : ""}。每种颜色只允许进入原款已有的同名区域，不能扩散；扣子与五金仅在映射明确列出时改色。` : `【统一单色硬规则】全部可染色服装面料区域必须统一为 ${color}${hex ? `（${hex}）` : ""}：衣身、领口、袖口、下摆、门襟、布质口袋及口袋盖、布质包边和装饰车线不得保留任何对比色。只保留纽扣、拉链、金属件等非布料材质自身颜色。白色口袋盖、白边或其他底图异色布料仍然存在即为失败。`}
【人物与构图最高优先级】露脸与原图样式锁定：有脸就保留同一张脸、五官、发型和可见程度；没有脸就不得补画、生成或露出脸部。不得改变原图人物、姿势、景别、构图、背景或光影，不得改变动作或整体画面样式；禁止肤色偏差、皮肤污染或人物重绘。
面料与款式锁定：版型、裁片、长度、比例、口袋、条纹、拼接、包边、扣子、印花、车线、下摆、袖口、门襟、领口、面料纹理和垂感必须保持；${explicitVariant ? "只执行已列出的明确差异，其余全部锁定。" : "任何一项结构变化都属于失败。"}
${GARMENT_ONE_TO_ONE_RULE}
${GARMENT_NO_PHOTO_LIGHTING_RULE}
${RECOLOR_COLOR_UNIFORMITY_RULE}
${GARMENT_SCALE_CONSISTENCY_RULE}
${GARMENT_PLACEMENT_ANCHOR_RULE}
${extra}
补充要求不得削弱上述同款结构、颜色映射、人物与非服装区域锁定规则。

【画质不降级 · 最高优先】第1张已确认底图是永久画质基线。复色只改颜色，输出图片的分辨率、锐度、清晰度、噪点水平、真实皮肤毛孔与光泽、服装面料纹理与车线细节都不得低于第1张底图；禁止因改色造成模糊、低清、噪点、涂抹感、塑料感、发灰、发暗、褪色或细节丢失。若改色后画质比底图差，必须判定失败并重试，不得用低清结果冒充成功。

【画面洁净与色调锁定 · 复色硬规则】不得在服装或整张画面叠加灰雾、灰色薄膜、低对比滤镜、脏色、煤灰感、霉斑感、尘点、污渍、随机颗粒、斑驳噪声、脏旧做旧效果或不属于第1张底图的杂乱纹理。复色只能改变原有色区的固有色，不能借“面料质感”之名重新制造绒毛、麻点、黑灰杂点或不均匀脏斑；针织纹理、纱线走向和自然明暗必须直接继承第1张底图，并保持清楚、干净、连续。整张图的曝光、白平衡、对比度、黑位、肤色、背景明暗和光线方向必须与第1张一致，禁止全图调色、压暗、去饱和或蒙灰。即使目标色本身是灰色，也必须呈现干净、明确、有层次的目标灰色，不得出现灰雾、脏斑或材质糊化。任何灰雾污染、异常脏感、非原图斑驳、全局色调变化或材质重绘都属于失败，必须重试或进入人工审核。

【禁止裁剪服装 · 最高优先规则】原图中可见的全部服装范围必须完整保留，不得裁掉领口、肩部、袖口、腰头、口袋、下摆、裙摆、裤腿或裤脚。比例不一致时等比例缩放整张画面，只能扩展背景，绝对不能裁切人物或服装，也不能拉伸人物和服装。输出前确认服装所有可见边缘均未被新画面边界裁掉。
【生成前强制自检】1）仍是第1张图的同一款式；2）版型和结构未变；3）${referenceMode === "selected" ? "主体色匹配用户基本色且没有猜测局部色" : "主体及局部颜色逐项只匹配当前唯一新参考图"}；4）颜色没有错位或越界；5）遮挡部分沿用原款布局且没有猜色；6）面料纹理和垂感未变；7）背景、人物、皮肤和其他服饰未改；8）人物动作、景别和构图与第1张一致；9）服装和画面没有灰雾、脏斑、杂点、异常颗粒或材质糊化；10）曝光、白平衡、对比度和背景光影没有发生全局变化。任一项不满足必须判定失败，不得输出为合格结果。
禁止多宫格、文字和无关新增元素；不得直接返回未复色的原图。${PHOTOREAL_QUALITY_PROMPT}${QUALITY_SELF_CHECK_PROMPT}`;
}
