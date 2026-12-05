import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {POSE_PROMPT_VERSION,poseInputImages,posePrompt,type PoseGarmentEvidence} from "../src/lib/ai/prompts/pose";

const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");

test("姿势多图输入始终把人物底图放在第一位、姿势参考图放在最后",()=>{
  assert.deepEqual(poseInputImages("model","pose","garment"),["model","garment","pose"]);
  assert.deepEqual(poseInputImages("model","pose"),["model","pose"]);
  const evidence:PoseGarmentEvidence[]=[
    {image:"crop",role:"primary",label:"单件"},
    {image:"full",role:"product_full",label:"完整产品图"},
    {image:"board",role:"detail",label:"细节板"},
  ];
  assert.deepEqual(poseInputImages("model","pose",evidence),["model","crop","full","board","pose"]);
});

test("正式姿势任务同时上传服装证据图，避免背面细节被编造",()=>{
  assert.match(workflow,/: poseInputImages\(v\.sourceImage, reference, garmentEvidence\)/);
  assert.match(workflow,/resolvePoseGarmentEvidence\(p, choice\.type\)/);
  // 细节锁仍然交给提示词；有咒语时是为咒语调整过的副本，没有咒语时就是项目里的原锁。
  assert.match(workflow,/poseLock \? buildGarmentDetailProtectedDetails\(poseLock\)/);
  assert.match(workflow,/poseLock = garmentLock \? lockForCorrection\(garmentLock, poseCorrectionActions\)/);
});

test("完整产品图只提供结构证据，背面口袋必须照产品图复刻",()=>{
  const prompt=posePrompt("背面站立","裤装","全身",false,true,"保持裤长",[
    {image:"crop",role:"primary",label:"已框选的本款单件服装"},
    {image:"full",role:"product_full",label:"完整产品图，含背面与侧面视图"},
  ]);
  assert.match(prompt,/第2张“产品服装原图（已框选的本款单件服装）”/);
  assert.match(prompt,/第3张“完整产品参考图（完整产品图，含背面与侧面视图）”/);
  assert.match(prompt,/拼图中其他颜色款只提供结构证据，绝不提供颜色/);
  assert.match(prompt,/禁止把产品图中的袋盖口袋画成普通贴袋/);
  assert.match(prompt,/颜色只以人物底图中已确认的服装固有色为准/);
  assert.match(prompt,/⑤画面中露出的服装背面、侧面细节/);
  assert.match(prompt,/最后一张“姿势参考图”/);
  const withoutEvidence=posePrompt("背面站立","裤装","全身",false,true,"保持裤长");
  assert.doesNotMatch(withoutEvidence,/背面与侧面细节 · 必须照产品图复刻/);
});

test("拼图里有多件服装时，姿势只以框选的那一件为准",()=>{
  const prompt=posePrompt("背面站立","裤装","全身",false,true,"保持裤长",[
    {image:"crop",role:"primary",label:"已框选的本款单件服装"},
    {image:"full",role:"product_full",label:"完整产品图，含背面与侧面视图"},
  ]);
  assert.match(prompt,/【只认框选的那一件】/);
  assert.match(prompt,/不得把另一件的口袋、拼接、水洗、反光或图案带进输出/);
  assert.match(prompt,/两者冲突一律以已框选的那一件为准/);
});

test("每张姿势按露出的朝向和部位找对应框选图，整体服装三张一致",()=>{
  const prompt=posePrompt("背面站立","裤装","全身",false,true,"保持裤长",[
    {image:"crop",role:"primary",label:"已框选的本款单件服装"},
    {image:"pocket",role:"detail",label:"口袋特写"},
  ]);
  assert.match(prompt,/【按姿势露出的部位对应框选图 · 整体服装三张一致】/);
  assert.match(prompt,/露出背面就用背面框选图/);
  assert.match(prompt,/露出侧面就用侧面框选图/);
  assert.match(prompt,/三种姿势是同一件服装/);
  const withoutEvidence=posePrompt("背面站立","裤装","全身",false,true,"保持裤长");
  assert.doesNotMatch(withoutEvidence,/按姿势露出的部位对应框选图/);
});

test("姿势质感以服装证据为准，涂层面料每一张都要保留涂层",()=>{
  const evidence=[{image:"crop",role:"primary" as const,label:"已框选的本款单件服装"}];
  const plain=posePrompt("自然站立","裤装","全身",false,true,"保持裤长",evidence);
  assert.match(plain,/【表面质感以服装证据图为准 · 三张一致】/);
  assert.match(plain,/姿势参考图里人物穿的衣服质感.*绝不能带进输出/);
  assert.doesNotMatch(plain,/【特殊表面工艺 · 每一张姿势都必须一比一复刻】/);
  const byText=posePrompt("自然站立","裤装","全身",false,true,"面料光泽：表面工艺：金属感涂层；底布：浅蓝",evidence);
  assert.match(byText,/【特殊表面工艺 · 每一张姿势都必须一比一复刻】/);
  assert.match(byText,/禁止去掉涂层只留底布/);
  const byFlag=posePrompt("自然站立","裤装","全身",false,true,"保持裤长",evidence,"","unknown",true);
  assert.match(byFlag,/【特殊表面工艺 · 每一张姿势都必须一比一复刻】/);
});

test("三种姿势生成前先保证细节锁是最新的，涂层才进得了提示词",()=>{
  assert.match(workflow,/async function ensurePoseGarmentLock\(/);
  assert.match(workflow,/await analyzeGarmentDesign\(project, primaryImage\)/);
  assert.match(workflow,/const garmentLock = await ensurePoseGarmentLock\(/);
  assert.match(workflow,/poseLock = garmentLock \? lockForCorrection\(garmentLock, poseCorrectionActions\)/);
  const start=workflow.indexOf("export async function executePose(");
  const body=workflow.slice(start,workflow.indexOf("export async function executeRecolor("));
  assert.doesNotMatch(body,/p\.garmentDetailLock/);
  assert.ok(
    body.indexOf("ensurePoseGarmentLock(")<body.indexOf("poseLock = garmentLock"),
    "必须先识别细节锁，再用它生成保护文字",
  );
});

test("姿势设置只保存用户可编辑要求，不回写合成后的内部 prompt",()=>{
  assert.match(workflow,/detailRequirements: editableDetails/);
  assert.doesNotMatch(workflow,/detailRequirements: protectedDetails/);
});

test("姿势生成使用严格参考模板且姿势参考图优先于文字",()=>{
  const prompt=posePrompt("自然站立","上衣","全身",false,true,"保持衣长");
  assert.equal(POSE_PROMPT_VERSION,"pose-v23-reference-scene");
  assert.match(prompt,/不要把分腿承重、前后脚错步和交叉迈步都画成双腿笔直并排/);
  assert.match(prompt,/从产品图中框出的单人视图/);
  assert.match(prompt,/最后一张“姿势参考图”/);
  assert.match(prompt,/姿势、景别、裁切、构图和相机机位全部以姿势参考图为准/);
  assert.match(prompt,/不得左右镜像/);
  assert.match(prompt,/严格复制左右手臂、肘部、手腕和手掌/);
  assert.match(prompt,/严格复制骨盆方向、左右腿位置、膝盖和脚踝角度/);
  assert.match(prompt,/页面设置、人物底图原构图或模型默认构图与姿势参考图有冲突/);
  assert.match(prompt,/服装材质与设计拥有与姿势同等的强制优先级/);
  assert.match(prompt,/织法\/针法、罗纹或纹理方向与密度/);
  assert.match(prompt,/渐变方向与过渡范围、色块边界与比例/);
  assert.match(prompt,/逐关节点映射/);
  assert.match(prompt,/手部接触关系必须完全一致/);
  assert.match(prompt,/禁止输出模型自行设计的替代姿势/);
  assert.match(prompt,/服装固有色绝对锁定/);
  assert.match(prompt,/主体色相、饱和度、明度/);
  assert.match(prompt,/姿势参考图、背景色、模特肤色和模型自动白平衡都不得污染/);
  assert.match(prompt,/只允许同一现场光线在褶皱上形成自然高光和阴影/);
});

test("有当前参考图的人工动作说明时，不再把冲突的自动姿势文字发送给生图", () => {
  const prompt = posePrompt("双腿并排站立", "裤装", "全身", false, true, "", false, "", "front", false,
    "画面右侧起腿向画面左下斜跨，挡住后腿，前脚近下缘。");
  assert.match(prompt, /画面右侧起腿向画面左下斜跨，挡住后腿/);
  assert.doesNotMatch(prompt, /双腿并排站立/);
  assert.match(prompt, /不能覆盖参考图画面/);
});

test("三种姿势严格按照姿势参考图的景别、构图与镜头生成",()=>{
  const prompt=posePrompt("自然站立","上衣","全身",false,true,"保持衣长");
  assert.match(prompt,/姿势、景别与镜头最高优先级规则/);
  assert.match(prompt,/人物占画面比例与居中位置/);
  assert.match(prompt,/相机距离、相机高度、俯拍\/平拍\/仰拍角度、左右机位/);
  assert.match(prompt,/原姿势、原人物大小、原裁切和原机位都不得覆盖姿势参考图/);
  assert.match(prompt,/姿势、景别、裁切、构图和相机机位全部以姿势参考图为准/);
  assert.match(prompt,/背景内容仍以人物底图为准/);
});

test("姿势生成支持侧重上半身或下半身重点展示",()=>{
  const upper=posePrompt("自然站立","上衣","全身",false,true,"保持衣长",false,"upper");
  assert.match(upper,/只把上半身服装细节作为展示与质检重点/);
  assert.match(upper,/领口、肩线、袖型、袖口、前襟、纽扣、胸前图案/);
  const lower=posePrompt("自然站立","裤装","全身",false,true,"保持衣长",false,"lower");
  assert.match(lower,/只把下半身服装细节作为展示与质检重点/);
  assert.match(lower,/突出腰头、裤型或裙型、下摆、裤脚与下半身细节/);
  const none=posePrompt("自然站立","上衣","全身",false,true,"保持衣长");
  assert.doesNotMatch(none,/侧重展示/);
});

test("上半身设置突出上身细节，同时保留参考图可见腿部与取景",()=>{
  const upper=posePrompt("自然站立","上衣","上半身",false,true,"保持衣长");
  assert.match(upper,/页面景别设置：上半身，用于服装展示重点/);
  assert.match(upper,/下摆、裤装、裙摆、裤脚不作为重点展示或细节核对对象/);
  assert.match(upper,/禁止为展示下半身而拉远镜头/);
  assert.match(upper,/参考图里可见的肢体和裁切位置仍全部保留/);
  assert.doesNotMatch(upper,/必须以肩部至腰线上方构图/);
  assert.doesNotMatch(upper,/全流程服装完整性最高优先规则/);
});

test("姿势生成以已确认模特服装为可见外观依据，产品图补充未展示部位",()=>{
  const prompt=posePrompt("自然站立","上衣","全身",false,true,"保持衣长",true);
  assert.match(prompt,/产品服装原图/);
  assert.match(prompt,/人物底图已确认的可见服装外观优先/);
  assert.match(prompt,/服装设计最高优先级规则/);
  assert.match(prompt,/绝对不允许因为参考姿势图而忽略、弱化、替换或改变产品服装原图的服装设计/);
  assert.match(prompt,/在三种姿势下都必须与已确认模特图严格一致/);
});

test("姿势生成以已确认换装图为人物底图并禁止复制姿势参考人物",()=>{
  const prompt=posePrompt("右手扶腰","上衣","半身",true,true,"保持衣长",true);
  assert.match(prompt,/第一张“已确认换装图 \/ 人物底图”/);
  assert.match(prompt,/本次编辑的唯一底图/);
  assert.match(prompt,/输出必须仍能明确识别为第一张里的同一个真人/);
  assert.match(prompt,/禁止借用、融合或复制姿势参考图中的人物/);
  assert.match(prompt,/若无法同时保持原模特身份与目标姿势，宁可判定失败/);
});

test("默认景别下取景和裁切只跟随姿势参考图，不再被“保留整件服装、缩小人物”的规则拉成全身",()=>{
  const prompt=posePrompt("右手提包倚靠","半身裙","全身",false,true,"保持裙长",[
    {image:"crop",role:"primary",label:"已框选的本款单件服装"},
    {image:"full",role:"product_full",label:"完整产品图，含背面与侧面视图"},
  ]);
  assert.doesNotMatch(prompt,/全流程服装完整性最高优先规则/);
  assert.doesNotMatch(prompt,/只能等比例缩放整张画面并扩展外围背景/);
  assert.doesNotMatch(prompt,/必须轻微调整取景或人物位置/);
  assert.match(prompt,/取景规则 · 姿势参考图唯一说了算/);
  assert.match(prompt,/不得为保留整件服装而拉远镜头/);
  assert.match(prompt,/参考图里看不到的头顶、脸、脚、鞋，输出里也不得出现/);
  assert.match(prompt,/页面默认的“全身”不代表必须露出头和脚/);
  assert.match(prompt,/拼图里每一格的人物姿势、景别、裁切和多格排版都不得出现在输出里/);
});

test("下半身设置不强制裁掉参考图内的上身动作",()=>{
  const lower=posePrompt("自然站立","半身裙","下半身",false,true,"保持裙长");
  assert.match(lower,/页面景别设置：下半身，用于服装展示重点/);
  assert.match(lower,/上半身仍照参考图复刻可见动作/);
  assert.doesNotMatch(lower,/必须以腰线以下构图/);
});

test("姿势识别文字可能有误时，景别、裁切、头脚是否入画和手臂位置一律照参考图画面",()=>{
  const prompt=posePrompt("景别与镜头：全身景别，从头顶到脚踝完整入画","半身裙","全身",false,true,"保持裙长");
  assert.match(prompt,/由识别模型写出，可能有误/);
  assert.match(prompt,/包括景别、裁切位置、头和脚是否在画面内、手臂和双腿位置在内，一律以本张参考图实际画面为准/);
});

test("本张交叉腿与支撑脚证据先于服装说明，道具不能代替完整人体动作",()=>{
  const action="右手握杯、左腕垂下；左腿在前交叉，右脚在后承重，左脚脚尖点地。";
  const prompt=posePrompt(action,"裤装","上半身",false,true,"保留原款裤长",true);
  assert.ok(prompt.indexOf(action)>0 && prompt.indexOf(action)<prompt.indexOf("输入图职责"));
  assert.equal(prompt.lastIndexOf(action),prompt.indexOf(action));
  assert.match(prompt,/分清哪条腿在前或遮挡另一条、哪只脚领先或在后、哪只脚承重及落点/);
  assert.match(prompt,/只改变手和上身，都不能代替双腿和重心的变化/);
  assert.match(prompt,/按参考图移动可见肢体及人物在画面内的位置/);
  assert.match(prompt,/关节位置和站立、坐姿等状态全部跟随参考图/);
  assert.match(prompt,/腿部交叉、前后站位、支撑脚或迈步不同，哪怕手和道具正确/);
  assert.match(prompt,/保持参考图的人体朝向和可见动作/);
  assert.doesNotMatch(prompt,/自然背对镜头或由原有构图自然遮挡脸部/);
  assert.doesNotMatch(prompt,/不得增加、删除或移动肢体|服装固有色、景别、场景/);
});

test("姿势识别规则：裁切边界按真实看到的身体部位写，看不到头脚时不得写全身；旧识别结果要重新识别",()=>{
  const analysis=readFileSync(new URL("../src/lib/ai/pose-reference-analysis.ts",import.meta.url),"utf8");
  assert.match(analysis,/头顶和双脚都完整可见时才算全身/);
  assert.match(analysis,/不得写“到脚踝完整入画”/);
  assert.match(analysis,/framingDescription 第一句必须是“上边缘在……，下边缘在……”/);
  assert.match(analysis,/analysisVersion: POSE_ANALYSIS_VERSION/);
  const panel=readFileSync(new URL("../src/components/workbench/PosePanel.tsx",import.meta.url),"utf8");
  assert.match(panel,/analysis\.analysisVersion === POSE_ANALYSIS_VERSION/);
});

test("手动从产品图框选单人只保存到对应姿势槽，沿用上传区锁定",()=>{
  const panel=readFileSync(new URL("../src/components/workbench/PosePanel.tsx",import.meta.url),"utf8");
  const save=panel.slice(panel.indexOf("async function saveProductPoseCrop"),panel.indexOf("async function setReferenceLock"));
  assert.match(panel,/disabled=\{busy \|\| locked\}[\s\S]*?setProductPoseCrop\(\{ index, source: productPoseSources\[0\] \}\)/);
  assert.match(panel,/只框住一位真人，保留原图中可见的手臂、双腿和脚/);
  assert.match(save,/pose-references\/crop`[\s\S]*poseIndex: index \+ 1,[\s\S]*sourceAssetKey: cropSource\.key,[\s\S]*sourceImage: cropSource\.image,[\s\S]*region,/);
  assert.match(save,/otherIndex === index[\s\S]*setReferenceMode\("upload"\)/);
  assert.doesNotMatch(save,/detail-assets|pose-analyze|enqueue\(/);
});
