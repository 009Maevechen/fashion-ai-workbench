import type {GarmentDetailLock,ProductProfile,ProductType} from "./db";
import {dropCorrectionConflicts,dropCorrectionConflictSentences,type CorrectionAction} from "./correction-actions";
import type { GarmentProductionProfile } from "./sku-production";
import { productionGarmentProfileText } from "./garment-classification";
import { getConfirmedButtonCount, confirmedButtonCountPrompt } from "./garment-button-count";

export const DEFAULT_PROTECTION_ITEMS=["保持领口","保持袖型","保持衣长","保持白色包边","保持黑色包边","保持纽扣数量","保持印花位置","保持面料材质","保持面料纹理","保持织法结构","保持渐变设计","保持色块布局","保持特殊设计","保持口袋","保持腰带","保持左右结构"];
export const TRYON_SAFETY_ITEMS=["禁止改变服装类别","禁止把上衣生成裙子","禁止延长衣长","保持原始下摆","保持纽扣数量","保持包边","保持印花","保持面料材质","保持面料纹理","保持织法结构","保持渐变和色块布局"];

const labels:Record<string,string>={fit:"版型",garmentLength:"衣长",neckline:"领型",sleeveType:"袖型",placketType:"门襟",buttonCount:"纽扣数量",pocketDetails:"口袋",trimColor:"包边/拼接颜色",printPosition:"印花位置",asymmetry:"左右结构",fabric:"面料材质",fabricTexture:"面料纹理",weaveStructure:"织法结构",gradientDesign:"渐变设计",colorBlockLayout:"色块布局",specialDesign:"特殊设计",belt:"腰带",drawstring:"抽绳",pleats:"褶皱",slit:"开叉",mainColor:"主色",printType:"印花类型",transparency:"透明度",lining:"内衬",elasticity:"弹性"};

/**
 * AI 看穿着照写下的“修身/贴身/紧身”等松紧结论不可靠：模特身材会让任何衣服看起来合身。
 * 这类断言不写进换装/姿势/复色提示词，松紧只信细节锁里按剪裁判断的廓形、垂感和产品图本身。
 */
export const FIT_TIGHTNESS_CLAIM=/修身|贴身|紧身|合身|收腰|显瘦|包身|修腰|贴体|紧致/;
const FIT_ATTRIBUTE_KEYS=new Set(["fit"]);
export function stripFitTightnessClaims(profile?:ProductProfile):ProductProfile|undefined{
  if(!profile)return profile;
  const attributes=Object.fromEntries(Object.entries(profile.attributes||{}).filter(([key,value])=>!(FIT_ATTRIBUTE_KEYS.has(key)&&typeof value==="string"&&FIT_TIGHTNESS_CLAIM.test(value))));
  return {...profile,attributes:attributes as ProductProfile["attributes"],protectionItems:profile.protectionItems?.filter(item=>!FIT_TIGHTNESS_CLAIM.test(item)),detailDescription:profile.detailDescription&&FIT_TIGHTNESS_CLAIM.test(profile.detailDescription)?profile.detailDescription.split(/(?<=[。；;.])/).filter(sentence=>!FIT_TIGHTNESS_CLAIM.test(sentence)).join(""):profile.detailDescription};
}

/**
 * 扣子数量：商品资料里 AI 写的数量（常常数错，例如把双排扣的 2 颗写成 6 颗）和细节锁里对照特写核对的数量
 * 不一致时，提示词里同时出现两个数字，模型会照其中一个画。细节锁里置信度够高的数量优先，资料里的数量不再写进提示词。
 */
const BUTTON_COUNT_CLAIM=/(?:纽扣|钮扣|扣子|扣)[^，；。]{0,8}?[\d两二三四五六七八九十]+\s*[颗粒个枚]|[\d两二三四五六七八九十]+\s*[颗粒个枚][^，；。]{0,6}?(?:纽扣|钮扣|扣子|扣)/;
export function lockHasReliableButtonCount(lock?:GarmentDetailLock){
  const field=lock?.fields?.buttonCount;
  return Boolean(field&&field.visibility==="visible"&&field.confidence>=0.7&&field.value.trim());
}
export function stripButtonCountClaimsWhenLocked(profile?:ProductProfile,lock?:GarmentDetailLock):ProductProfile|undefined{
  // 局部数量已降级为未知时，不能又把旧商品 AI 资料中的另一个总数带回来。
  const countRoles=lock?.fields?.buttonCount?.sourceRoles||[];
  const partialCountOnly=countRoles.length>0&&!countRoles.some(role=>["garment_primary","front","back","manual_confirmed_profile"].includes(role));
  if(!profile||(!lockHasReliableButtonCount(lock)&&!partialCountOnly&&getConfirmedButtonCount(profile)===undefined))return profile;
  const attributes=Object.fromEntries(Object.entries(profile.attributes||{}).filter(([key,value])=>!(key==="buttonCount"||(typeof value==="string"&&BUTTON_COUNT_CLAIM.test(value)))));
  const withoutCounts=(text:string)=>text.split(/(?<=[。；;.])/).filter(sentence=>!BUTTON_COUNT_CLAIM.test(sentence)).join("");
  return {...profile,attributes:attributes as ProductProfile["attributes"],protectionItems:profile.protectionItems?.filter(item=>!BUTTON_COUNT_CLAIM.test(item)),detailDescription:profile.detailDescription?withoutCounts(profile.detailDescription):profile.detailDescription};
}

/** 商品资料里与本次咒语冲突的结构、保护项和描述，在本次生成里不再写进提示词。 */
export function stripCorrectionConflictsFromProfile(profile:ProductProfile|undefined,actions:CorrectionAction[]):ProductProfile|undefined{
  if(!profile||!actions.length)return profile;
  const attributes=Object.fromEntries(Object.entries(profile.attributes||{}).filter(([key,value])=>!(typeof value==="string"&&dropCorrectionConflicts([`${labels[key]||key}${value}`],actions).length===0)));
  return {...profile,attributes:attributes as ProductProfile["attributes"],protectionItems:profile.protectionItems&&dropCorrectionConflicts(profile.protectionItems,actions),detailDescription:dropCorrectionConflictSentences(profile.detailDescription,actions)};
}

export function buildProductProtectionPrompt(productType:ProductType,rawProfile?:ProductProfile,garmentProfile?:GarmentProductionProfile,lock?:GarmentDetailLock,correctionActions:CorrectionAction[]=[]){
  const profile=stripCorrectionConflictsFromProfile(stripButtonCountClaimsWhenLocked(stripFitTightnessClaims(rawProfile),lock),correctionActions);
  const attributes=profile?.attributes||{};
  const structure=Object.entries(attributes).filter(([,value])=>Boolean(value)).map(([key,value])=>`${labels[key]||key}：${value}`).join("；");
  const protection=dropCorrectionConflicts([...new Set([...(profile?.protectionItems||DEFAULT_PROTECTION_ITEMS),...TRYON_SAFETY_ITEMS])],correctionActions).join("；");
  const category=productType==="上衣"?"这是一件上衣，不是裙子、连衣裙或长款外套。禁止延长下摆，禁止改变服装类别。":`这是一件${productType}，禁止把它改变为其他服装类别。`;
  const confirmedCount=getConfirmedButtonCount(rawProfile);
  const countAuthority=confirmedCount!==undefined&&!correctionActions.some(action=>action.topic==="button")?confirmedButtonCountPrompt(confirmedCount):"";
  return [countAuthority,category,productionGarmentProfileText(garmentProfile),structure&&`商品结构：${structure}。`,`严格保护：${protection}。`,profile?.detailDescription&&`商品细节：${profile.detailDescription}`,"跨流程材质与设计锁定：换装、姿势、复色和最终输出都必须保持同一商品的真实面料材质、粗细、织法、针法、罗纹走向、纹理密度、绒感、透视度、光泽、褶皱响应和垂坠感；不得把针织变成光滑布料，也不得磨平、重绘或虚构纹理。","跨流程结构与布局锁定：必须保持版型、轮廓、长度、领口、袖口、肩线、下摆、门襟、包边、拼接、渐变方向与过渡范围、色块边界与比例、纽扣、口袋、印花及特殊装饰的位置、形状、宽度、数量和层级一致；不得添加、删除、移动、替换或重新设计任何细节。","跨流程颜色精确锁定：输出服装的颜色必须与产品图选定那一件的颜色完全一致，逐色块比对，不得出现色相、明度、饱和度偏差，不得整体发灰、发暗、褪色、偏色或混入其他颜色款的色；车线/缝线的颜色、粗细、密度、走向与位置必须与产品图一致，不得新增、删除、移位或改色车线。"].filter(Boolean).join("\n");
}
