import type { ProductAttributes, ProductType } from "./db";
import type { GarmentProductionProfile } from "./sku-production";

type SearchInput = {
  productType: ProductType;
  garmentProfile?: GarmentProductionProfile;
  attributes?: ProductAttributes;
};

const categoryTerms: Record<string, string> = {
  上衣: "women top", 裤子: "women pants", 裤装: "women pants",
  裙子: "women skirt", 半身裙: "women skirt", 连衣裙: "women dress",
  外套: "women jacket", 套装: "women two piece set", 运动服: "women activewear",
  内搭: "women top", 泳装: "women swimwear", 礼服: "women formal dress",
};

const detailTerms: Array<[RegExp, string]> = [
  // Compound dress types must win before their shared top keywords (吊带/衬衫/针织).
  [/吊带裙|slip dress|cami(?:sole)? dress/i, "slip dress"],
  [/针织裙|knit(?:ted)? dress|sweater dress/i, "knit dress"],
  [/衬衫裙|shirt dress/i, "shirt dress"],
  [/裹身裙|wrap dress/i, "wrap dress"],
  [/A字连衣裙|a-line dress/i, "a line dress"],
  [/直筒连衣裙|shift dress/i, "shift dress"],
  [/牛仔.*(?:短裙|半身裙)|(?:短裙|半身裙).*牛仔|denim.*skirt/i, "denim skirt"],
  [/百褶裙|pleated skirt/i, "pleated skirt"],
  [/包臀裙|铅笔裙|bodycon skirt|pencil skirt/i, "bodycon skirt"],
  [/A字裙|a-line skirt/i, "a line skirt"],
  [/鱼尾裙|mermaid skirt/i, "mermaid skirt"],
  [/牛仔外套|denim jacket/i, "denim jacket"],
  [/牛仔裤|jeans/i, "jeans"],
  [/衬衫|衬衣|shirt|blouse/i, "button up shirt"],
  [/T恤|tee|t-shirt/i, "t shirt"],
  [/开衫|cardigan/i, "cardigan"],
  [/针织|毛衣|knit|sweater/i, "knit sweater"],
  [/卫衣|hoodie|sweatshirt/i, "sweatshirt"],
  [/吊带|camisole|cami/i, "camisole top"],
  [/抹胸|tube top|bandeau/i, "tube top"],
  [/背心|马甲|vest|tank/i, "vest top"],
  [/Polo|polo shirt/i, "polo shirt"],
  [/阔腿|wide leg/i, "wide leg"],
  [/工装裤|cargo/i, "cargo pants"],
  [/瑜伽裤|紧身裤|leggings/i, "leggings"],
  [/短裤|shorts/i, "shorts"],
  [/百褶|pleated/i, "pleated"],
  [/包臀|bodycon/i, "bodycon"],
  [/西装外套|blazer/i, "blazer"],
  [/风衣|trench/i, "trench coat"],
  [/夹克|jacket/i, "jacket"],
];
const materialTerms: Array<[RegExp, string]> = [
  [/牛仔|denim/i, "denim"],
  [/针织|毛衣|knit|sweater/i, "knit"],
  [/皮革|皮衣|leather/i, "leather"],
  [/蕾丝|lace/i, "lace"],
];
const silhouetteTerms: Array<[RegExp, string]> = [
  [/包臀|铅笔|bodycon|pencil/i, "bodycon"],
  [/A字|a-line/i, "a line"],
  [/百褶|pleated/i, "pleated"],
  [/阔腿|wide leg/i, "wide leg"],
  [/喇叭|flare/i, "flare"],
  [/直筒|straight/i, "straight"],
];
const colorTerms: Array<[RegExp, string]> = [
  [/白|white/i, "white"], [/黑|black/i, "black"], [/蓝|blue/i, "blue"],
  [/粉|pink/i, "pink"], [/红|red/i, "red"], [/绿|green/i, "green"],
  [/黄|yellow/i, "yellow"], [/棕|褐|brown/i, "brown"],
  [/米色|beige/i, "beige"], [/灰|gray|grey/i, "gray"],
];
const patternTerms: Array<[RegExp, string]> = [
  [/刺绣|绣花|embroider/i, "embroidered"],
  [/花卉|花朵|floral/i, "floral"],
  [/条纹|striped/i, "striped"],
  [/波点|polka/i, "polka dot"],
  [/格纹|格子|plaid|checkered/i, "plaid"],
  [/印花|print/i, "printed"],
  [/纯色|solid/i, "solid color"],
];
function firstMatch(value: string, mapping: Array<[RegExp, string]>) {
  return mapping.find(([pattern]) => pattern.test(value))?.[1] || "";
}

export function buildSheinReferenceSearch(input: SearchInput) {
  const category = input.garmentProfile?.primaryCategory || input.productType;
  const subtype = input.garmentProfile?.secondaryCategory || input.garmentProfile?.garmentType || "";
  const garmentType = input.garmentProfile?.garmentType || "";
  const attributes = input.attributes || {};
  const base = categoryTerms[category];
  if (!base) throw new Error("目前不支持这个服装类目的 SHEIN 自动找图，请先确认商品分类");
  const color = firstMatch(attributes.mainColor || "", colorTerms);
  const pattern = firstMatch([attributes.printType, attributes.specialDesign].filter(Boolean).join(" "), patternTerms);
  const sleeve = /长袖|long sleeve/i.test(attributes.sleeveType || subtype) ? "long sleeve" : /短袖|short sleeve/i.test(attributes.sleeveType || subtype) ? "short sleeve" : "";
  const subtypeTerm = firstMatch(`${subtype} ${garmentType}`, detailTerms);
  const material = input.garmentProfile?.material || attributes.fabric || "";
  const silhouette = input.garmentProfile?.silhouette || "";
  const length = input.garmentProfile?.length || attributes.garmentLength || "";
  const fit = input.garmentProfile?.fit || attributes.fit || "";
  const sourceTypeText = `${subtype} ${garmentType} ${silhouette} ${length} ${fit}`;
  const materialTerm = firstMatch(material, materialTerms);
  const silhouetteTerm = firstMatch(sourceTypeText, silhouetteTerms);
  const waistTerm = /高腰|high.?waist/i.test(sourceTypeText) ? "high waist" : "";
  const lengthTerm = /短款|短裙|mini/i.test(sourceTypeText)
    ? category === "裙子" || category === "连衣裙" || category === "礼服"
      ? "mini"
      : category === "上衣" || category === "外套"
        ? "cropped"
        : ""
    : /长款|长裙|maxi/i.test(sourceTypeText) && (category === "裙子" || category === "连衣裙" || category === "礼服")
      ? "maxi"
      : "";
  const query = [...new Set([
    color,
    pattern,
    materialTerm,
    waistTerm,
    silhouetteTerm,
    lengthTerm,
    subtypeTerm || base,
    sleeve,
    subtypeTerm ? base : "",
  ].filter(Boolean))].join(" ");
  return {
    category,
    subcategory: subtype,
    garmentType,
    length,
    silhouette,
    material,
    fit,
    query,
    color,
    pattern,
    sleeve,
  };
}
