import test from "node:test";
import assert from "node:assert/strict";
import {canAutoAcceptPartialColorReference,colorReferenceReviewMessage,colorResultCount,colorSetIssue,duplicateColorNames,isColorSetComplete,mergeAnalyzedColorDetails,recolorColorName,recolorGenerationTrim,userSelectedMainColorPatch} from "../src/lib/color-sets";
import type {TargetColor} from "../src/lib/db";

const complete=(name:string):TargetColor=>({id:name,name,hex:"#111111",status:"confirmed",poseResults:["/1.jpg","/2.jpg","/3.jpg"]});

test("每款颜色必须命名并拥有三张已确认结果",()=>{
  assert.equal(isColorSetComplete(complete("黑色")),true);
  assert.equal(isColorSetComplete({...complete(""),name:""}),false);
  assert.equal(isColorSetComplete({...complete("白色"),poseResults:["/1.jpg","/2.jpg"]}),false);
  assert.equal(isColorSetComplete({...complete("卡其色"),status:"success"}),false);
});

test("重复结果不能凑成三张完整套图",()=>{
  const color={...complete("黑色"),poseResults:["/1.jpg","/1.jpg","/2.jpg"]};
  assert.equal(colorResultCount(color),2);
  assert.equal(colorSetIssue(color),"复色结果 2/3");
});

test("颜色名称忽略大小写检查重复",()=>{
  const colors=[complete("Black"),complete("black"),complete("White")];
  assert.deepEqual([...duplicateColorNames(colors)],["black"]);
  assert.equal(colorSetIssue(colors[0],duplicateColorNames(colors)),"名称重复");
});

test("色差板基础色可作为当前颜色的有效色值",()=>{
  const color={...complete("米杏色"),hex:undefined,baseHex:"#C8A06A",status:"success" as const};
  assert.equal(colorSetIssue(color),"等待确认");
});

test("人工取色整体替换当前色款：和旧主色同色的部位跟着换，本来就是另一种颜色的部位保持",()=>{
  const patch=userSelectedMainColorPatch(
    {colorMap:{mainBody:"#111111",刺绣:"#F4E9D3",下摆条纹:"#7A2E3A"}},
    {name:"墨绿色",baseHex:"#24543A",hex:"#234B36",colorAdjustment:{hue:-2,saturation:4,lightness:-1}},
  );
  assert.equal(patch.name,"墨绿色");
  assert.equal(patch.userConfirmedName,"墨绿色");
  assert.equal(patch.outputName,"墨绿色");
  assert.equal(patch.baseHex,"#24543A");
  assert.equal(patch.hex,"#234B36");
  assert.equal(patch.userConfirmedHex,"#234B36");
  assert.equal(patch.colorSelectionMode,"uniform_override");
  // 旧主色 #111111 是黑色；“下摆条纹”红色、“刺绣”奶油色本来就是另一种颜色，不跟着变。
  assert.deepEqual(patch.colorMap,{mainBody:"#234B36",刺绣:"#F4E9D3",下摆条纹:"#7A2E3A"});
  assert.deepEqual(patch.colorRegions,[]);
  assert.equal(patch.trimColorName,undefined);
  assert.equal(patch.trimHex,undefined);
  assert.equal(patch.isUniformColor,true);
  assert.equal(patch.uniformColorConfidence,1);
  assert.equal(patch.colorProfile?.primaryColor,"墨绿色");
  assert.equal(patch.colorProfile?.primaryHex,"#234B36");
  assert.deepEqual(patch.colorProfile?.secondaryColors,[]);
});

test("两张已确认姿势可以组成两张复色套装",()=>{
  const color:TargetColor={id:"two",name:"米白色",hex:"#EEE9DF",sourceCount:2,status:"confirmed",poseResults:["/1.jpg","/2.jpg"]};
  assert.equal(isColorSetComplete(color),true);
  assert.equal(colorSetIssue(color),"已完成");
});

test("复色输出名称包含主色与边饰颜色",()=>{
  assert.equal(recolorColorName({name:"黄褐卡其色",outputName:"黄褐卡其色黑色包边"}),"黄褐卡其色黑色包边");
  assert.equal(recolorColorName({name:"黄褐卡其色",trimColorName:"黑色",trimPart:"包边"}),"黄褐卡其色黑边");
  assert.equal(recolorColorName({name:"巧克力棕",trimColorName:"白色",trimPart:"包边"}),"巧克力棕白边");
  assert.equal(recolorColorName({name:"巧克力棕白边",trimColorName:"白色",trimPart:"包边"}),"巧克力棕白边");
  assert.equal(recolorColorName({name:"识别错误",trimColorName:"白色",outputName:"手动修改的黑边款"}),"手动修改的黑边款");
});

test("普通颜色款不把扣子颜色写进名称或复色参数",()=>{
  const color={name:"冷白色",outputName:"冷白色黑色扣子",trimColorName:"黑色",trimHex:"#101010",trimPart:"扣子"};
  assert.equal(recolorColorName(color),"冷白色");
  assert.deepEqual(recolorGenerationTrim(color),{trimColorName:"",trimHex:""});
});

test("手动输出名称中的黑边白边覆盖自动识别残留的边饰颜色",()=>{
  assert.deepEqual(recolorGenerationTrim({outputName:"深卡其色黑边",trimColorName:"白色",trimHex:"#F4F6F5",trimPart:"包边"}),{trimColorName:"黑色",trimHex:"#101010"});
  assert.deepEqual(recolorGenerationTrim({outputName:"巧克力棕白边",trimColorName:"黑色",trimHex:"#101010",trimPart:"包边"}),{trimColorName:"白色",trimHex:"#F4F6F5"});
  assert.deepEqual(recolorGenerationTrim({outputName:"雾蓝色",trimColorName:"黑色",trimHex:"#101010"}),{trimColorName:"",trimHex:""});
});

test("重复名称检查以用户手动输出名称为准",()=>{
  const colors=[
    {...complete("识别色一"),outputName:"黄褐卡其色黑边"},
    {...complete("识别色二"),outputName:"黄褐卡其色黑边"},
  ];
  assert.deepEqual([...duplicateColorNames(colors)],["黄褐卡其色黑边"]);
});

test("重新识别会把黑边白边写回已有色卡并保留生成结果",()=>{
  const existing=[
    {...complete("黄褐卡其色"),hex:"#A68D68"},
    {...complete("巧克力棕"),hex:"#58382D"},
  ];
  const result=mergeAnalyzedColorDetails(existing,[
    {name:"黄褐卡其色",hex:"#A88F69",trimColorName:"黑色",trimHex:"#101010",trimPart:"包边"},
    {name:"巧克力棕",hex:"#59392E",trimColorName:"白色",trimHex:"#F4F6F5",trimPart:"包边"},
  ]);
  assert.equal(recolorColorName(result.colors[0]),"黄褐卡其色黑边");
  assert.equal(recolorColorName(result.colors[1]),"巧克力棕白边");
  assert.equal(result.colors[0].name,"黄褐卡其色黑边");
  assert.equal(result.colors[1].name,"巧克力棕白边");
  assert.deepEqual(result.colors[0].poseResults,existing[0].poseResults);
  assert.equal(result.unmatched.length,0);
});

test("自动识别会写入每个颜色款的整件设计参考，人工框选优先保留",()=>{
  const automatic=mergeAnalyzedColorDetails(
    [{id:"khaki",name:"卡其色",hex:"#A68D68",status:"draft"}],
    [{name:"卡其色",hex:"#A88F69",cropImage:"/api/files/SKU/source/colors/auto.jpg",cropRegion:{x:0.1,y:0.1,width:0.3,height:0.7}}],
  );
  assert.equal(automatic.colors[0].cropImage,"/api/files/SKU/source/colors/auto.jpg");
  assert.equal(colorSetIssue(automatic.colors[0]),"复色结果 0/3");

  const manual=mergeAnalyzedColorDetails(
    [{id:"khaki",name:"卡其色",hex:"#A68D68",cropImage:"/api/files/SKU/source/colors/manual.jpg",cropRegion:{x:0.2,y:0.1,width:0.25,height:0.75},status:"ready"}],
    [{name:"卡其色",hex:"#A88F69",cropImage:"/api/files/SKU/source/colors/auto-new.jpg",cropRegion:{x:0,y:0,width:0.4,height:0.8}}],
  );
  assert.equal(manual.colors[0].cropImage,"/api/files/SKU/source/colors/manual.jpg");
});

test("自动识别默认写入同款结构，人工确认的结构规则不会被覆盖",()=>{
  const automatic=mergeAnalyzedColorDetails(
    [{id:"khaki",name:"卡其色",hex:"#A68D68",status:"ready"}],
    [{name:"卡其色",hex:"#A88F69",styleRelation:"same",structureMode:"same_style",structureDifferenceConfidence:0,structureDifferences:[]}],
  );
  assert.equal(automatic.colors[0].structureMode,"same_style");

  const manual=mergeAnalyzedColorDetails(
    [{id:"khaki",name:"卡其色",hex:"#A68D68",structureMode:"explicit_variant",styleRelation:"explicit_difference",structureDifferenceConfidence:1,structureDifferences:["包边宽度不同"],manualReviewConfirmed:true,status:"ready"}],
    [{name:"卡其色",hex:"#A88F69",styleRelation:"same",structureMode:"same_style",structureDifferenceConfidence:0,structureDifferences:[]}],
  );
  assert.equal(manual.colors[0].structureMode,"explicit_variant");
  assert.deepEqual(manual.colors[0].structureDifferences,["包边宽度不同"]);
});

test("高置信度普通同款的轻微挂拍遮挡无需逐款人工确认",()=>{
  assert.equal(canAutoAcceptPartialColorReference({
    cropImage:"/api/files/pink.jpg",
    designConfidence:0.842,
    occlusion:"partial",
    structureMode:"same_style",
    structureDifferences:[],
    colorRegions:[],
  }),true);
});

test("复杂配色、重度遮挡或低置信度仍必须人工确认",()=>{
  const base={cropImage:"/api/files/pink.jpg",designConfidence:0.9,occlusion:"partial" as const,structureMode:"same_style" as const,structureDifferences:[]};
  assert.equal(canAutoAcceptPartialColorReference({...base,colorRegions:[{part:"包边",colorName:"黑色",confidence:0.9}]}),false);
  assert.equal(canAutoAcceptPartialColorReference({...base,occlusion:"heavy"}),false);
  assert.equal(canAutoAcceptPartialColorReference({...base,designConfidence:0.7}),false);
});

test("没有辅色名称和色值的包边条纹残留标签不算复杂配色",()=>{
  assert.equal(canAutoAcceptPartialColorReference({
    cropImage:"/api/files/pink.jpg",
    designConfidence:0.842,
    occlusion:"partial",
    structureMode:"same_style",
    structureDifferences:[],
    trimPart:"包边",
    trimColorName:"",
    trimHex:"",
    colorRegions:[],
  }),true);
});

test("待确认提示会点名颜色款并显示具体原因",()=>{
  assert.equal(colorReferenceReviewMessage({
    name:"驼棕色",
    designReviewReason:"视觉判断与框内像素色差较大",
    designConfidence:0.794,
  }),"驼棕色：视觉判断与框内像素色差较大");
  assert.equal(colorReferenceReviewMessage({
    name:"纯黑色",
    designConfidence:0.882,
  }),"纯黑色：参考规则尚未人工确认");
});

import {unifyColorMapToMainColor,unifyRegionsToMainColor} from "../src/lib/color-sets";

test("酒红色条纹款：主色 #6A1022 时，条纹/领口/袖口/下摆的旧识别色 #8B2F3A 一起换成主色，白色条纹不变",()=>{
  const regions=[
    {part:"条纹1",colorName:"酒红色",hex:"#8B2F3A",confidence:0.95},
    {part:"条纹2",colorName:"白色",hex:"#F5F5F0",confidence:0.95},
    {part:"领口",colorName:"酒红色",hex:"#8B2F3A",confidence:0.95},
    {part:"袖口",colorName:"酒红色",hex:"#8B2F3A",confidence:0.9},
    {part:"下摆",colorName:"酒红色",hex:"#8B2F3A",confidence:0.9},
  ];
  const out=unifyRegionsToMainColor(regions,"酒红色","#6A1022","#6A1022");
  assert.deepEqual(out.map(r=>r.hex),["#6A1022","#F5F5F0","#6A1022","#6A1022","#6A1022"]);
  assert.deepEqual(out.map(r=>r.part),["条纹1","条纹2","领口","袖口","下摆"]);
  assert.equal(out[1].colorName,"白色","白色条纹保持原名");
  assert.deepEqual(new Set(out.filter(r=>r.colorName==="酒红色").map(r=>r.hex)),new Set(["#6A1022"]),"所有酒红色部位只剩一个色值");
  assert.deepEqual(unifyColorMapToMainColor({mainBody:"#6A1022","条纹1":"#8B2F3A","条纹2":"#F5F5F0","领口":"#8B2F3A"},"#6A1022","#6A1022"),{mainBody:"#6A1022","条纹1":"#6A1022","条纹2":"#F5F5F0","领口":"#6A1022"});
});

test("换成别的颜色（蓝色）时，原来的红色条纹部位全部跟着变蓝；黑色包边、扣子这类对比色不变",()=>{
  const regions=[
    {part:"条纹1",colorName:"酒红色",hex:"#8B2F3A",confidence:0.9},
    {part:"领口",colorName:"酒红色",hex:"#8B2F3A",confidence:0.9},
    {part:"包边",colorName:"黑色",hex:"#101010",confidence:0.9},
  ];
  const out=unifyRegionsToMainColor(regions,"藏青色","#1E2638","#8B2F3A");
  assert.deepEqual(out.map(r=>r.hex),["#1E2638","#1E2638","#101010"]);
  assert.equal(out[0].colorName,"藏青色");
  assert.equal(out[2].colorName,"黑色");
  const patch=userSelectedMainColorPatch({colorMap:{mainBody:"#8B2F3A"},colorRegions:regions,hex:"#8B2F3A"},{name:"藏青色",baseHex:"#1E2638",hex:"#1E2638",colorAdjustment:{hue:0,saturation:0,lightness:0}});
  assert.deepEqual(patch.colorRegions?.map(r=>r.hex),["#1E2638","#1E2638","#101010"]);
});

test("没有局部配色、色值无效时原样返回，不报错",()=>{
  assert.deepEqual(unifyRegionsToMainColor(undefined,"酒红色","#6A1022"),[]);
  const regions=[{part:"条纹",colorName:"红",hex:"#8B2F3A"}];
  assert.deepEqual(unifyRegionsToMainColor(regions,"酒红色","无效色值"),regions);
  assert.deepEqual(unifyColorMapToMainColor(undefined,"#6A1022"),{mainBody:"#6A1022"});
});

test("主色是灰色时，同样是灰色的领口/袖口/下摆跟着主色，白色条纹和黑色包边保持不变",()=>{
  const regions=[
    {part:"条纹1",colorName:"灰色",hex:"#5A5A5A"},{part:"条纹2",colorName:"白色",hex:"#F5F5F0"},
    {part:"领口",colorName:"灰色",hex:"#5A5A5A"},{part:"包边",colorName:"黑色",hex:"#101010"},
  ];
  const out=unifyRegionsToMainColor(regions,"中灰色","#898B94","#898B94");
  assert.deepEqual(out.map(r=>r.hex),["#898B94","#F5F5F0","#898B94","#101010"]);
});

test("主色是有彩色时，灰色部位不会被误当成同色而改掉",()=>{
  const regions=[{part:"条纹2",colorName:"灰色",hex:"#8A8A8A"},{part:"条纹1",colorName:"酒红色",hex:"#8B2F3A"}];
  assert.deepEqual(unifyRegionsToMainColor(regions,"酒红色","#6A1022").map(r=>r.hex),["#8A8A8A","#6A1022"]);
});
