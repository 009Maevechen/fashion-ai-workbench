import type {ProductType} from "./db";

export type RecolorGarmentArea="上衣"|"裤子"|"裙子"|"下装"|"整套服装";

export function recolorAreaForProductType(productType:ProductType):RecolorGarmentArea{
  if(productType==="上衣")return "上衣";
  if(productType==="裤装")return "裤子";
  if(productType==="连衣裙"||productType==="半身裙")return "裙子";
  return "整套服装";
}

/** 所有商品类型都可以由用户选择只复色上半身、只复色下半身，或整套一起复色；未选择时按商品类型给默认值。 */
export const RECOLOR_SCOPES=[
  {area:"上衣",label:"上半身"},
  {area:"下装",label:"下半身"},
  {area:"整套服装",label:"全身整套"},
] as const satisfies ReadonlyArray<{area:RecolorGarmentArea;label:string}>;

/** 裤子、裙子是商品类型的默认区域，在界面上归入“下半身”高亮。 */
export function recolorScopeAreaForDisplay(area:string):RecolorGarmentArea|undefined{
  if(area==="裤子"||area==="裙子")return "下装";
  return RECOLOR_SCOPES.find(scope=>scope.area===area)?.area;
}

export function resolveRecolorArea(productType:ProductType,requested?:string):RecolorGarmentArea{
  const locked=recolorAreaForProductType(productType);
  if(requested===locked)return locked;
  return RECOLOR_SCOPES.find(scope=>scope.area===requested)?.area??locked;
}

export function protectedClothingForArea(area:RecolorGarmentArea){
  if(area==="上衣")return "裤子、裙子、腰带、鞋子、包袋及其他下装和配饰";
  if(area==="下装")return "上衣、内搭、外套、鞋子、包袋及其他非下装服饰";
  if(area==="裤子")return "上衣、内搭、外套、鞋子、包袋及其他非裤装服饰";
  if(area==="裙子")return "上衣、内搭、外套、鞋子、包袋及其他非裙装服饰";
  return "鞋子、包袋、帽子、首饰及非目标套装的其他物品";
}

/** 参考图只提供颜色，不得把上衣部位注入只改下装的任务或验收清单。 */
export function recolorPartInArea(part: string, area: string) {
  const upper = /上衣|背心|外套|领口|领边|领座|圆领|V领|袖|肩|胸|门襟|上摆|上装|collar|neck|sleeve|cuff|placket|bodice|upper/i.test(part);
  const lower = /下装|裤|裙|腰头|腰围|腰带|裤脚|裙摆|内裆|裤裆|trouser|pant|skirt|waist|inseam|leg/i.test(part);
  if (["下装", "裤子", "裙子"].includes(area)) return !upper;
  if (area === "上衣") return !lower;
  return true;
}

export function filterRecolorMapToArea(map: Record<string, string>, area: string) {
  return Object.fromEntries(Object.entries(map).filter(([part]) => part === "mainBody" || recolorPartInArea(part, area)));
}
