import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {auditColorCount,familyFromHex,nameContradictsHex,suspectedMissingInRow} from "../src/lib/color-count-audit";
import {colorAnalysisSummary} from "../src/lib/color-analysis-summary";

const box=(x:number,w=0.14)=>({x,y:0.05,width:w,height:0.9});

test("名字与色值对得上才算数：粉色叫成米白色、白色叫成黑色都会被抓出来",()=>{
  const cases:Array<[string,string,boolean]>=[
    ["米白色","#EECFC9",true],["粉色","#EECFC9",false],["象牙白","#EEE8DD",false],["奶油白","#EEE5CE",false],
    ["冷白色","#F8FDF7",false],["冷白色","#EEEFEB",false],["驼色","#D2B298",false],["浅卡其色","#BAA288",false],
    ["雾霾蓝","#6690C2",false],["藕粉色","#E4949F",false],["砖红色","#9F5C50",false],["墨绿色","#11322C",false],
    ["白色","#1A1A1A",true],["黑色","#F5F5F0",true],["红色","#2E6BB5",true],["米白色","#2E6BB5",true],
    ["酒红色","#7A1F2B",false],["浅紫色","#C6B1D3",false],["灰蓝色","#8899AA",false],["中灰色","#7D7C83",false],
  ];
  for(const [name,hex,want] of cases)assert.equal(nameContradictsHex(name,hex),want,`${name} ${hex} 色系=${familyFromHex(hex)}`);
  assert.equal(nameContradictsHex("无法确认","#EECFC9"),false,"名字里没有颜色词时不判断");
});

test("一排陈列里相邻两件间距明显偏大，推断漏了一件",()=>{
  // OM350043 的真实位置：7 件里只识别出 6 件，第 5、6 件之间缺了一件（白色）
  const xs=[0.01,0.19,0.32,0.45,0.58,0.83].map(x=>({boundingBox:box(x,0.15)}));
  assert.equal(suspectedMissingInRow(xs),1);
  assert.equal(suspectedMissingInRow([0.01,0.19,0.32,0.45,0.58,0.71,0.83].map(x=>({boundingBox:box(x,0.15)}))),0,"7 件齐全不报");
  assert.equal(suspectedMissingInRow([{boundingBox:box(0.1)},{boundingBox:box(0.6)}]),0,"只有 2 件不推断");
  // 不在一排（纵向错开）不推断
  const stacked=[{boundingBox:{x:0.1,y:0,width:0.2,height:0.2}},{boundingBox:{x:0.1,y:0.4,width:0.2,height:0.2}},{boundingBox:{x:0.1,y:0.8,width:0.2,height:0.2}},{boundingBox:{x:0.7,y:0.4,width:0.2,height:0.2}}];
  assert.equal(suspectedMissingInRow(stacked),0);
});

test("件数自检：模型自己数的件数和列出的款数对不上要报；一致不报",()=>{
  const six=["#EEE8DD","#C5C4C4","#EECFC9","#EEE5CE","#11322C","#000000"].map((hex,i)=>({name:["象牙白","浅灰色","粉色","奶油白","墨绿色","纯黑色"][i],hex}));
  const missed=auditColorCount(7,six);
  assert.match(missed.countProblem||"",/图中数出 7 件，只识别出 6 件，漏了 1 件/);
  assert.ok(missed.retryHint);
  assert.equal(auditColorCount(6,six).countProblem,undefined);
  assert.equal(auditColorCount(6,six).retryHint,undefined);
  assert.match(auditColorCount(5,six).countProblem||"",/可能把同一件重复列入/);
  // 模型没数（旧返回格式）：只靠名字和位置核对
  assert.equal(auditColorCount(undefined,six).countProblem,undefined);
  const wrong=auditColorCount(6,six.map((x,i)=>i===2?{...x,name:"米白色"}:x));
  assert.deepEqual(wrong.nameMismatches,[2]);
  assert.match(wrong.retryHint||"",/第 3 款的名字与色值不符（米白色 #EECFC9）/);
});

test("OM350043 真实数据：漏一件 + 粉色被叫成米白色，两个问题都能发现",()=>{
  const items=[
    {name:"象牙白（2）",hex:"#EEE8DD",boundingBox:box(0.01,0.2)},{name:"浅灰色",hex:"#C5C4C4",boundingBox:box(0.19,0.15)},
    {name:"米白色（2）",hex:"#EECFC9",boundingBox:box(0.32,0.15)},{name:"奶油白",hex:"#EEE5CE",boundingBox:box(0.45,0.15)},
    {name:"墨绿色",hex:"#11322C",boundingBox:box(0.58,0.15)},{name:"纯黑色",hex:"#000000",boundingBox:box(0.83,0.16)},
  ];
  const audit=auditColorCount(undefined,items);
  assert.match(audit.countProblem||"",/可能漏了 1 件/);
  assert.deepEqual(audit.nameMismatches,[2]);
});

test("识别说明写明图中数出几件、识别出几款、是否重新识别过，且仍不含百分比",()=>{
  const bad=colorAnalysisSummary({source:"vision",total:6,located:6,needsReview:1,countCheck:{declared:7,problem:"图中数出 7 件，只识别出 6 件，漏了 1 件",retried:true}});
  assert.match(bad,/图中数出 7 件不同颜色的服装，识别出 6 款（件数对不上）/);
  assert.match(bad,/漏了 1 件/);
  assert.match(bad,/已自动重新识别一次，问题仍在/);
  const fixed=colorAnalysisSummary({source:"vision",total:7,located:7,needsReview:0,countCheck:{declared:7,retried:true}});
  assert.match(fixed,/识别出 7 款（件数一致）/);
  assert.match(fixed,/第一次识别有误，已自动重新识别并纠正/);
  assert.doesNotMatch(bad+fixed,/%|置信度/);
});

test("识别流程：先数件数再列色款、上限放宽到 12、自检重试只用文字识别、名字与色值冲突时以色值为准、旧缓存作废",()=>{
  const analysis=readFileSync(new URL("../src/lib/ai/color-analysis.ts",import.meta.url),"utf8");
  assert.match(analysis,/const MAX_COLORWAYS = 12;/);
  assert.match(analysis,/colors: z\.array\(colorItem\)\.min\(1\)\.max\(MAX_COLORWAYS\)/);
  assert.match(analysis,/先仔细数一遍：图里一共摆着\/挂着\/穿着几件不同颜色的服装/);
  assert.match(analysis,/colors 必须恰好列出这么多项|必须恰好列出/);
  assert.match(analysis,/粉色的衣服不能叫米白色/);
  assert.match(analysis,/auditColorCount\(parsed\.garmentCount, parsed\.colors\)/);
  assert.match(analysis,/if \(better\) \{/);
  assert.match(analysis,/nameContradictsHex\(item\.name,upper\)/);
  assert.match(analysis,/Boolean\(audit\.countProblem\)/);
  assert.match(readFileSync(new URL("../src/lib/color-analysis-cache.ts",import.meta.url),"utf8"),/color-analysis-v7-stripe-pixels/);
});
