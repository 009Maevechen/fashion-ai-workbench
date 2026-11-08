import test from "node:test";
import assert from "node:assert/strict";
import type {TargetColor} from "../src/lib/db";
import {colorwaySwatchHex,mergeSharedBaseColors,stripeColorPatch,stripeVariantName,updateSharedStripeBase} from "../src/lib/color-shared-base";
import {duplicateColorNames,recolorColorName,userSelectedMainColorPatch} from "../src/lib/color-sets";
import {resolveRecolorReferenceEvidence} from "../src/lib/recolor-reference-source";

const stripes=[
  ["黑色","#1A1A1A","#DAD6CC"],
  ["深蓝色","#1C3A5C","#D3D3CF"],
  ["墨绿色","#2C4A3A","#D3D3CF"],
  ["酒红色","#8B2E3C","#CFCFCB"],
  ["宝蓝色","#2F5A9E","#FEFEFE"],
];
const bases=mergeSharedBaseColors(stripes.map(([, ,hex],index)=>({id:String(index),name:"奶白色",hex})));
const cards:TargetColor[]=stripes.map(([name,hex],index)=>({
  id:String(index),name:"奶白色",hex:bases[index].hex,baseHex:bases[index].hex,
  outputName:`奶白色${name}条纹1-胸部`,status:"ready",trimPart:"条纹",trimColorName:name,trimHex:hex,
  sharedBase:{...bases[index],acceptedByStripe:true},
  cropImage:`/api/files/SKU/source/color-${index}.jpg`,
  colorRegions:[
    {part:"条纹1-胸部",colorName:name,hex,confidence:.95},
    {part:"条纹2-袖子",colorName:name,hex,confidence:.9},
    {part:"拉链",colorName:"银色",hex:"#C0C0C0",confidence:.8},
  ],
}));

test("同底色五款按真实条纹色命名，旧款名去掉部位编号且无需重新识别",()=>{
  assert.deepEqual(cards.map(recolorColorName),["黑色条纹","深蓝色条纹","墨绿色条纹","酒红色条纹","宝蓝色条纹"]);
  assert.equal(duplicateColorNames(cards).size,0);
  assert.ok(cards.every(card=>card.name==="奶白色"));
  assert.equal(new Set(cards.map(card=>card.hex)).size,1);
});

test("各款复色共用底色，只把自己的条纹色映射到条纹区域",()=>{
  cards.forEach((card,index)=>{
    const evidence=resolveRecolorReferenceEvidence(card);
    assert.equal(evidence.promptColorName,"奶白色");
    assert.equal(evidence.promptHex,"#D3D3CF");
    assert.equal(evidence.colorMap.mainBody,"#D3D3CF");
    assert.equal(evidence.colorMap["条纹1-胸部"],stripes[index][1]);
    assert.equal(evidence.colorMap["条纹2-袖子"],stripes[index][1]);
    assert.match(evidence.designDetails.join("\n"),/只描述条纹颜色，绝不能将整件衣身染成条纹色/);
    assert.match(evidence.designDetails.join("\n"),/位置、数量、宽度和间距保持不变/);
  });
});

test("多色条纹按各自颜色命名，五金、未知色不冒充条纹色",()=>{
  assert.equal(stripeVariantName({...cards[0],colorRegions:[...cards[0].colorRegions!,{part:"条纹3",colorName:"酒红色",hex:"#8B2E3C",confidence:.9}]}),"黑色、酒红色条纹");
  assert.equal(stripeVariantName({colorRegions:[{part:"拉链",colorName:"银色",hex:"#C0C0C0",confidence:1}]}),undefined);
  assert.equal(stripeVariantName({colorRegions:[{part:"条纹1",colorName:"待人工确认",confidence:.3}]}),undefined);
  assert.equal(recolorColorName({...cards[0],outputName:"经典海军款"}),"经典海军款");
});

test("人工改为单色与独立新参考图仍遵循各自的颜色依据",()=>{
  const patch=userSelectedMainColorPatch(cards[0],{name:"酒红色",hex:"#8B2E3C"});
  const selected={...cards[0],...patch};
  assert.equal(recolorColorName(selected),"酒红色");
  assert.equal(resolveRecolorReferenceEvidence(selected).promptHex,"#8B2E3C");
  assert.equal(resolveRecolorReferenceEvidence(selected).designDetails.some(detail=>detail.includes("同底色条纹款")),false);
  const independent=resolveRecolorReferenceEvidence({...cards[0],referenceImages:[{id:"new",path:"/api/files/SKU/source/new.jpg",isPrimary:true,uploadedAt:"2026-11-07"} as NonNullable<TargetColor["referenceImages"]>[number]]});
  assert.equal(independent.mode,"independent");
  assert.equal(independent.designDetails.some(detail=>detail.includes("同底色条纹款")),false);
});

test("修改共同底色会同步五款，保留各款条纹色、名称与已保存结果",()=>{
  const source=cards.map((card,index)=>({...card,
    colorMap:{mainBody:card.hex!,"条纹1-胸部":card.trimHex!,拉链:"#C0C0C0"},
    poseResults:index===0?["/api/files/SKU/recolor/old.jpg"]:undefined,
  }));
  const unrelated:TargetColor={id:"other",name:"纯黑色",hex:"#111111",status:"ready"};
  const result=updateSharedStripeBase([...source,unrelated],cards[1].id,{name:"米白色",hex:"#EFE8DB",baseHex:"#EFE8DB"})!;
  assert.equal(result.changed,true);assert.equal(result.stale,true);
  result.colors.slice(0,5).forEach((card,index)=>{
    assert.equal(card.name,"米白色");assert.equal(card.hex,"#EFE8DB");assert.equal(card.sharedBase?.hex,"#EFE8DB");
    assert.equal(card.colorSelectionMode,"reference_regions");
    assert.deepEqual(card.colorRegions,source[index].colorRegions);
    assert.equal(card.trimHex,source[index].trimHex);
    assert.equal(recolorColorName(card),recolorColorName(source[index]));
    const evidence=resolveRecolorReferenceEvidence(card);
    assert.equal(evidence.promptHex,"#EFE8DB");
    assert.equal(evidence.colorMap.mainBody,"#EFE8DB");
    assert.equal(evidence.colorMap["条纹1-胸部"],source[index].trimHex);
    assert.equal(evidence.colorMap.拉链,"#C0C0C0");
    assert.ok(evidence.designDetails.some(detail=>detail.includes("同底色条纹款")));
  });
  assert.equal(result.colors[5],unrelated);
  assert.equal(result.colors[0].status,"stale");
  assert.deepEqual(result.colors[0].poseResults,source[0].poseResults);
});

test("反复调整共同底色仍不改条纹，自定义款名不被覆盖",()=>{
  const source=cards.map((card,index)=>index===0?{...card,outputName:"经典海军款"}:card);
  const first=updateSharedStripeBase(source,source[0].id,{name:"米白色",hex:"#EFE8DB"})!;
  const second=updateSharedStripeBase(first.colors,source[2].id,{name:"奶白色",hex:"#D3D3CF"})!;
  assert.equal(second.colors[0].outputName,"经典海军款");
  assert.deepEqual(second.colors.map(card=>card.trimHex),source.map(card=>card.trimHex));
  assert.ok(second.colors.every(card=>card.hex==="#D3D3CF"));
  const same=updateSharedStripeBase(second.colors,source[0].id,{name:"奶白色",hex:"#D3D3CF"})!;
  assert.equal(same.changed,false);assert.equal(same.stale,false);
  assert.throws(()=>updateSharedStripeBase(cards,cards[0].id,{name:"白色",hex:"bad"}),/HEX/);
  assert.equal(updateSharedStripeBase([{...cards[0],sharedBase:undefined}],cards[0].id,{name:"白色",hex:"#FFFFFF"}),undefined);
});

test("五个色块显示各自条纹色，普通款继续显示主色",()=>{
  assert.deepEqual(cards.map(colorwaySwatchHex),stripes.map(([,hex])=>hex));
  assert.equal(colorwaySwatchHex({name:"白色",hex:"#FFFFFF"}),"#FFFFFF");
  assert.equal(colorwaySwatchHex({...cards[1],trimHex:undefined}),"#1C3A5C");
});

test("点击色块改色只更新当前款条纹，底色和其他款不变，生成映射使用新条纹色",()=>{
  const source={...cards[0],poseResults:["/api/files/SKU/recolor/saved.jpg"],
    colorMap:{mainBody:"#D3D3CF","条纹1-胸部":"#1A1A1A",拉链:"#C0C0C0"}};
  const patch=stripeColorPatch(source,{name:"棕色",hex:"#70452F",baseHex:"#805030",colorAdjustment:{hue:0,saturation:0,lightness:-5}});
  const updated={...source,...patch};
  assert.equal(updated.hex,source.hex);assert.equal(updated.name,source.name);
  assert.deepEqual(updated.sharedBase,source.sharedBase);
  assert.deepEqual(updated.poseResults,source.poseResults);assert.equal(updated.status,"stale");
  assert.equal(updated.colorMap?.mainBody,"#D3D3CF");assert.equal(updated.colorMap?.拉链,"#C0C0C0");
  assert.equal(updated.colorRegions?.find(region=>region.part==="拉链")?.hex,"#C0C0C0");
  assert.equal(colorwaySwatchHex(updated),"#70452F");assert.equal(recolorColorName(updated),"棕色条纹");
  assert.equal(updated.stripeBaseHex,"#805030");assert.equal(updated.stripeColorAdjustment?.lightness,-5);
  const evidence=resolveRecolorReferenceEvidence(updated);
  assert.equal(evidence.promptHex,"#D3D3CF");assert.equal(evidence.colorMap["条纹1-胸部"],"#70452F");
  assert.equal(colorwaySwatchHex(cards[1]),"#1C3A5C");
});

test("独立参考图的条纹微调保留主体色、分析签名和五金档案",()=>{
  const source={...cards[0],referenceAnalysisSignature:"signature",colorProfile:{primaryColor:"奶白色",primaryHex:"#D3D3CF",trimColors:[{part:"胸部条纹",colorName:"黑色",hex:"#1A1A1A"}],buttonColors:[{part:"拉链",colorName:"银色",hex:"#C0C0C0"}]}};
  const updated={...source,...stripeColorPatch(source,{name:"酒红色",hex:"#8B2E3C"})};
  assert.equal(updated.colorProfile?.primaryHex,"#D3D3CF");
  assert.equal(updated.colorProfile?.trimColors?.[0].hex,"#8B2E3C");
  assert.equal(updated.colorProfile?.buttonColors?.[0].hex,"#C0C0C0");
  assert.equal(updated.referenceAnalysisSignature,"signature");
});
