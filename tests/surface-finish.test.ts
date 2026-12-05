import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {hasSpecialSurfaceFinish,surfaceFinishMaterialText,SURFACE_FINISH_PREFIX} from "../src/lib/surface-finish";
import {recolorPrompt} from "../src/lib/ai/prompts/recolor";

test("金箔/银色涂层牛仔写成“底布 + 涂层”，不再只剩一个纯色",()=>{
  const text=surfaceFinishMaterialText({surfaceFinish:"foil",baseColorName:"牛仔蓝",baseHex:"#4A6A8F",coatingColorName:"金色",coatingHex:"#C8A24A",coatingCoverage:"斑驳做旧覆盖全身",materialFeatures:"牛仔布/斜纹编织"});
  assert.equal(text,`${SURFACE_FINISH_PREFIX}烫金/烫银箔面；底布：牛仔蓝 #4A6A8F；涂层：金色 #C8A24A；覆盖方式：斑驳做旧覆盖全身。牛仔布/斜纹编织`);
  assert.equal(surfaceFinishMaterialText({surfaceFinish:"none",materialFeatures:"牛仔布"}),"牛仔布");
  assert.ok(hasSpecialSurfaceFinish(text));
});

test("只有涂层/箔面/金属感等表面工艺才算特殊面料；金属纽扣、轻微光泽不算",()=>{
  for(const yes of ["表面工艺：金属感涂层","银色涂层浅蓝牛仔","烫金","金属光泽面料","metallic denim","PU涂层"])assert.ok(hasSpecialSurfaceFinish(yes),yes);
  for(const no of ["牛仔布/斜纹编织/中等厚度/轻微光泽","金属纽扣两颗","金属五金件",""])assert.ok(!hasSpecialSurfaceFinish(no),no);
});

test("复色提示词：特殊表面工艺要一比一复刻底布色和涂层，普通面料不加这段",()=>{
  const coated=recolorPrompt("主体","金箔蓝牛仔","#8A8F7A",[],"保持口袋",false,undefined,undefined,[],"表面工艺：烫金/烫银箔面；底布：牛仔蓝；涂层：金色");
  assert.match(coated,/【特殊表面工艺 · 必须一比一复刻】/);
  assert.match(coated,/禁止把它画成一块均匀纯色、禁止去掉涂层只留底布/);
  const plain=recolorPrompt("主体","金箔蓝牛仔","#8A8F7A",[],"保持口袋",false,undefined,undefined,[],"牛仔布/斜纹编织/轻微光泽");
  assert.doesNotMatch(plain,/特殊表面工艺 · 必须一比一复刻/);
});

test("识别规则：涂层不是高光；涂层款不跑单色像素验收；识别缓存与服装细节识别都要重新识别",()=>{
  const analysis=readFileSync(new URL("../src/lib/ai/color-analysis.ts",import.meta.url),"utf8");
  assert.match(analysis,/【特殊表面工艺 · 必须单独识别】/);
  assert.match(analysis,/name 必须同时体现两者，例如“金箔蓝牛仔”/);
  assert.match(analysis,/isUniformColor=item\.isUniformColor&&!specialFinish/);
  const cache=readFileSync(new URL("../src/lib/color-analysis-cache.ts",import.meta.url),"utf8");
  assert.match(cache,/color-analysis-v7-stripe-pixels/);
  const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");
  assert.match(workflow,/!task\.specialSurfaceFinish/);
  const lock=readFileSync(new URL("../src/lib/ai/garment-detail-lock.ts",import.meta.url),"utf8");
  assert.match(lock,/不得把这类涂层写成“轻微光泽”“微光泽”或水洗效果/);
  const lockLib=readFileSync(new URL("../src/lib/garment-detail-lock.ts",import.meta.url),"utf8");
  assert.match(lockLib,/rules: GARMENT_DETAIL_RULES_VERSION/);
});

test("模特图或姿势参考图展示背面时用产品背面图；没有就先停下提示，不花钱生成",()=>{
  const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");
  assert.match(workflow,/const showsBack = modelAnalysis\.garmentSide === "back";/);
  assert.match(workflow,/if \(showsBack && !backImage\) throw new Error\(`换装已停止：\$\{MISSING_BACK_IMAGE_ERROR\}`\)/);
  assert.match(workflow,/generateFirstPass\(singleGarmentImage\)/);
  assert.match(workflow,/\(referenceShowsBack\(reference\) && poseBackImage\) \|\| tryonGarment!/);
  assert.match(workflow,/p\.tryonModelReferenceAnalysis\.version === "tryon-model-analysis-v2"/);
  const model=readFileSync(new URL("../src/lib/ai/tryon-model-reference.ts",import.meta.url),"utf8");
  assert.match(model,/garmentSide: z\.enum\(\["front", "back", "side", "unknown"\]\)/);
});

test("服装细节识别写清袋盖与腰头关系，记录主图是哪一面；主图是背面时直接当背面证据；识别文字与产品图冲突时照图",()=>{
  const lock=readFileSync(new URL("../src/lib/ai/garment-detail-lock.ts",import.meta.url),"utf8");
  assert.match(lock,/有没有袋盖\/翻盖、袋盖是否从腰头折下或压在腰头上/);
  assert.match(lock,/不能只写“矩形贴袋”/);
  assert.match(lock,/primaryView: parsed\.primaryView/);
  const lockLib=readFileSync(new URL("../src/lib/garment-detail-lock.ts",import.meta.url),"utf8");
  assert.match(lockLib,/rules-v7-visual-evidence-scope/);
  assert.match(lockLib,/与产品图实际画面不一致时，一律照产品图画面/);
  const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");
  assert.match(workflow,/lock\.primaryView === "back" \? garmentSource : confirmedSpec\.detailKeys\.includes\("productBackImage"\) \? confirmedBackGarmentImage\(p, garmentSource\)/);
});

test("吸色后一整个颜色信息统一：色卡输入框随数据刷新，微调板应用时色值没变不重新起名",()=>{
  const panel=readFileSync(new URL("../src/components/workbench/RecolorPanel.tsx",import.meta.url),"utf8");
  assert.match(panel,/key=\{`\$\{color\.id\}-name-\$\{color\.name\}-\$\{color\.userConfirmedName \|\| ""\}`\}/);
  assert.match(panel,/key=\{`\$\{color\.id\}-hex-\$\{color\.hex \|\| ""\}-\$\{color\.userConfirmedHex \|\| ""\}`\}/);
  assert.match(panel,/\(patch\.hex \|\| ""\)\.toUpperCase\(\) === \(active\.hex \|\| ""\)\.toUpperCase\(\)/);
  assert.match(panel,/name: sameColor\s*\? currentName/);
});

test("用户取色后名称、色值、色彩档案、颜色映射和输出名同时更新为同一个颜色",async()=>{
  const {userSelectedMainColorPatch}=await import("../src/lib/color-sets");
  const patch=userSelectedMainColorPatch({colorMap:{}},{name:"冷白色（2）",baseHex:"#ffffff",hex:"#ffffff",colorAdjustment:{hue:0,saturation:0,lightness:0}});
  assert.equal(patch.name,"冷白色（2）");
  assert.equal(patch.outputName,"冷白色（2）");
  assert.equal(patch.userConfirmedName,"冷白色（2）");
  assert.equal(patch.hex,"#FFFFFF");
  assert.equal(patch.userConfirmedHex,"#FFFFFF");
  assert.deepEqual(patch.colorMap,{mainBody:"#FFFFFF"});
  assert.equal(patch.colorProfile?.primaryColor,"冷白色（2）");
  assert.equal(patch.colorProfile?.primaryHex,"#FFFFFF");
});

test("吸色只替换主色：材质、设计细节、局部配色保留；旧的待确认原因和置信度失效；结构问题不被放行",async()=>{
  const {userSelectedMainColorPatch}=await import("../src/lib/color-sets");
  const sel={name:"冷白色",baseHex:"#EAF9FF",hex:"#EAF9FF",colorAdjustment:{hue:0,saturation:0,lightness:0}};
  const denim="牛仔面料；斜纹织法；中厚；轻微光泽";
  const old={colorMap:{mainBody:"#D4D0C8"},structureMode:"same_style" as const,materialFeatures:denim,designDetails:["腰部弧形翻盖口袋"],colorRegions:[{part:"口袋",colorName:"金色",hex:"#C9A861",confidence:0.8}],isUniformColor:false};
  const patch=userSelectedMainColorPatch(old,sel);
  assert.equal(patch.materialFeatures,denim,"没有特殊工艺的材质描述原样保留");
  assert.deepEqual(patch.designDetails,["腰部弧形翻盖口袋"]);
  assert.equal(patch.colorRegions?.length,1);
  assert.equal(patch.isUniformColor,false,"原来不是纯色款，吸色后也不能变成纯色款");
  assert.ok("designReviewReason" in patch&&patch.designReviewReason===undefined);
  assert.ok("designConfidence" in patch&&patch.designConfidence===undefined);
  assert.equal(patch.designNeedsReview,false);
  assert.equal(patch.hex,"#EAF9FF");
  assert.equal(patch.outputName,"冷白色");
  // 原来就是纯色款：仍按纯色处理
  assert.equal(userSelectedMainColorPatch({colorMap:{}},sel).isUniformColor,true);
  // 款式是“明确差异”却没填差异内容：这是结构问题，仍需人工确认
  assert.equal(userSelectedMainColorPatch({colorMap:{},structureMode:"explicit_variant",structureDifferences:[]},sel).designNeedsReview,true);
  assert.equal(userSelectedMainColorPatch({colorMap:{},structureMode:"explicit_variant",structureDifferences:["袖口不同"]},sel).designNeedsReview,false);
  const panel=readFileSync(new URL("../src/components/workbench/RecolorPanel.tsx",import.meta.url),"utf8");
  assert.match(panel,/if \(changed\) setAnalysisNotice\(""\);/);
});

test("金箔涂层款吸色：底布换成新颜色，涂层颜色、覆盖方式、织法厚薄保留，仍是特殊工艺款",async()=>{
  const {rewriteSurfaceFinishBaseColor,hasSpecialSurfaceFinish}=await import("../src/lib/surface-finish");
  const {userSelectedMainColorPatch}=await import("../src/lib/color-sets");
  const foil="表面工艺：烫金/烫银箔面；底布：浅蓝色 #A5C7DC；涂层：金色 #C9A861；覆盖方式：斑驳做旧覆盖全身。牛仔面料；斜纹织法；中厚";
  const out=rewriteSurfaceFinishBaseColor(foil,"粉色","#e4949f")!;
  assert.match(out,/底布：粉色 #E4949F/);
  assert.match(out,/涂层：金色 #C9A861；覆盖方式：斑驳做旧覆盖全身/);
  assert.match(out,/牛仔面料；斜纹织法；中厚/);
  assert.doesNotMatch(out,/A5C7DC/);
  assert.equal(hasSpecialSurfaceFinish(out),true);
  // 没有“底布”段时补上；没有特殊工艺的描述原样返回
  assert.match(rewriteSurfaceFinishBaseColor("表面工艺：烫金/烫银箔面；涂层：金色","粉色","#E4949F")!,/表面工艺：烫金\/烫银箔面；底布：粉色 #E4949F；涂层：金色/);
  assert.equal(rewriteSurfaceFinishBaseColor("牛仔面料；斜纹织法","粉色","#E4949F"),"牛仔面料；斜纹织法");
  assert.equal(rewriteSurfaceFinishBaseColor(undefined,"粉色","#E4949F"),undefined);
  const patch=userSelectedMainColorPatch({colorMap:{},materialFeatures:foil,isUniformColor:false},{name:"粉色",baseHex:"#E4949F",hex:"#E4949F",colorAdjustment:{hue:0,saturation:0,lightness:0}});
  assert.equal(hasSpecialSurfaceFinish(patch.materialFeatures),true);
  assert.equal(patch.isUniformColor,false);
});

test("统一单色模式不再丢掉金箔款的参考图，普通款仍不带参考图",async()=>{
  const {resolveRecolorReferenceEvidence}=await import("../src/lib/recolor-reference-source");
  const base={id:"c",name:"粉色",hex:"#E4949F",baseHex:"#E4949F",userConfirmedName:"粉色",userConfirmedHex:"#E4949F",colorSelectionMode:"uniform_override" as const,cropImage:"/api/files/S/source/colors/c.jpg",status:"ready" as const};
  const foil=resolveRecolorReferenceEvidence({...base,materialFeatures:"表面工艺：烫金/烫银箔面；底布：粉色 #E4949F；涂层：金色 #C9A861"} as never);
  assert.deepEqual(foil.images,["/api/files/S/source/colors/c.jpg"]);
  assert.equal(foil.promptHex,"#E4949F");
  assert.equal(foil.mainColorAuthority,"selected");
  assert.match(foil.materialFeatures,/表面工艺：烫金/);
  const plain=resolveRecolorReferenceEvidence({...base,materialFeatures:"牛仔面料；斜纹织法"} as never);
  assert.deepEqual(plain.images,[]);
  assert.equal(plain.materialFeatures,"牛仔面料；斜纹织法");
});
