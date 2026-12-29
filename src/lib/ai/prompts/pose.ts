import {faceVisibilityPrompt} from "./face-visibility";
import {GARMENT_NO_PHOTO_LIGHTING_RULE,GARMENT_ONE_TO_ONE_RULE,GARMENT_PLACEMENT_ANCHOR_RULE,GARMENT_SCALE_CONSISTENCY_RULE} from "./garment-one-to-one";
import {PHOTOREAL_QUALITY_PROMPT,QUALITY_SELF_CHECK_PROMPT} from "./image-quality";
import {COMMERCIAL_FASHION_CONTEXT_PROMPT} from "./commercial-fashion";
import {hasSpecialSurfaceFinish} from "../../surface-finish";
import type {PoseReferenceAnalysis} from "../../db";

export const POSE_PROMPT_VERSION="pose-v25-reference-base-tryon-and-camera-lock";

/**
 * 三姿势的默认取景规则。通用的“不得裁剪服装、只能缩小人物扩展背景”规则会让模型
 * 把半身参考图拉成全身照，因此三姿势改用这条：取景、裁切与人物大小只跟随姿势参考图。
 */
const POSE_REFERENCE_FRAME_RULE=`【取景规则 · 姿势参考图唯一说了算】输出的景别、裁切边界、人物占画面的大小和位置、相机距离与机位必须与姿势参考图一致。参考图是大半身或局部构图时，服装在画面边界处被裁切是正常的，按参考图的裁切处理即可，不得为保留整件服装而拉远镜头；参考图是全身时才完整展示头到脚。画面内可见的服装区域必须清晰、完整、不变形。`;
export const POSES=["自然站立，身体正面或轻微侧向镜头，双手自然放置，完整清晰地展示服装。","模特轻微迈步或自然转移重心，动作自然，不遮挡服装重点。","身体轻微侧转，一只手自然弯曲，展示服装侧面、袖型、腰线、裙型或裤型。"];

/**
 * 姿势任务的服装证据图。primary=已框选/锁定的同一件服装；product_full=完整产品图
 * （可能是含背面、侧面、特写和其他颜色款的拼图）；detail=已确认的局部细节图或细节参考板。
 */
export type PoseGarmentEvidence={image:string;role:"primary"|"product_full"|"detail";label:string};

/** 顺序固定（保留换装模特身份模式）：人物底图第一，服装证据居中，当前姿势参考图最后。 */
export function poseInputImages(sourceModelImage:string,poseReferenceImage:string,garment?:string|PoseGarmentEvidence[]){
  const evidence=typeof garment==="string"?[garment]:(garment||[]).map(item=>item.image);
  return [sourceModelImage,...evidence,poseReferenceImage];
}

/**
 * 顺序固定（以姿势参考图为底图直接换装模式）：
 * 第 1 张永远是当前槽位的姿势参考图（唯一待编辑底图，锁定姿势、手部、机位、俯仰透视、出画裁切、道具与场景），
 * 第 2 张为已确认换装模特图（提供已确认服装外观与固有色），后续为同款产品服装证据图（去重）。
 */
export function poseReferenceTryonImages(
  poseReferenceImage:string,
  garmentModelImage?:string,
  garment?:string|PoseGarmentEvidence[],
){
  const evidence=typeof garment==="string"?[garment]:(garment||[]).map(item=>item.image);
  const result=[poseReferenceImage];
  const pushUnique=(url?:string)=>{
    if(url&&!result.includes(url))result.push(url);
  };
  pushUnique(garmentModelImage);
  for(const item of evidence)pushUnique(item);
  return result;
}

const CAMERA_ANGLE_LABELS:Record<NonNullable<PoseReferenceAnalysis["cameraAngle"]>,string>={
  high_angle:"高机位俯拍（相机位于人物上方斜向下拍摄，严禁改回平视镜头）",
  eye_level:"平视机位（保持与参考图一致的相机高度与水平视角）",
  low_angle:"低机位仰拍（相机位于人物下方斜向上拍摄，严禁改回平视镜头）",
  unknown:"以姿势参考图实际相机高度与俯仰角为准",
};

const FORESHORTENING_LABELS:Record<NonNullable<PoseReferenceAnalysis["perspectiveForeshortening"]>,string>={
  strong:"明显近大远小透视缩短（如俯拍导致上身更大、下肢与地面明显透视压缩倾斜，必须完整保留，严禁拉直拉平）",
  moderate:"中等镜头透视缩短（保留参考图的透视比例与地面角度）",
  minimal:"常规自然透视（与参考图保持一致）",
  unknown:"按姿势参考图真实透视比例保持",
};

export function formatPoseCameraAndFramingLock(analysis?:Partial<PoseReferenceAnalysis>):string{
  if(!analysis)return "";
  const lines:string[]=[];
  if(analysis.cameraAngle&&analysis.cameraAngle!=="unknown"){
    lines.push(`- 相机机位：${CAMERA_ANGLE_LABELS[analysis.cameraAngle]}`);
  }
  if(analysis.perspectiveForeshortening&&analysis.perspectiveForeshortening!=="unknown"){
    lines.push(`- 透视缩短：${FORESHORTENING_LABELS[analysis.perspectiveForeshortening]}`);
  }
  if(analysis.visibleBodyRange){
    lines.push(`- 可见身体范围：${analysis.visibleBodyRange}`);
  }
  if(analysis.outOfFrameParts?.length){
    lines.push(`- 画外肢体/部位（严禁擅自补全入画，也不要把出画手臂拉回画内垂放）：${analysis.outOfFrameParts.join("、")}`);
  }
  if(analysis.armStates?.screenLeft||analysis.armStates?.screenRight){
    const parts=[
      analysis.armStates.screenLeft?`画面左侧起臂=${analysis.armStates.screenLeft}`:"",
      analysis.armStates.screenRight?`画面右侧起臂=${analysis.armStates.screenRight}`:"",
    ].filter(Boolean);
    if(parts.length)lines.push(`- 双臂抬举与方向（严禁左右镜像或改回垂放）：${parts.join("；")}`);
  }
  if(analysis.propsAndContacts?.length){
    lines.push(`- 持物与接触（保持同一只手与接触关系）：${analysis.propsAndContacts.join("；")}`);
  }
  if(analysis.subjectFrameSummary){
    lines.push(`- 人物画幅占比与位置：${analysis.subjectFrameSummary}`);
  }
  return lines.length?`【结构化机位、透视与画外锁定】\n${lines.join("\n")}`:"";
}

function targetGarmentScopeRule(productType:string):string{
  switch(productType){
    case "上衣":
      return "只替换上衣区域；底图人物原本穿的裤子/半裙、鞋袜、手提包、首饰和露出皮肤必须保持底图原样，不得一并替换。";
    case "裤装":
      return "只替换裤装区域；底图人物原本穿的上衣、鞋袜、手提包、首饰和露出皮肤必须保持底图原样，不得一并替换。";
    case "半身裙":
      return "只替换半身裙区域；底图人物原本穿的上衣、鞋袜、手提包、首饰和露出皮肤必须保持底图原样，不得一并替换。";
    case "连衣裙":
      return "只替换连衣裙覆盖的服装区域；底图人物的鞋袜、手提包、首饰、手部姿势、皮肤和背景必须保持底图原样。";
    case "套装":
      return "替换整套套装（上装与下装）为目标商品套装；底图人物的鞋袜、手提包、项链/手链/戒指等配饰、姿势、手部、机位和背景必须保持底图原样。";
    default:
      return `只替换目标商品（${productType}）对应的服装区域；其他非目标衣物、鞋帽、包包、配饰和背景全部保持底图原样。`;
  }
}

function referenceTryonGarmentRoleText(hasGarmentModel:boolean,evidence:PoseGarmentEvidence[]):string{
  const lines:string[]=[];
  const startIndex=hasGarmentModel?3:2;
  if(hasGarmentModel){
    lines.push("- 第2张“已确认换装图 / 商品模特图”：提供本次目标服装的已确认固有色、版型、长度、面料材质、表面工艺与设计细节。严禁复制第2张图里人物的平视正面站姿、手臂位置、脸部、相机机位或背景！");
  }
  evidence.forEach((item,index)=>{
    const n=`第${startIndex+index}张`;
    if(item.role==="primary"){
      lines.push(`- ${n}“产品服装原图（${item.label}）”：目标商品的设计、纹理、结构、纽扣/刺绣/花边/口袋细节依据；严禁复制其中人物、站姿、构图或背景。`);
    }else if(item.role==="product_full"){
      lines.push(`- ${n}“完整产品参考图（${item.label}）”：用于核对目标服装的背面、侧面、口袋、拼接和局部结构；拼图里其他颜色款不提供颜色，严禁输出多格拼图。`);
    }else{
      lines.push(`- ${n}“服装细节特写（${item.label}）”：校准对应局部的形状、数量、比例与面料纹理，不改变第1张底图的姿势和机位。`);
    }
  });
  return lines.join("\n");
}

/**
 * 以姿势参考图为第 1 张待编辑底图的直接换装提示词：
 * 彻底解决“底图放平视站姿导致复杂俯拍/抬臂/出画参考姿势被抹平”的根因。
 */
export function poseReferenceTryonPrompt(params:{
  pose:string;
  productType:string;
  shot:string;
  face:boolean;
  details:string;
  hasGarmentModel:boolean;
  evidence:PoseGarmentEvidence[];
  focus?:""|"upper"|"lower";
  referenceSide?:PoseReferenceSide;
  specialFinish?:boolean;
  manualPose?:string;
  referenceAnalysis?:Partial<PoseReferenceAnalysis>;
}){
  const referenceSide=params.referenceSide||"unknown";
  const effectiveDetails=referenceSide==="back"?sanitizeDetailsForBackView(params.details):params.details;
  const cameraLock=formatPoseCameraAndFramingLock(params.referenceAnalysis);
  const hasOutOfFrameHead=Boolean(
    params.referenceAnalysis?.outOfFrameParts?.some(part=>/头|脸|面部/.test(part)) ||
    /头部在画外|脸部在画外|头顶在画外|裁掉头|未拍到头|颈部以下|锁骨以下/.test(
      `${params.referenceAnalysis?.visibleBodyRange||""} ${params.referenceAnalysis?.framingDescription||""} ${params.pose}`,
    ),
  );
  const faceRule=hasOutOfFrameHead
    ?"【画外头部裁切锁定】第1张底图的头部/脸部原本在画面外或被上边缘裁切，输出必须严格保持相同的上边缘裁切位置，绝对禁止拉远镜头或擅自补出完整头部和脸部！"
    :params.face
      ?faceVisibilityPrompt(true)
      :"露脸要求：严格保持第1张底图的头部裁切与遮挡，不得擅自补画或露出第1张中未出现的脸部。";
  const backViewRule=referenceSide==="back"
    ?"\n【背面换装严格隔离】第1张底图人物背对镜头，露出的是服装背面。严禁把目标服装正面的前襟、纽扣、拉链、抽绳、前领口或前袋画到背面！背面结构优先对照产品背面图，无背面图时保持同面料同色的简洁自然后片与平整后腰头。\n"
    :referenceSide==="front"
      ?"\n【正面朝向锁定】第1张底图人物正面/微侧朝向镜头，保持第1张原有朝向与转角。\n"
      :referenceSide==="side"
        ?"\n【侧面朝向锁定】严格保持第1张底图原有的侧身朝向与角度，严禁转成正面或镜像。\n"
        :`\n${POSE_UNIVERSAL_BACK_GUARD}\n`;
  const effectiveFocus=params.shot==="上半身"?"upper":params.shot==="下半身"?"lower":(params.focus||"");
  const focusText=effectiveFocus==="upper"
    ?"展示重点：重点确保上半身目标服装细节精准，同时完整保留第1张底图的真实取景与可见动作，禁止改变裁切。"
    :effectiveFocus==="lower"
      ?"展示重点：重点确保下半身目标服装细节精准，同时完整保留第1张底图的真实取景与可见动作，禁止改变裁切。"
      :"";
  const poseNote=params.manualPose?.trim()
    ?`【动作核对补充】${params.manualPose.trim()}（仅用于强化对第1张底图的忠实保持，不得覆盖第1张画面）`
    :`【第1张底图姿势与镜头记录】${params.pose}`;

  return `任务：以第1张“姿势参考图”为唯一待编辑底图，直接完成电商服装换装，输出一张独立高清实拍图。
【最高优先级 · 直接在底图上换装，绝不改姿势与机位】
1. 第1张图是本次图像编辑的唯一底图！你必须直接在第1张图上进行局部换装编辑，完整锁定第1张图的人物姿态、身体轮廓、肩颈、手臂抬起/放下方向、出画手臂、手腕手掌、手持物品（包/手机/杯子）、双腿站位、鞋袜、皮肤、相机高度、俯拍/平视/仰拍机位、近大远小透视缩短、地板/墙面透视斜角、画面裁切边界与完整背景。
2. 严禁把第1张图重画成常规平视正面站姿！严禁放下第1张里向镜头抬起或伸出画外的手臂！严禁擅自补全第1张里原本在画面外的头部、脸部、手臂或脚部！严禁左右镜像！
3. ${targetGarmentScopeRule(params.productType)}
4. 【彻底清除底图原服装残留】第1张底图里人物原来穿的服装（它的条纹、纯色、纽扣、领口、翻领、腰线、面料和颜色）必须彻底替换干净，绝对不能把原服装的条纹、颜色、扣子或领型混入目标产品。若目标服装与底图原服装的领口深浅、袖长、肩宽、腰线或下摆覆盖范围不同，须按目标服装的真实覆盖范围自然重绘衔接处的皮肤或布料，禁止机械残留旧衣边缘。
5. 【目标服装服从底图真实透视】把目标服装穿在第1张底图人物身上时，服装的领口、肩带、衣身、纽扣、刺绣、花边、口袋和裤腿必须严格贴合第1张底图的俯仰角与透视缩短（例如高机位俯拍时上身显大、下肢与裤腿向鞋面透视收窄），并继承第1张的自然光影方向与布料受力褶皱，同时保持目标服装自身的固有色、面料材质与全部设计细节。
${cameraLock}
${poseNote}
${COMMERCIAL_FASHION_CONTEXT_PROMPT}

输入图职责（严格区分，不可混淆）：
- 第1张“姿势参考图（唯一待编辑底图）”：锁定人物本人、体态轮廓、全部关节动作、手部接触与持物、相机机位、俯仰角、透视缩短、裁切边界、人物占比与场景背景；其身上原本穿的旧衣服是要被替换掉的对象，绝不保留旧衣款式与花色。
${referenceTryonGarmentRoleText(params.hasGarmentModel,params.evidence)}

【目标服装设计、固有色与质感绝对锁定】
- 目标服装的款式、版型、衣长/裤长相对身体落点、领口、袖窿/袖口、门襟、纽扣数量与位置、刺绣/花边/波浪边轮廓、口袋、面料织法纹理、光泽和固有色，必须严格与第2张及产品证据图一致。
- 严禁受第1张底图原服装颜色或背景色污染而偏色、串色或混入旧衣纹样。
${params.evidence.length?GARMENT_HIDDEN_SIDE_RULE:""}${params.evidence.length?`\n${POSE_PART_MATCH_RULE}\n`:""}${POSE_SURFACE_TEXTURE_RULE}\n${params.specialFinish||hasSpecialSurfaceFinish(params.details)?`${POSE_SPECIAL_FINISH_RULE}\n`:""}${backViewRule}
${GARMENT_ONE_TO_ONE_RULE}
${GARMENT_NO_PHOTO_LIGHTING_RULE}
${GARMENT_SCALE_CONSISTENCY_RULE}
${GARMENT_PLACEMENT_ANCHOR_RULE}
商品类型：${params.productType}
${focusText?`${focusText}\n`:""}${faceRule}
服装细节保护（不得覆盖第1张底图的姿势、机位和裁切）：${effectiveDetails}
${POSE_REFERENCE_FRAME_RULE}
输出前逐项自检：①机位俯仰角与近大远小透视是否和第1张完全一致（没有被拉平成平视正面站姿）；②抬起/出画的手臂、手部持物、双腿站位与裁切边界是否和第1张像素级对齐；③第1张原服装是否已彻底替换且无旧条纹/旧色残留；④目标服装的领口、纽扣、刺绣、花边、面料与固有色是否完整准确；⑤非目标区域（鞋、包、皮肤、饰品、背景墙面地面）是否保持第1张不变。
禁止擅自改成常规平视站姿、禁止放下抬起的手臂、禁止补全画外头脸或肢体、禁止镜像、禁止混入第1张旧服装、禁止遗漏目标服装细节、禁止拼图多宫格或文字水印、禁止直接返回未换装的第1张原图。${PHOTOREAL_QUALITY_PROMPT}${QUALITY_SELF_CHECK_PROMPT}`;
}

function garmentEvidenceRoleText(evidence:PoseGarmentEvidence[]){
  return evidence.map((item,index)=>{
    const n=`第${index+2}张`;
    if(item.role==="primary")return `- ${n}“产品服装原图（${item.label}）”：这是同款服装的补充证据，补充人物底图未展示的朝向和局部细节；人物底图已确认的可见服装外观优先，不得用本图改写其款式、版型、颜色、长度、面料、纹理和尺寸比例；其中若有人物，必须彻底忽略该人物。`;
    if(item.role==="product_full")return `- ${n}“完整产品参考图（${item.label}）”：同一款服装的完整商品图，可能是包含正面、背面、侧面、局部特写和其他颜色款的拼图。它只用于核对服装结构与设计细节，尤其是人物底图里看不到的背面和侧面：后口袋数量、形状、袋盖/翻盖、开口方向、口袋位置高度，后腰头形状与拼接，后中缝、侧缝和车线走向。拼图中其他颜色款只提供结构证据，绝不提供颜色；【只认框选的那一件】拼图里可能同时有多件不同的服装（挂拍里的另一件、其他款式或其他颜色的另一条），输出的服装只能是第2张“已框选的本款单件服装”那一件：同款识别以第2张为准，但人物底图已确认的可见款式、颜色、面料、表面工艺、图案和细节优先，不得被补充图覆盖。本张只用来在拼图中找到同一件服装的背面和侧面视图；找不到与第2张完全对应的视图时，不得改用拼图里另一件服装的结构，也不得把另一件的口袋、拼接、水洗、反光或图案带进输出；其中的人物、背景和文字水印必须全部忽略。拼图里每一格的人物姿势、景别、裁切和多格排版都不得出现在输出里：输出永远是一张单人单画面的图，姿势和景别只看最后一张姿势参考图。`;
    return `- ${n}“服装细节参考（${item.label}）”：同一件服装的局部特写，只负责校准对应局部的形状、数量、位置、比例与材质，不能覆盖人物底图已确认的整体版型和主色。`;
  }).join("\n");
}

const GARMENT_HIDDEN_SIDE_RULE=`【背面与侧面细节 · 必须照产品图复刻】人物底图只展示了服装的一面。当目标姿势露出服装的背面或侧面时，必须先在产品服装原图/完整产品参考图中找到对应的背面或侧面视图，逐项复刻：口袋数量、口袋形状（贴袋/袋盖翻盖/挖袋/假袋）、袋盖形状与尺寸、口袋左右位置和高度、腰头后片形状与拼接、缝线和车线走向。禁止把产品图中的袋盖口袋画成普通贴袋，禁止把口袋画成别的样式、移动位置或改变大小，禁止凭空添加或删除口袋。每张姿势要单独判断自己的朝向：正面或微侧的姿势参照产品图的正面视图，侧身的姿势参照侧面视图，背身或回头的姿势参照背面视图；同一款服装在不同角度展示出的不同细节（门襟、口袋、侧缝条纹、后腰头、后片拼接等），要按各自角度分别复刻，不能三张姿势都套用同一个角度的细节。产品图拼图里的其他颜色款只用来读取结构，颜色始终按人物底图里的服装固有色。只有所有产品图中都看不到的区域，才保持简洁干净，不得发明任何装饰。
【证据冲突处理】颜色只以人物底图中已确认的服装固有色为准；已确认模特图中可见的版型、长度、结构与设计细节以模特图为准；只有模特图未展示的朝向和部位才查同款产品服装原图和完整产品参考图；模特图未展示部位的同款产品图中可见口袋、袋盖、拼接、车线属于真实商品证据，必须保留，不属于“新增细节”。完整产品参考图里有多件服装时，两者冲突一律以已框选的那一件为准，另一件的任何设计都不算商品证据。`;

const POSE_PRIORITY_RULE=`【姿势复刻 · 本任务第一目标】本任务最重要的结果是：输出人物的姿势必须与最后一张姿势参考图一致。第一张人物底图里人物原来的姿势、手的位置、手里拿的东西（手机、包、耳机线等）、头部朝向和机位全部作废，只保留人物本人、服装和背景；不得因为底图原姿势已经“自然”就沿用它。参考图里手拉起裙摆、提衣角、扶腰、插兜、抬手、托腮等和衣服或身体的接触动作，必须用同一侧的手、同样的抬起高度和拉扯幅度复刻，服装因此产生的拉起、撑开、折叠和褶皱是姿势的一部分，不算服装变化。三张姿势图必须各自对应各自的参考图，不得三张都画成同一个姿势。`;
const POSE_VISIBLE_LIMBS_RULE=`【本张可见关节】先比较最后一张参考图和人物底图，从肩、髋开始重建站位与骨盆方向，然后逐一摆好左右臂的肩、肘、腕、手和左右腿的髋、膝、踝、脚。分别确定画面左右、弯曲方向和可见接触点；腿部还必须复刻并拢、分开、错步或交叉，分清哪条腿在前或遮挡另一条、哪只脚领先或在后、哪只脚承重及落点、脚跟抬离地面与否和脚尖方向。手持杯、包等道具只提供手的握姿和位置；借用道具或只改变手和上身，都不能代替双腿和重心的变化。不可见的关节只保留真实遮挡或裁切，禁止猜测或补画。`;
const POSE_VARIATION_RULE=`【保留动作之间可见的差别】本张参考中不同的站位、支撑脚、迈步、膝部弯曲、骨盆转向或手臂接触，都要在成片里看得出来。不要把分腿承重、前后脚错步和交叉迈步都画成双腿笔直并排。让肩、肘、手指和膝踝自然放松，允许服装与体型产生少量自然角度差异，但要保持可见动作的方向、左右侧、交叉关系、支撑脚与接触点。换道具、换裁切或换背景不能代替实际人体动作。`;

const POSE_PART_MATCH_RULE=`【按姿势露出的部位对应框选图 · 整体服装三张一致】用户已在产品图里框选了服装的不同角度和部位（正面、背面、口袋、领口、袖口、下摆/裤脚、车线、面料等）。生成前先判断本张姿势在画面里露出了服装的哪个朝向、哪些部位，再到对应的框选图里找同一部位逐项复刻：露出背面就用背面框选图，身体侧转露出侧面就用侧面框选图，露出口袋、领口、袖口、下摆或裤脚就用对应部位的框选图，画面里没露出的部位不要硬画。同一部位在不同框选图里有出入时，以已确认模特图中可见的服装为准；模特图未展示的部位再采用对应的同款特写。三种姿势是同一件服装，款式、颜色、面料、表面工艺、图案和全部设计细节必须一致，不得因为姿势或朝向不同而在某一张里改款、换色、增删口袋或改变图案。`;

const POSE_SURFACE_TEXTURE_RULE=`【表面质感以服装证据图为准 · 三张一致】服装的表面质感——亮面或哑光、涂层或箔面的反光、金属或珠光感、水洗磨白与猫须、做旧斑驳、绒感和织纹颗粒——只能来自第一张人物底图里已确认的服装以及产品服装原图/框选图，三种姿势必须保持同一种质感。姿势参考图里人物穿的衣服质感（例如普通水洗牛仔的磨白、猫须、哑光布面）不是依据，绝不能带进输出；也不得因为模型习惯把牛仔裤画成普通水洗蓝色牛仔，就把有涂层或亮面的面料画成哑光普通布。`;
const POSE_SPECIAL_FINISH_RULE=`【特殊表面工艺 · 每一张姿势都必须一比一复刻】本款服装是带涂层、箔面、金属感、珠光、闪粉、亮片或漆皮等特殊表面工艺的面料，不是普通纯色布。每一张姿势的成品都必须同时呈现“底布颜色”和“表面涂层的颜色与反光”：涂层的覆盖位置、斑驳深浅分布和反光强弱照产品图和框选图；禁止画成均匀哑光的普通布，禁止去掉涂层只留底布，禁止把涂层画成大片白色高光或灰色脏污。三张里任何一张丢了涂层质感都算失败。`;

export type PoseReferenceSide="front"|"back"|"side"|"unknown";

/** 姿势参考图展示服装的哪一面。优先用识别结果；没有识别结果时只接受文字中明确的正面、背面或侧面。 */
export function resolvePoseReferenceSide(analysisSide?:PoseReferenceSide,instruction?:string):PoseReferenceSide{
  if(analysisSide&&analysisSide!=="unknown")return analysisSide;
  const text=instruction||"";
  if(/背对镜头|背向镜头|背对相机|背面站立|展示背面|露出背部/.test(text))return "back";
  if(/侧面对镜头|侧面站立|展示侧面|身体侧对镜头/.test(text))return "side";
  if(/正面对镜头|正面站立|展示正面/.test(text))return "front";
  return "unknown";
}

const FRONT_ONLY_DETAIL_PATTERN =
  /(?:抽绳|系带|蝴蝶结|绑带|前腰|前襟|门襟|排扣|纽扣|扣子|前拉链|裤门襟|拉链门襟|胸前|前领|v领|圆领|方领|翻领|前片|前袋|前贴袋|前插袋)/i;
const EXPLICIT_BACK_CLAUSE_PATTERN = /(?:后腰|后袋|后片|后背|背面|背后|后中缝|后领|后开叉|臀部)/;

/**
 * 背面姿势生成时，自动剥离文字细节里属于服装正面的结构描述（如前腰抽绳/系带/门襟/纽扣/前领/前袋），
 * 防止文字提示词把正面特征反向引导到服装背面。
 */
export function sanitizeDetailsForBackView(details: string): string {
  const clauses = (details || "")
    .split(/[；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept = clauses.filter((clause) => {
    if (EXPLICIT_BACK_CLAUSE_PATTERN.test(clause)) return true;
    return !FRONT_ONLY_DETAIL_PATTERN.test(clause);
  });
  const suffix = "【背面特征锁定】仅保留同款面料纹理、颜色、廓形与裤型/裙型；正面专有的抽绳、系带、门襟、拉链、纽扣、前领口和前袋已自动屏蔽，绝对禁止画到背面。";
  return kept.length ? `${kept.join("；")}；${suffix}` : suffix;
}

const POSE_BACK_VIEW_RULE=`【本张姿势参考图展示服装背面 · 绝对禁止把正面特征画到背面（最高优先级）】姿势参考图中人物背对镜头，输出画面里露出的是服装的背面，绝对不是正面！
1. 严禁把服装正面的任何结构搬到背面：前腰抽绳/系带/蝴蝶结、前门襟/拉链/排扣/暗扣/纽扣、前领口造型、胸前条纹/印花/立体花朵/图案、前贴袋/前插袋、正面专有褶皱或拼接，一律绝对禁止出现在后腰、臀部或后背上！绝不允许把正面镜像、平移或缩小后画在背面！
2. 背面必须生成真实、合理的背面结构：优先对照产品背面图或产品图中的背面视图（如后腰头、后中缝、后口袋、后片拼接与车线）。
3. 若产品图只展示了正面与局部面料特写、没有专门的背面视图，则背面只继承产品图的固有色、面料织法肌理（如竖向坑条/针织纹理/垂感）和整体版型廓形，后腰头与后片必须保持平整、简洁、自然的真实背面结构（例如平滑松紧后腰头、干净后中缝），绝不允许在后腰画出前腰抽绳或前门襟！
4. 人物底图（正面）只提供人物身份、肤色、场景以及服装固有色、面料和基础版型，其正面结构绝不能照抄到背面。`;

const POSE_UNIVERSAL_BACK_GUARD=`【朝向与正背面严格隔离】生成前先核对最后一张姿势参考图是正面、侧面还是背面：只要参考图人物背对镜头露出服装背面，就绝对禁止把产品正面才有的抽绳、系带、蝴蝶结、前门襟、拉链、排扣、前领口、胸前装饰或前袋画到后腰或后背上；背面只参考产品图中的背面视图，产品图无背面视图时保持同面料同色的简洁自然后片与平滑后腰头。`;

export function posePrompt(
  pose: string, productType: string, shot: string, face: boolean, background: boolean, details: string,
  hasGarmentSource: boolean | PoseGarmentEvidence[] = false, focus: "" | "upper" | "lower" = "",
  referenceSide: PoseReferenceSide = "unknown", specialFinish = false, manualPose?: string,
  sceneSource: "reference" | "base" = "base",
  referenceAnalysis?: Partial<PoseReferenceAnalysis>,
) {
  const backViewRule = referenceSide === "back" ? `\n${sceneSource === "reference" ? POSE_BACK_VIEW_RULE.replace("人物身份、肤色、场景", "人物身份、肤色") : POSE_BACK_VIEW_RULE}\n`
    : referenceSide === "front" ? "\n【本张正面姿势锁定】胸腹与前腰朝向镜头，不能转成背面或侧面；身体转角按本张参考图，禁止沿用底图朝向。\n"
    : referenceSide === "side" ? `\n【本张侧面姿势锁定】严格保留本张参考图左侧或右侧朝向、躯干和骨盆的侧转角度，不得改成正面或背面，不得镜像。\n${POSE_UNIVERSAL_BACK_GUARD}\n`
    : `\n${POSE_UNIVERSAL_BACK_GUARD}\n`;
  const effectiveDetails = referenceSide === "back" ? sanitizeDetailsForBackView(details) : details;
  const evidence: PoseGarmentEvidence[] = Array.isArray(hasGarmentSource) ? hasGarmentSource
    : hasGarmentSource ? [{ image: "", role: "primary", label: "产品主图" }] : [];
  const garmentRoles = evidence.length ? garmentEvidenceRoleText(evidence) : "";
  const effectiveFocus = shot === "上半身" ? "upper" : shot === "下半身" ? "lower" : focus;
  const focusText = effectiveFocus === "upper"
    ? "侧重展示：只把上半身服装细节作为展示与质检重点，如领口、肩线、袖型、袖口、前襟、纽扣、胸前图案、上身面料纹理与车线。下摆、裤装、裙摆、裤脚不作为重点展示或细节核对对象，画面内仍按参考图的全套可见动作保留，禁止为展示下半身而拉远镜头。"
    : effectiveFocus === "lower" ? "侧重展示：只把下半身服装细节作为展示与质检重点，突出腰头、裤型或裙型、下摆、裤脚与下半身细节。上半身仍照参考图复刻可见动作，不作为服装细节展示重点。" : "";
  const faceRule = face ? faceVisibilityPrompt(true)
    : "露脸要求：最终图片不得露出脸部。沿用参考图的脸部遮挡或裁切，必要时只对脸部应用最小范围的裁切。保持参考图的人体朝向和可见动作，不得生成、补画或露出任何人物脸部。";
  const poseNotes = [
    formatPoseCameraAndFramingLock(referenceAnalysis),
    manualPose?.trim()
      ? `【本张参考图的动作补充】以下说明用于定位当前参考图中实际可见的关节和动作，不能覆盖参考图画面：${manualPose}`
      : `【本张动作辅助说明】文字由识别模型写出，可能有误；包括景别、裁切位置、头和脚是否在画面内、手臂和双腿位置在内，一律以本张参考图实际画面为准：${pose}`,
  ].filter(Boolean).join("\n");
  const referenceScene = sceneSource === "reference";
  const sceneAnchor = referenceScene ? "背景、光线和场景布局以最后一张姿势参考图为准" : "背景内容仍以人物底图为准";
  const sceneRule = referenceScene
    ? "【姿势与场景属于同一张参考】把最后一张姿势参考图作为本张成片的画面模板。对齐室内外环境、主要墙面和地面、门窗、家具或器械、主要物件在画面中的左右位置、相机透视和光线方向。保留实际参与姿势的手机、杯子或支撑物的类型及位置，避免保留可辨识的品牌文字。每槽只还原自己的场景。第一张只提供已确认人物、服装和穿搭，不能把底图街景、门窗或原光线带入本张。"
    : "【场景依据】以第一张人物底图为准，按姿势参考图的镜头自然适配。";
  return `任务：根据输入图生成一张独立的电商姿势图。
${referenceScene ? POSE_PRIORITY_RULE.replace("人物本人、服装和背景", "人物本人和服装") : POSE_PRIORITY_RULE}
${sceneRule}
${POSE_VISIBLE_LIMBS_RULE}
${POSE_VARIATION_RULE}
【逐张朝向与四肢锁定】先从本张参考图实际画面确定正面、背面或侧面，再映射躯干、骨盆和四肢；槽位编号不代表固定朝向。必须区分支撑腿与抬起腿、向前抬膝与向后勾脚，保留脚跟高度、脚尖方向、手扶后腰/前腰/台面的接触点。不能把背面对镜头画成正面，不能把后勾腿画成前抬膝。朝向识别文字仅供辅助，任何识别与图片冲突均按本张图片。
${poseNotes}
${GARMENT_PLACEMENT_ANCHOR_RULE}
${COMMERCIAL_FASHION_CONTEXT_PROMPT}

输入图职责（严格区分，不可混淆）：
- 第一张“已确认换装图 / 人物底图”：${referenceScene ? "" : "这是本次编辑的唯一底图，"}决定模特身份、五官、发型、肤色与皮肤特征、身体比例、已确认服装和佩戴饰品${referenceScene ? "" : "及场景光线"}。必须在这张图的同一个人身上调整姿势，禁止生成相似人物或新模特。
${garmentRoles}
- 最后一张“姿势参考图”：这是本张的人体动作与镜头模板${referenceScene ? "，也是场景依据" : ""}。它决定人体肢体关系、景别、裁切边界、人物在画面中的大小和位置、相机距离、相机高度、俯仰角、左右机位与透视。若最后一张是从产品图中框出的单人视图，该人物只提供这些姿势证据，商品细节仍使用单独标明的服装证据图。保留有辨识度的动作和取景，不沿用人物底图的原姿势与原镜头。它不提供人物身份、服装设计${referenceScene ? "" : "和背景内容"}。

【模特身份绝对锁定 · 本任务最高优先级】这不是重新创作一位模特，而是对第一张人物底图中的原人物进行姿势编辑。输出必须仍能明确识别为第一张里的同一个真人，不能只是年龄、性别或肤色相近。严格保留其脸型、五官比例、眼睛、鼻子、嘴唇、下颌线、耳朵、发际线、发型、发色、肤色、皮肤纹理、身形比例、可见胎记或特征以及非服装配饰。禁止借用、融合或复制姿势参考图中的人物、脸、发型、肤色、体型、饰品和妆容；姿势参考图中的人物身份属于必须丢弃的信息。若无法同时保持原模特身份与目标姿势，宁可判定失败，也不允许输出另一个模特。

【同一个人完成新姿势】姿势本身不在“保持不变”之列。按参考图移动可见肢体及人物在画面内的位置，允许重绘动作所需的皮肤、衣物与背景区域，按新姿势处理遮挡、自然褶皱和透视。保留底图同一人物的五官、妆容、年龄特征、体型和皮肤质感。

【人物皮肤与画质最高优先级规则】参考模特图（或作为人物基准的已确认换装图）同时提供皮肤质感与画质标准：输出人物的肤色、皮肤质感、光泽感、细腻度和整体画质，必须尽可能一比一贴近该基准图；基准图是高清细腻实拍质感，输出就必须保持同等级别的清晰度和真实感。禁止肤色偏差、皮肤发灰、假白、塑料感、磨皮过度、脏感、涂抹感、噪点、模糊和低清感。

【服装设计最高优先级规则】产品服装原图是同款服装的补充证据，第一张已确认模特图中可见的服装是外观与细节的首要依据。生成不同姿势时，姿势参考图只改变人物的动作和站位，绝对不允许因为参考姿势图而忽略、弱化、替换或改变产品服装原图的服装设计——服装的款式、颜色、版型、长度、面料材质、织法纹理、领口袖口下摆、纽扣印花包边和一切可见细节，在三种姿势下都必须与已确认模特图严格一致。侧缝饰带的圆齿、波浪、花边、蕾丝或珠边的轮廓、宽度、间距和走向必须保留，不能简化成直线白条；裤腰、口袋、裤腿松量、喇叭开口和裤脚盖鞋位置均不能重设计。产品图只补充底图未展示的同款部位，不得覆盖底图已确认的服装。
${evidence.length?GARMENT_HIDDEN_SIDE_RULE:""}${evidence.length?`\n${POSE_PART_MATCH_RULE}\n`:""}${POSE_SURFACE_TEXTURE_RULE}\n${specialFinish||hasSpecialSurfaceFinish(details)?`${POSE_SPECIAL_FINISH_RULE}\n`:""}${backViewRule}
【服装固有色绝对锁定】人物底图中已经确认的服装固有色是不可修改的颜色基准；存在产品服装原图时，再用产品图核对每个局部色区。三种姿势必须保持完全相同的主体色相、饱和度、明度，以及领口、袖口、包边、拼接、印花、波点、纽扣、车线和装饰等每个局部区域的颜色关系。姿势参考图、背景色、模特肤色和模型自动白平衡都不得污染或重新解释服装颜色。只允许同一现场光线在褶皱上形成自然高光和阴影，不得整体提亮、压暗、偏暖、偏冷、降饱和或换色；若无法保持同一服装固有色，必须判定失败，禁止输出有色差的候选。

【姿势、景别与镜头最高优先级规则】输出必须一比一复刻最后一张姿势参考图的：全身/半身/上半身/下半身/特写景别，头顶与脚部裁切边界，人物占画面比例与居中位置，四周留白，相机距离、相机高度、俯拍/平拍/仰拍角度、左右机位、镜头透视和身体在画面中的朝向。人物底图提供同一模特身份和已确认服装，产品图仅补充该服装未展示的部位，二者的原姿势、原人物大小、原裁切和原机位都不得覆盖姿势参考图。${sceneAnchor}。
【裁切边界 · 跟随姿势参考图】画面上下左右的裁切位置必须落在与姿势参考图相同的身体部位：参考图从下巴、肩部或胸口开始，输出也从同一处开始；参考图在小腿中部、膝盖或大腿截止，输出也在同一处截止。参考图里看不到的头顶、脸、脚、鞋，输出里也不得出现；禁止为了“展示全身”或“完整展示服装”而拉远镜头、缩小人物或补出画面外的身体。只有参考图的裁切线恰好压在关节上时，才允许把边界上下微调几个百分点，景别和人物大小不得改变。
【画布与镜头锁定】按本次请求的画布尺寸输出，以姿势参考图安排人物大小、裁切、留白、相机距离和透视。宽高比有微调时优先调整外围留白和背景，保留参考图里的关节可见范围与自然身体比例，禁止拉长或压扁人物。

姿势模板拥有最高优先级：
1. 严格复制头部角度、视线方向、肩线倾斜、躯干朝向、俯仰角度和扭转角度。
2. 严格复制左右手臂、肘部、手腕和手掌的位置与弯曲角度；手是否扶腰、下垂、抬起或放入口袋必须一致。
3. 严格复制骨盆方向、左右腿位置、膝盖和脚踝角度、站姿宽度、迈步方向与身体重心。
4. 人物的景别、取景范围、人物大小、留白和相机机位始终以姿势参考图为准。
5. 不得左右镜像，不得交换左右手或左右腿，也不得增减肢体；关节位置和站立、坐姿等状态全部跟随参考图。
6. 如果任何文字说明、页面设置、人物底图原构图或模型默认构图与姿势参考图有冲突，姿势、景别、裁切、构图和相机机位全部以姿势参考图为准；${sceneAnchor}。
7. 姿势参考图${referenceScene ? "提供人体姿势和场景" : "只提供人体姿势骨架"}，不得复制其中的人物身份、脸、发型、肤色、体型、妆容、服装${referenceScene ? "或人物配饰" : "、配饰、道具或背景"}；即使参考姿势图人物更清晰，也绝不能把该人物带入结果。
7a. 姿势参考图里人物穿的衣服完全不是参考：它的款式、颜色、面料、领口、挂脖或吊带结构、肩宽、袖窿、门襟、纽扣、下摆、长度、口袋和露肤范围，一律不得出现在输出里。输出的服装形状只来自人物底图和产品服装原图，参考图人物露出的肩、背、腰、腹等皮肤范围也不能当作输出的露肤范围，必须按产品服装的真实覆盖范围生成。参考图里的服装与产品款式相近时尤其要警惕被带偏。
8. 先建立姿势参考图的逐关节点映射，再生成：头顶、颈部、左右肩、左右肘、左右腕、左右手掌、胸口、腰部、骨盆、左右膝、左右踝和左右脚尖必须逐一对应；不得只模仿“大致姿态”。
9. 手部接触关系必须完全一致：参考图中哪只手接触胸口、肩部、腰部、髋部、腿部或衣物，输出中必须由同一侧手接触同一身体区域；参考图中下垂的手不得改成扶腰，扶腰的手不得改成下垂。
10. 输出前把结果与最后一张姿势参考图逐项叠加式核对。任一侧手臂状态、手掌接触点、躯干转向、骨盆角度、两腿开合或重心明显不同，均视为失败；禁止输出模型自行设计的替代姿势。

必须保持同一个模特、同一套产品服装、颜色、版型、长度、全部服装细节和正常人体比例；每次只输出一张独立图片。
服装材质与设计拥有与姿势同等的强制优先级：姿势变化后仍须保持已确认模特图中服装的面料材质、织法/针法、罗纹或纹理方向与密度、粗细、绒感、透视度、光泽和垂坠特征；保持渐变方向与过渡范围、色块边界与比例、拼接、包边、印花及特殊装饰布局。按新姿势重绘布料的自然透视、受力褶皱和真实遮挡，可见部位保留同款服装设计与正确的身体相对落点。
${referenceSide === "back"
  ? "【背面细节重点核对】本张展示服装背面：严禁出现正面才有的前腰抽绳、系带、门襟、拉链、纽扣或前袋；只保留产品背面视图的真实结构，无背面视图时保持同色同面料的简洁平整后片与平滑后腰头。"
  : "【扣子与小细节重点强化】新姿势下仍可见的扣子，其数量、位置、大小、颜色、形状、排列方式（单排/双排/明门襟/暗门襟）和门襟左右方向按同款服装对应部位。仍可见的口袋、条纹、印花、拼接、包边、车线都必须保留；若被肢体遮住或在画外，照新姿势自然处理。"}
${GARMENT_ONE_TO_ONE_RULE}
${GARMENT_NO_PHOTO_LIGHTING_RULE}
${GARMENT_SCALE_CONSISTENCY_RULE}
${GARMENT_PLACEMENT_ANCHOR_RULE}
商品类型：${productType}
${effectiveFocus?`页面景别设置：${shot}，用于服装展示重点；参考图里可见的肢体和裁切位置仍全部保留。`:`景别：完全以姿势参考图为准（页面默认的“${shot}”不代表必须露出头和脚；参考图是半身、大半身或局部特写时，输出必须是同样的景别）`}
${focusText?`${focusText}
`:""}${faceRule}
背景要求：${referenceScene ? sceneAnchor : background ? "严格保持已确认换装图背景" : "背景可自然调整，但不得影响姿势复刻"}
细节保护（以下文字可能含自动识别误差；不得覆盖已确认模特图的可见服装和本张姿势参考图）：${effectiveDetails}
${POSE_REFERENCE_FRAME_RULE}
最后再核对一遍姿势：独立检查左右臂和双腿是否分别符合最后一张姿势参考图，再核对手的接触点、躯干转向、骨盆与身体重心。腿部交叉、前后站位、支撑脚或迈步不同，哪怕手和道具正确，也不属于合格姿势。
输出前必须逐项核对：①人物身份是否与第一张完全一致；②是否错误复制了姿势参考图的人物；③脸部可见状态、五官、发型、肤色、体型和配饰是否保持；④只改变了姿势所必需的区域${evidence.length?"；⑤画面中露出的服装背面、侧面细节（口袋数量与形状、袋盖、腰头拼接、车线）是否与产品图对应视图逐项一致":""}。任一人物身份不一致${evidence.length?"或服装细节与模特图已确认服装不一致":""}均为失败，不得作为合格结果输出。
禁止更换模特、生成新模特、融合两个人物、改变脸部身份、改变服装设计或颜色、增删细节、修改参考姿势、拼图多宫格、文字水印边框、额外肢体或畸形、直接返回任一输入图。${PHOTOREAL_QUALITY_PROMPT}${QUALITY_SELF_CHECK_PROMPT}`}
