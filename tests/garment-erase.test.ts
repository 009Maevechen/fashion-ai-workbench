import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { CorrectionQualityCheck } from "../src/lib/correction-quality";
import {
  evaluateGarmentErase,
  garmentEraseCacheKey,
  garmentErasePrompt,
  GARMENT_ERASE_PROMPT_VERSION,
  type GarmentEraseVisionCheck,
} from "../src/lib/garment-erase";
import { GARMENT_ERASED_BASE_RULE } from "../src/lib/ai/prompts/garment-one-to-one";

const goodQuality: CorrectionQualityCheck = {
  passed: true,
  baselineWidth: 1024, baselineHeight: 1536, outputWidth: 1024, outputHeight: 1536,
  baselineSharpness: 400, outputSharpness: 398, issues: [],
};
const goodVision: GarmentEraseVisionCheck = {
  garmentRemoved: true, residualOriginalFeatures: false, identityPreserved: true,
  poseAndBackgroundPreserved: true, skinDetailPreserved: true, accessoriesPreserved: true,
  overExposed: false, summary: "ok", issues: [],
};

test("抹除提示词把画质和皮肤细节当作硬要求，并只改指定部位", () => {
  const top = garmentErasePrompt("上衣");
  assert.match(top, /只处理这张图里模特身上的上装/);
  assert.match(top, /不得磨皮/);
  assert.match(top, /输出分辨率不得低于输入图/);
  assert.match(top, /皮肤的毛孔和细腻质感/);
  assert.match(garmentErasePrompt("裤装"), /下装/);
  assert.match(garmentErasePrompt("套装"), /上装和下装/);
});

test("抹除缓存键随图片内容、模型、类别和提示词版本变化", () => {
  const base = { imageBuffer: Buffer.from("model-a"), model: "m1", productType: "上衣" };
  const key = garmentEraseCacheKey(base);
  assert.equal(key, garmentEraseCacheKey({ ...base }));
  assert.notEqual(key, garmentEraseCacheKey({ ...base, imageBuffer: Buffer.from("model-b") }));
  assert.notEqual(key, garmentEraseCacheKey({ ...base, model: "m2" }));
  assert.notEqual(key, garmentEraseCacheKey({ ...base, productType: "裤装" }));
  assert.match(GARMENT_ERASE_PROMPT_VERSION, /^garment-erase-v\d+$/);
});

test("画质和视觉都通过才允许使用抹除图", () => {
  assert.deepEqual(evaluateGarmentErase({ quality: goodQuality, vision: goodVision }), { passed: true, issues: [] });
});

test("画质下降、皮肤被磨平、原衣残留、脸变了都会拦下并说明原因", () => {
  const lowQuality: CorrectionQualityCheck = {
    ...goodQuality, passed: false, outputSharpness: 120,
    issues: ["生成结果清晰度明显下降：锐度 400 → 120"],
  };
  const quality = evaluateGarmentErase({ quality: lowQuality, vision: goodVision });
  assert.equal(quality.passed, false);
  assert.match(quality.issues.join("；"), /清晰度明显下降/);

  const skin = evaluateGarmentErase({ quality: goodQuality, vision: { ...goodVision, skinDetailPreserved: false } });
  assert.equal(skin.passed, false);
  assert.match(skin.issues.join("；"), /皮肤细节被磨平/);

  const residual = evaluateGarmentErase({ quality: goodQuality, vision: { ...goodVision, residualOriginalFeatures: true } });
  assert.match(residual.issues.join("；"), /残留原服装/);

  const face = evaluateGarmentErase({ quality: goodQuality, vision: { ...goodVision, identityPreserved: false } });
  assert.match(face.issues.join("；"), /脸或身份/);
});

test("占位底衣规则要求皮肤细腻不降画质，服装只取自产品图", () => {
  assert.match(GARMENT_ERASED_BASE_RULE, /占位底衣/);
  assert.match(GARMENT_ERASED_BASE_RULE, /只来自产品图和细节图/);
  assert.match(GARMENT_ERASED_BASE_RULE, /皮肤必须保持细腻清晰，不得磨皮，不得降低画质/);
});

test("抹除只替换生成底图，质检仍对照原图；失败不退回原图", () => {
  const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const workflow = read("lib/workflow.ts");
  assert.match(workflow, /let generationBaseImage = v\.modelImage;/);
  assert.match(workflow, /generationBaseImage = erased\.url;/);
  assert.match(workflow, /images: \[\s*generationBaseImage,\s*activeGarmentSource,/);
  // 质检读取的 modelImage 资产仍然是原始模特图
  assert.match(workflow, /modelReferenceImage: v\.modelImage,\s*modelImage: v\.modelImage,/);
  assert.match(workflow, /v\.eraseOriginalGarment \? GARMENT_ERASED_BASE_RULE : ""/);
  const run = read("lib/ai/garment-erase-run.ts");
  assert.match(run, /已停止换装/);
  assert.match(run, /不会退回原图继续/);
  assert.match(run, /checkCorrectionQuality\(sourceBuffer, optimized\.buffer\)/);
  // 校验通过之前不写入正式缓存文件名
  assert.ok(run.indexOf("evaluateGarmentErase") < run.indexOf("const url = await saveOutput(input.sku, folder, filename"));
  assert.match(read("app/api/tryon/route.ts"), /eraseOriginalGarment:z\.boolean\(\)\.optional\(\)/);
});

test("开关默认关闭，面板里能看到并说明费用", () => {
  const panel = fs.readFileSync(new URL("../src/components/workbench/TryonPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /saved\?\.eraseOriginalGarment \?\? false/);
  assert.match(panel, /先抹掉模特原服装再换装（试验）/);
  assert.match(panel, /每张新模特图会多一次生图调用/);
});

import { ERASE_THRESHOLDS } from "../src/lib/garment-erase";
import type { EraseMeasure } from "../src/lib/garment-erase-measure";

// 以下几组指标来自对 YN37003 真实抹除图和几张对照图的实测
const realErase: EraseMeasure = { changedRatio: 0.371, outsideMeanDiff: 5.68, outsideDetailRatio: 1.09, insideColorDelta: 38.1, insideDetailRatio: 0.809 };
const noChange: EraseMeasure = { changedRatio: 0, outsideMeanDiff: 0.55, outsideDetailRatio: 1, insideColorDelta: 0, insideDetailRatio: 1 };
const blurred: EraseMeasure = { changedRatio: 0.016, outsideMeanDiff: 4.71, outsideDetailRatio: 0.248, insideColorDelta: 0.4, insideDetailRatio: 0.14 };
const recoloredOnly: EraseMeasure = { changedRatio: 0.466, outsideMeanDiff: 12.88, outsideDetailRatio: 1.359, insideColorDelta: 16, insideDetailRatio: 1.133 };
const toneDrop: CorrectionQualityCheck = {
  ...goodQuality, passed: false, outputSharpness: 250,
  issues: ["生成结果色彩活力明显下降、存在灰色污染风险：色彩度 76.3 → 46.0", "生成结果明显变暗：亮度 150.0 → 120.0", "生成结果清晰度明显下降：锐度 400 → 250"],
};
const visionFalseAlarm: GarmentEraseVisionCheck = {
  ...goodVision, garmentRemoved: false, residualOriginalFeatures: true,
  issues: ["领口仍保留原针织衫的罗纹结构", "袖口和下摆仍有明显罗纹收口"],
};

test("YN37003 真实抹除图：棕色针织衫换成灰色平滑上衣，整图色调下降和视觉模型的残留误报不再拦截", () => {
  const before = evaluateGarmentErase({ quality: toneDrop, vision: visionFalseAlarm });
  assert.equal(before.passed, false, "没有像素数据时仍按原来的严格规则拦下");
  const after = evaluateGarmentErase({ quality: toneDrop, vision: visionFalseAlarm, measure: realErase });
  assert.deepEqual(after, { passed: true, issues: [] });
});

test("有像素数据时，分辨率下降、模糊这类与衣服无关的画质问题照样拦截", () => {
  const lowRes: CorrectionQualityCheck = { ...goodQuality, passed: false, issues: ["生成结果分辨率下降：1024x1536 → 768x1152"] };
  const verdict = evaluateGarmentErase({ quality: lowRes, vision: goodVision, measure: realErase });
  assert.equal(verdict.passed, false);
  assert.match(verdict.issues.join("；"), /分辨率下降/);
  const blurry: CorrectionQualityCheck = { ...goodQuality, passed: false, issues: ["生成结果存在明显模糊或涂抹感"] };
  assert.equal(evaluateGarmentErase({ quality: blurry, vision: goodVision, measure: realErase }).passed, false);
});

test("几乎没改动、整图模糊磨皮、只改了颜色织纹还在、改动范围过大，都不能通过", () => {
  const noop = evaluateGarmentErase({ quality: goodQuality, vision: goodVision, measure: noChange });
  assert.equal(noop.passed, false);
  assert.match(noop.issues.join("；"), /几乎没有区别/);

  const smooth = evaluateGarmentErase({ quality: goodQuality, vision: goodVision, measure: blurred });
  assert.equal(smooth.passed, false);
  assert.match(smooth.issues.join("；"), /细节明显下降/);

  const recolor = evaluateGarmentErase({ quality: goodQuality, vision: { ...goodVision, residualOriginalFeatures: true }, measure: recoloredOnly });
  assert.equal(recolor.passed, false);
  assert.match(recolor.issues.join("；"), /衣服以外的区域发生了变化|纹理还在|残留原服装/);

  const tooMuch = evaluateGarmentErase({ quality: goodQuality, vision: goodVision, measure: { ...realErase, changedRatio: 0.8 } });
  assert.match(tooMuch.issues.join("；"), /远超衣服本身的范围/);
});

test("像素数据显示衣服颜色和织纹都没变时，即使视觉模型说通过也要拦下", () => {
  const untouched: EraseMeasure = { changedRatio: 0.2, outsideMeanDiff: 3, outsideDetailRatio: 1, insideColorDelta: 6, insideDetailRatio: 1.02 };
  const verdict = evaluateGarmentErase({ quality: goodQuality, vision: goodVision, measure: untouched });
  assert.equal(verdict.passed, false);
  assert.match(verdict.issues.join("；"), /颜色和织纹都没有明显变化/);
});

test("人物、皮肤、配饰、姿势的视觉判断不被像素数据覆盖", () => {
  for (const [patch, text] of [
    [{ identityPreserved: false }, /脸或身份/],
    [{ poseAndBackgroundPreserved: false }, /姿势、构图或背景/],
    [{ skinDetailPreserved: false }, /皮肤细节/],
    [{ accessoriesPreserved: false }, /配饰/],
    [{ overExposed: true }, /暴露范围/],
  ] as const) {
    const verdict = evaluateGarmentErase({ quality: goodQuality, vision: { ...goodVision, ...patch }, measure: realErase });
    assert.equal(verdict.passed, false);
    assert.match(verdict.issues.join("；"), text);
  }
});

test("视觉模型的自由描述不单独拦截，但在已有其它不通过原因时作为补充说明", () => {
  const onlyNotes: GarmentEraseVisionCheck = { ...goodVision, issues: ["袖口略有褶皱"] };
  assert.equal(evaluateGarmentErase({ quality: goodQuality, vision: onlyNotes, measure: realErase }).passed, true);
  const withReason = evaluateGarmentErase({ quality: goodQuality, vision: { ...onlyNotes, identityPreserved: false }, measure: realErase });
  assert.match(withReason.issues.join("；"), /袖口略有褶皱/);
});

test("判定线写在一处，数值与实测一致（真实抹除图落在通过区间，对照图落在拦截区间）", () => {
  const T = ERASE_THRESHOLDS;
  assert.ok(realErase.changedRatio > T.minChangedRatio && realErase.changedRatio < T.maxChangedRatio);
  assert.ok(realErase.outsideMeanDiff < T.maxOutsideMeanDiff && realErase.outsideDetailRatio > T.minOutsideDetailRatio);
  assert.ok(realErase.insideColorDelta >= T.replacedColorDelta);
  assert.ok(noChange.changedRatio < T.minChangedRatio);
  assert.ok(blurred.outsideDetailRatio < T.minOutsideDetailRatio);
  assert.ok(recoloredOnly.insideColorDelta < T.replacedColorDelta && recoloredOnly.insideDetailRatio > T.untouchedDetailRatio);
});

test("抹除流程把像素对比接进校验，出错时退回严格规则，视觉提示给出“残留”的具体定义", () => {
  const run = fs.readFileSync(new URL("../src/lib/ai/garment-erase-run.ts", import.meta.url), "utf8");
  assert.match(run, /measure = await measureEraseChange\(sourceBuffer, optimized\.buffer\)/);
  assert.match(run, /measure = undefined;/);
  assert.match(run, /evaluateGarmentErase\(\{ quality, vision, measure \}\)/);
  assert.match(run, /底衣自己的领口缝线、袖口自然的褶皱/);
});

import { isStagedEraseUrl, stagedEraseFileName, stagedEraseTimestamp } from "../src/lib/staged-erase";

test("只接受本商品 tryon-erased 目录下、文件名合法的暂存抹除图", () => {
  const good = "/api/files/YN37003/tryon-erased/model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg";
  assert.equal(isStagedEraseUrl(good, "YN37003"), true);
  assert.equal(stagedEraseFileName(good, "YN37003"), "model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg");
  assert.equal(stagedEraseTimestamp("model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg"), 1793872554075);
  for (const bad of [
    "/api/files/OTHER/tryon-erased/model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg",
    "/api/files/YN37003/source/model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg",
    "/api/files/YN37003/tryon-erased/../source/x.jpg",
    "/api/files/YN37003/tryon-erased/..%2Fsource%2Fgarment.jpg",
    "/api/files/YN37003/tryon-erased/model-erased-11f648139d67131c6161f82e.jpg",
    "/api/files/YN37003/tryon-erased/model-erased-staging-xyz-1793872554075.jpg",
    "/api/files/YN37003/tryon-erased/sub/model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg",
    "https://evil.example.com/model-erased-staging-11f648139d67131c6161f82e-1793872554075.jpg",
    "",
  ]) assert.equal(isStagedEraseUrl(bad, "YN37003"), false, bad);
  assert.equal(isStagedEraseUrl(undefined, "YN37003"), false);
});

test("用户选定暂存图后直接用作生成底图，不再抹除；校验失败的报错仍保存暂存图", () => {
  const wf = fs.readFileSync(new URL("../src/lib/workflow.ts", import.meta.url), "utf8");
  assert.match(wf, /if \(v\.eraseOriginalGarment && v\.acceptedErasedImage\) \{/);
  assert.match(wf, /isStagedEraseUrl\(v\.acceptedErasedImage, p\.sku\)/);
  assert.match(wf, /generationBaseImage = v\.acceptedErasedImage;/);
  assert.match(wf, /\} else if \(v\.eraseOriginalGarment\) \{/);
  const route = fs.readFileSync(new URL("../src/app/api/tryon/route.ts", import.meta.url), "utf8");
  assert.match(route, /acceptedErasedImage:z\.string\(\)\.max\(400\)\.optional\(\)/);
  const panel = fs.readFileSync(new URL("../src/components/workbench/TryonPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /start\(undefined, "primary", item\.url\)/);
  assert.match(panel, /\/staged-erase/);
});

test("抹除提示词 v3（合体款）：紧贴身体的薄打底，不保留原衣的松量和轮廓，覆盖范围只能一样或更多，不加罗纹收边", () => {
  assert.equal(GARMENT_ERASE_PROMPT_VERSION, "garment-erase-v3");
  const prompt = garmentErasePrompt("上衣");
  for (const word of ["紧贴身体的薄打底", "第二层皮肤", "宽松、落肩、短款", "覆盖范围只允许“和原衣一样或更多”，绝不能更少", "不加罗纹边", "露出的皮肤范围不能多于原图"])
    assert.ok(prompt.includes(word), word);
  assert.ok(GARMENT_ERASED_BASE_RULE.includes("只代表“最少要盖住的范围”"));
  assert.ok(GARMENT_ERASED_BASE_RULE.includes("不要因为底衣是贴身或短款，就把产品画成贴身短款"));
  assert.ok(GARMENT_ERASED_BASE_RULE.includes("也不要因为底衣是直筒，就把合体款画成直筒"));
  const run = fs.readFileSync(new URL("../src/lib/ai/garment-erase-run.ts", import.meta.url), "utf8");
  assert.match(run, /也可能是不贴身、没有腰线的直筒底衣（宽松款）/);
});

test("抹除缓存键随提示词版本变化：v1 通过的旧缓存不会被 v2 复用", () => {
  const key = garmentEraseCacheKey({ imageBuffer: Buffer.from("m"), model: "m1", productType: "上衣" });
  assert.match(GARMENT_ERASE_PROMPT_VERSION, /v3$/);
  assert.equal(key.length, 24);
});
