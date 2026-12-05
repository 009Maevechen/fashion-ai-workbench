import type { ProductDetailAssetKey } from "@/lib/db";

/** 与框选面板里的部位名称一致，供提示词说明“这一块是什么部位”。 */
export const DETAIL_NOTE_PART_LABELS: Partial<Record<ProductDetailAssetKey, string>> = {
  productFrontImage: "正面",
  productBackImage: "背面",
  productSideImage: "侧面",
  productDetailImage: "综合结构细节",
  printCloseupImage: "印花/刺绣",
  buttonCloseupImage: "纽扣",
  pocketCloseupImage: "口袋",
  necklineCloseupImage: "领口",
  sleeveCloseupImage: "袖口",
  hemCloseupImage: "下摆/裤脚",
  stitchingCloseupImage: "车线/拼接",
  fabricTextureImage: "面料纹理",
};

export const DETAIL_NOTE_SYSTEM =
  "你是严格的服装制版与电商质检专家。只描述图片里真实可见的事实，看不清就不写，绝不猜测、补全或设计。";

const PART_FOCUS: Partial<Record<ProductDetailAssetKey, string>> = {
  buttonCloseupImage: "扣子的数量、排列位置与间距、直径相对衣身的大小、形状（圆/方/异形）、表面工艺（光面/凹凸/刻纹/镶嵌）、材质质感、门襟搭向与滚边",
  pocketCloseupImage: "口袋数量、位置、形状、有无袋盖、袋口方向、有无压线或分格、与腰头或侧缝的相对位置",
  necklineCloseupImage: "领型、领口深浅与宽窄、领边有无包边或罗纹及其宽度、有无领片或翻折",
  sleeveCloseupImage: "袖口收口方式、宽度、有无罗纹/开衩/扣子/卷边",
  hemCloseupImage: "下摆或裤脚的形状（直/弧/尖角/开衩）、收口方式、有无卷边或包边",
  stitchingCloseupImage: "车线或拼接的位置、走向、数量、明线还是暗线、线迹粗细，以及有无分割线或省道",
  fabricTextureImage: "织法或纹理的走向与密度（如横向罗纹、斜纹、平纹）、厚薄、挺括或垂坠、表面是哑光还是有光泽、有无起毛",
  printCloseupImage: "图案元素的形状、大小、间距、排列方式与覆盖范围，工艺是印花、绣花还是烫钻",
  productFrontImage: "门襟、领口、前片分割线、口袋、下摆形状等正面可见结构，以及有哪些结构明确没有",
  productBackImage: "后片分割线、后腰、后口袋、开衩等背面可见结构，以及有哪些结构明确没有",
  productSideImage: "侧缝、侧开衩、袖窿形状等侧面可见结构",
  productDetailImage: "这一块里最特别的结构或工艺细节",
};

export function detailNotePrompt(assetKey: ProductDetailAssetKey) {
  const part = DETAIL_NOTE_PART_LABELS[assetKey] || "细节";
  const focus = PART_FOCUS[assetKey] || "这一处可见的结构与工艺";
  return `第1张是用户从产品图里框出的“${part}”局部特写，第2张是完整产品图，仅用来判断这一处在衣服上的位置。
请为第1张写一条给生图模型看的“细节要求”，让模型能把这一处一比一画对。
重点写：${focus}。
规则：
1）只写第1张里真实看得清的形状、数量、位置、大小比例、材质与工艺；位置可参考第2张（如“门襟上”“腰侧”）。
2）严禁写颜色、色调、明暗和光影，颜色由产品主图决定。
3）看不清的不写，不猜；只有在这一处里能明确看出“没有”某个结构时，才可以写“没有××”，用来防止模型多画。
4）不写“精致”“高级”“时尚”这类没有信息量的形容词，不写解释和推理。
5）用中文，一行，几个短句用“；”隔开，总长不超过100个字。
6）局部框选里数到的扣子、口袋或条纹，须写成“框内可见×个/颗/条”，不能写成整件总数；完整门襟或完整衣身不在框内时，严禁据局部推断整件数量。只描述可见形状与表面，不因反光就猜成金属件，也不把无袖推断成露背或把上下装重叠推断成连体。
只输出这一条要求本身，不加引号、标题、编号或 Markdown。`;
}

/** 模型偶尔会加引号、前缀或换行；这里只做格式清理，不改动内容。 */
export function cleanDetailNoteDraft(raw: string) {
  return raw
    .trim()
    .replace(/^```[a-z]*\s*|\s*```$/gi, "")
    .replace(/^\s*(?:细节要求|要求|输出)\s*[:：]\s*/u, "")
    .replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, "")
    .trim()
    .replace(/\s*\n+\s*/g, "；")
    .replace(/^[；;\s]+|[；;\s]+$/g, "");
}
