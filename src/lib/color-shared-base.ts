import { colorDistance } from "./color-palette";
import type {TargetColor} from "./db";

/**
 * 同款不同色的多色款里，底色（衣身）往往是同一个颜色，只有条纹、包边等小部位不同。
 * 但每款的底色是单独取色的，反光、白平衡会让它们差出几个 ΔE，甚至出现 #FEFEFE 这种过曝值，
 * 结果每款都被当成“底色待确认”。这里把同名且接近的底色归并成一个，不再逐款取色。
 */

/** 同名底色里，彼此在这个色差内算同一个簇。实测同一件衣服的取色误差在 ΔE 5 以内。 */
export const SHARED_BASE_CLUSTER_DELTA_E = 8;
/**
 * 簇外的同名底色，只有接近无彩色（奶白/白/浅灰）时才并入：过曝只会让它更亮，
 * 不会让颜色变偏粉或偏黄。RGB 最大最小通道差作为轻量的“偏色程度”。
 */
export const SHARED_BASE_OUTLIER_MAX_SPREAD = 24;

type Rgb = [number, number, number];

function toRgb(hex: string): Rgb | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return undefined;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** 通道差越小越接近无彩色。 */
export function colorSpread(hex: string) {
  const rgb = toRgb(hex);
  if (!rgb) return Number.POSITIVE_INFINITY;
  return Math.max(...rgb) - Math.min(...rgb);
}

export type SharedBaseInput = { id: string; name: string; hex: string };
export type SharedBaseResult = {
  id: string;
  /** 归并后的底色；没有归并时等于原值。 */
  hex: string;
  originalHex: string;
  merged: boolean;
};

function medoid(hexes: string[]) {
  let best = hexes[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of hexes) {
    const score = hexes.reduce((sum, other) => sum + colorDistance(candidate, other), 0);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/**
 * 按名称分组，每组找出最大的紧密簇，簇里取“最居中”的色值作为共同底色；
 * 簇外的同名颜色只有在接近无彩色时才并入。单个颜色、颜色名不同、
 * 簇外且明显偏色的，一律保持原样，不会被强行统一。
 */
export function mergeSharedBaseColors(colors: SharedBaseInput[]): SharedBaseResult[] {
  const results = new Map<string, SharedBaseResult>(
    colors.map((color) => [color.id, { id: color.id, hex: color.hex, originalHex: color.hex, merged: false }]),
  );
  const groups = new Map<string, SharedBaseInput[]>();
  for (const color of colors) {
    if (!toRgb(color.hex)) continue;
    const key = color.name.trim();
    if (!key) continue;
    groups.set(key, [...(groups.get(key) || []), color]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // 以每个颜色为中心，找出落在簇半径内的成员数最多的簇。
    let cluster: SharedBaseInput[] = [];
    for (const center of group) {
      const members = group.filter(
        (other) => colorDistance(center.hex, other.hex) <= SHARED_BASE_CLUSTER_DELTA_E,
      );
      if (members.length > cluster.length) cluster = members;
    }
    if (cluster.length < 2) continue;
    const base = medoid(cluster.map((member) => member.hex.toUpperCase()));
    const clusterIds = new Set(cluster.map((member) => member.id));
    for (const color of group) {
      const inCluster = clusterIds.has(color.id);
      const neutralOutlier =
        !inCluster && colorSpread(color.hex) <= SHARED_BASE_OUTLIER_MAX_SPREAD && colorSpread(base) <= SHARED_BASE_OUTLIER_MAX_SPREAD;
      if (!inCluster && !neutralOutlier) continue;
      results.set(color.id, {
        id: color.id,
        hex: base,
        originalHex: color.hex,
        merged: color.hex.toUpperCase() !== base,
      });
    }
  }
  return colors.map((color) => results.get(color.id)!);
}

/** 放行条纹款所需的条纹色最低置信度。 */
export const STRIPE_AUTO_ACCEPT_MIN_CONFIDENCE = 0.8;

const STRIPE_PART = /条纹|条纹色|stripe/i;

type StripeColorInput = Partial<Pick<TargetColor,"trimPart"|"trimColorName"|"trimHex"|"colorRegions"|"sharedBase"|"colorSelectionMode">>;

/** 款名只取真实条纹色，胸部/袖子等部位编号只用于区域映射。 */
export function stripeVariantName(color:StripeColorInput){
  if(color.colorSelectionMode==="uniform_override")return undefined;
  const stripes=(color.colorRegions||[]).filter(region=>STRIPE_PART.test(region.part));
  const clean=(name:string)=>name.replace(/条纹.*$/u,"").trim();
  const names=new Map<string,string>();
  for(const region of stripes){
    const name=clean(region.colorName);
    if(!name||/待|未知|不确定|无法确认/.test(name))return undefined;
    const key=region.hex?.trim().toUpperCase()||name;
    if(!names.has(key))names.set(key,name);
  }
  if(!names.size&&STRIPE_PART.test(color.trimPart||"")){
    const name=clean(color.trimColorName||"");
    if(name&&!/待|未知|不确定|无法确认/.test(name))names.set(color.trimHex||name,name);
  }
  return names.size?[...new Set(names.values())].join("、")+"条纹":undefined;
}

export function isAutomaticStripeName(outputName:string|undefined,baseName:string,stripeName:string){
  const name=outputName?.trim(),prefix=`${baseName}${stripeName}`;
  return !name||name===baseName||name===stripeName||name===prefix||
    (name.startsWith(prefix)&&/^\d+(?:[-－—].*)?$/.test(name.slice(prefix.length)));
}

/** 同底色款的色块代表条纹色；普通色款仍代表衣身主色。 */
export function colorwaySwatchHex(color:Partial<TargetColor>){
  if(color.sampledStripe)return color.sampledStripe.hex;
  if(color.sharedBase&&stripeVariantName(color)){
    if(/^#[0-9a-f]{6}$/i.test(color.trimHex||""))return color.trimHex!.toUpperCase();
    return color.colorRegions?.find(region=>STRIPE_PART.test(region.part)&&/^#[0-9a-f]{6}$/i.test(region.hex||""))?.hex?.toUpperCase();
  }
  return color.hex||color.baseHex;
}

/** 框选吸色只锁定当前款的目标条纹。分辨不出其他色条纹时，保留其原有映射。 */
export function sampledStripeColorPatch(
  color: TargetColor,
  selection: Pick<TargetColor,"name"|"hex"|"baseHex"|"colorAdjustment">,
  fromPicker = false,
): Partial<TargetColor> {
  const hex = selection.hex?.trim().toUpperCase() || "";
  const name = selection.name.trim().replace(/条纹$/u, "").trim();
  if (!/^#[0-9A-F]{6}$/.test(hex)) throw new Error("读取到的条纹颜色无效，请重新框选");
  if (!name) throw new Error("请填写条纹颜色名称");

  const profile = color.colorProfile;
  const stripes = [
    ...(color.colorRegions || []),
    ...(profile?.secondaryColors || []),
    ...(profile?.trimColors || []),
    ...Object.entries(color.colorMap || {}).map(([part, value]) => ({
      part, colorName: value, hex: /^#[0-9a-f]{6}$/i.test(value) ? value : undefined,
    })),
  ].filter(({part}) => STRIPE_PART.test(part));
  const stripeTrim = STRIPE_PART.test(color.trimPart || "");
  // 同一张参考图含多种条纹时，用接近样本的已识别区域定位，避免总是修改第一组条纹。
  const pickedRegion = fromPicker && stripes.reduce<(typeof stripes)[number] | undefined>((best, region) => {
    if (!region.hex || !/^#[0-9a-f]{6}$/i.test(region.hex) || colorDistance(hex, region.hex) > 10) return best;
    return !best?.hex || colorDistance(hex, region.hex) < colorDistance(hex, best.hex) ? region : best;
  }, undefined);
  const oldHex = (pickedRegion ? pickedRegion.hex : color.sampledStripe?.hex ||
    (stripeTrim ? color.trimHex : undefined) || stripes.find((region) => region.hex)?.hex)?.toUpperCase();
  const oldName = (pickedRegion ? pickedRegion.colorName : color.sampledStripe?.name ||
    (stripeTrim ? color.trimColorName : undefined) || stripes[0]?.colorName)?.replace(/条纹$/u, "").trim();
  const matchesStripe = (region: {colorName: string; hex?: string}) => {
    const regionHex = region.hex?.trim().toUpperCase();
    const sameName = Boolean(oldName && region.colorName.replace(/条纹$/u, "").trim() === oldName);
    if (!oldHex || !regionHex) return sameName;
    return regionHex === oldHex || (sameName && colorDistance(regionHex, oldHex) < 7);
  };
  if (fromPicker && !pickedRegion && oldHex && stripes.some((region) =>
    region.hex && colorDistance(oldHex, region.hex) >= 10 && !matchesStripe(region),
  )) {
    throw new Error("当前参考图含多种条纹，无法确定框选颜色对应哪一组。请把框中心放在目标条纹的平整位置，避开底布和反光。");
  }
  const regions = (!pickedRegion && color.sampledStripe?.regions) || [...new Set(stripes.filter(matchesStripe).map(({part}) => part))];
  const targets = new Set(regions);
  const replace = <T extends {part: string; colorName: string; hex?: string}>(region: T): T =>
    targets.has(region.part) && matchesStripe(region) ? { ...region, colorName: name, hex } : region;
  const output = color.outputName?.trim();
  const priorStripe = stripeVariantName(color);
  const automaticName = !output || Boolean(priorStripe && isAutomaticStripeName(output, color.name, priorStripe))
    || Boolean(output.startsWith(color.name) && /条纹(?:\d+(?:[-－—].*)?)?$/u.test(output))
    || output === (color.sampledStripe ? `${color.sampledStripe.name}条纹` : undefined);
  const changed = !color.sampledStripe || color.sampledStripe.hex !== hex ||
    regions.some((part) => !color.sampledStripe?.regions.includes(part));
  const isPrimaryStripe = !stripeTrim || !color.trimHex || color.trimHex.toUpperCase() === oldHex;
  return {
    sampledStripe: { name, hex, regions },
    stripeBaseHex: selection.baseHex?.toUpperCase() || hex,
    stripeColorAdjustment: selection.colorAdjustment,
    colorSelectionMode: "reference_regions",
    isUniformColor: false,
    ...((stripeTrim && isPrimaryStripe) || !color.trimPart
      ? { trimPart: color.trimPart || "条纹", trimColorName: name, trimHex: hex } : {}),
    colorRegions: color.colorRegions?.map((region) => {
      const updated = replace(region);
      return updated === region ? region : { ...updated, confidence: 1 };
    }),
    colorMap: color.colorMap && Object.fromEntries(Object.entries(color.colorMap).map(([part, value]) =>
      [part, targets.has(part) && (value.toUpperCase() === oldHex || value.trim() === oldName) ? hex : value],
    )),
    colorProfile: profile && {
      ...profile,
      secondaryColors: profile.secondaryColors?.map(replace),
      trimColors: profile.trimColors?.map(replace),
    },
    outputName: automaticName ? `${name}条纹` : color.outputName,
    status: changed && (color.poseResults?.some(Boolean) || color.confirmedPoseResults?.some(Boolean)) ? "stale" : color.status,
  };
}

/** 只更新当前款的对应条纹；共同底色、五金和其他颜色款均不参与。 */
export function stripeColorPatch(color:TargetColor,selection:Pick<TargetColor,"name"|"hex"|"baseHex"|"colorAdjustment">):Partial<TargetColor>{
  const hex=selection.hex?.trim().toUpperCase()||"",name=selection.name.trim();
  if(!/^#[0-9A-F]{6}$/.test(hex))throw new Error("请输入 # 开头的 6 位条纹 HEX 颜色");
  if(!name)throw new Error("请填写条纹颜色名称");
  const oldName=stripeVariantName(color),oldHex=colorwaySwatchHex(color);
  if(!color.sharedBase||!oldName)throw new Error("当前色款没有可单独调整的条纹颜色");
  const matches=(part:string,value?:string)=>STRIPE_PART.test(part)&&(!oldHex||value?.toUpperCase()===oldHex);
  const replace=<T extends {part:string;colorName:string;hex?:string}>(region:T):T=>
    matches(region.part,region.hex)?{...region,colorName:name,hex}:region;
  const colorRegions=color.colorRegions?.map(region=>matches(region.part,region.hex)?{...replace(region),confidence:1}:region);
  const colorMap=Object.fromEntries(Object.entries(color.colorMap||{}).map(([part,value])=>[part,matches(part,value)?hex:value]));
  for(const region of colorRegions||[])if(STRIPE_PART.test(region.part))colorMap[region.part]=region.hex||region.colorName;
  const colorProfile=color.colorProfile?{
    ...color.colorProfile,
    secondaryColors:color.colorProfile.secondaryColors?.map(replace),
    trimColors:color.colorProfile.trimColors?.map(replace),
  }:undefined;
  const updated={...color,trimColorName:name,trimHex:hex,trimPart:"条纹",colorRegions};
  const changed=oldHex!==hex||color.trimColorName!==name;
  return {
    trimColorName:name,trimHex:hex,trimPart:"条纹",colorRegions,colorMap,colorProfile,
    stripeBaseHex:selection.baseHex?.toUpperCase()||hex,
    stripeColorAdjustment:selection.colorAdjustment,
    colorSelectionMode:"reference_regions",isUniformColor:false,
    outputName:isAutomaticStripeName(color.outputName,color.name,oldName)?stripeVariantName(updated):color.outputName,
    status:changed&&(color.poseResults?.some(Boolean)||color.confirmedPoseResults?.some(Boolean))?"stale":color.status,
  };
}

/** 编辑共同底色时同步同组色款，条纹和五金使用各自原有的颜色。 */
export function updateSharedStripeBase(
  colors:TargetColor[],colorId:string,
  selection:Pick<TargetColor,"name"|"baseHex"|"hex"|"colorAdjustment">,
){
  const target=colors.find(color=>color.id===colorId);
  if(!target?.sharedBase||!stripeVariantName(target))return undefined;
  const hex=selection.hex?.trim().toUpperCase()||"",name=selection.name.trim();
  if(!/^#[0-9A-F]{6}$/.test(hex))throw new Error("请输入 # 开头的 6 位 HEX 颜色");
  if(!name)throw new Error("请填写共同底色名称");
  const previousHex=target.sharedBase.hex.toUpperCase();
  let changed=false,stale=false;
  const next=colors.map(color=>{
    const stripeName=stripeVariantName(color);
    if(!stripeName||color.name!==target.name||color.sharedBase?.hex.toUpperCase()!==previousHex)return color;
    if(color.name===name&&color.hex?.toUpperCase()===hex&&
      JSON.stringify(color.colorAdjustment||null)===JSON.stringify(selection.colorAdjustment||null))return color;
    changed=true;
    const hasResults=Boolean(color.poseResults?.some(Boolean)||color.confirmedPoseResults?.some(Boolean));
    const appearanceChanged=color.name!==name||color.hex?.toUpperCase()!==hex;
    stale=stale||(appearanceChanged&&hasResults);
    const colorMap=Object.fromEntries(Object.entries(color.colorMap||{}).map(([part,value])=>[
      part,!STRIPE_PART.test(part)&&value.toUpperCase()===previousHex?hex:value,
    ]));
    return {...color,name,hex,baseHex:selection.baseHex?.toUpperCase()||hex,
      userConfirmedName:name,userConfirmedHex:hex,colorAdjustment:selection.colorAdjustment,
      colorSelectionMode:"reference_regions" as const,
      outputName:isAutomaticStripeName(color.outputName,color.name,stripeName)?stripeName:color.outputName,
      sharedBase:{...color.sharedBase!,hex,merged:color.sharedBase!.originalHex.toUpperCase()!==hex},
      colorMap:{...colorMap,mainBody:hex},
      colorRegions:color.colorRegions?.map(region=>!STRIPE_PART.test(region.part)&&region.hex?.toUpperCase()===previousHex
        ?{...region,colorName:name,hex}:region),
      colorProfile:color.colorProfile?{...color.colorProfile,primaryColor:name,primaryHex:hex}:undefined,
      referenceAnalysisSignature:undefined,
      status:appearanceChanged&&hasResults?"stale" as const:color.status,
    };
  });
  return {colors:next,changed,stale};
}

/** 共同底色与条纹色是两项独立指令，款名不得成为整件衣服的主体色。 */
export function sharedStripeRecolorRule(color:StripeColorInput&{name?:string}){
  const stripeName=stripeVariantName(color);
  if(!stripeName||!color.sharedBase||!/^#[0-9a-f]{6}$/i.test(color.sharedBase.hex))return "";
  const targets=[...new Set((color.colorRegions||[]).filter(region=>STRIPE_PART.test(region.part)).map(region=>`${region.colorName}${region.hex?`（${region.hex}）`:""}`))].join("、")||`${color.trimColorName||stripeName}${color.trimHex?`（${color.trimHex}）`:""}`;
  return `【同底色条纹款】所有色款的共同底色为${color.name||"原款底色"}（${color.sharedBase.hex}），必须保持一致。当前款名“${stripeName}”只描述条纹颜色，绝不能将整件衣身染成条纹色。仅将原款已有条纹区域映射为本款各条纹的已识别颜色：${targets}；其他色款的条纹不得覆盖本款映射。条纹位置、数量、宽度和间距保持不变。条纹以外的衣身、领口、袖口、下摆保留共同底色，拉链和其他五金保持原样。`;
}

export type StripeEvidenceInput = {
  cropImage?: string;
  occlusion?: "none" | "partial" | "heavy";
  structureMode?: string;
  structureDifferences?: string[];
  referenceNeedsReview?: boolean;
  trimColorName?: string;
  trimHex?: string;
  colorRegions?: Array<{ part: string; colorName: string; hex?: string; confidence: number }>;
};

/**
 * 底色已经和其他款归并（视为一致）后，条纹款是否可以自动放行：
 * 只看“条纹”这一小部位的颜色证据是否可靠，拉链等五金不参与判断，底色的遮挡提示也不再拦截。
 * 任何一项证据缺失都返回原因，由界面照常标“待确认”。
 */
export function stripeVariantReviewDecision(color: StripeEvidenceInput, baseShared: boolean) {
  if (!baseShared) return { accept: false as const, reason: "底色没有和其他款归并，仍需人工确认" };
  if (!color.cropImage) return { accept: false as const, reason: "还没有定位到该款整件服装" };
  if (color.referenceNeedsReview) return { accept: false as const, reason: "主体色或局部配色证据存在冲突" };
  if ((color.structureMode || "same_style") !== "same_style" || color.structureDifferences?.length)
    return { accept: false as const, reason: "款式与原款存在差异" };
  if (color.occlusion === "heavy") return { accept: false as const, reason: "参考图遮挡较重" };
  const stripes = (color.colorRegions || []).filter((region) => STRIPE_PART.test(region.part));
  if (!stripes.length) return { accept: false as const, reason: "没有识别到条纹部位的颜色" };
  const unnamed = stripes.find((region) => !region.colorName || region.colorName === "待人工确认");
  if (unnamed) return { accept: false as const, reason: `${unnamed.part}的颜色无法确认` };
  const hexes = new Set(stripes.map((region) => (region.hex || "").toUpperCase()).filter(Boolean));
  if (hexes.size > 1) return { accept: false as const, reason: "各条纹识别出的颜色不一致" };
  const weakest = Math.min(...stripes.map((region) => region.confidence));
  if (weakest < STRIPE_AUTO_ACCEPT_MIN_CONFIDENCE)
    return {
      accept: false as const,
      reason: `条纹颜色置信度偏低（${Math.round(weakest * 100)}%，低于 ${Math.round(STRIPE_AUTO_ACCEPT_MIN_CONFIDENCE * 100)}%）`,
    };
  return { accept: true as const, reason: undefined };
}
