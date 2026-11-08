import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {colorAnalysisSummary} from "../src/lib/color-analysis-summary";

test("颜色识别说明只陈述可核对的事实，不含百分比置信度",()=>{
  const vision=colorAnalysisSummary({source:"vision",total:6,located:2,needsReview:3,durationMs:76000});
  assert.match(vision,/来源：视觉模型识别，用时 76\.0 秒/);
  assert.match(vision,/识别到 6 个颜色款，已定位整件服装 2 个，未定位 4 个（请手动框选）/);
  assert.match(vision,/需要人工确认 3 个/);
  assert.doesNotMatch(vision,/%|置信度/);
});

test("视觉模型没返回、只有本地像素时，明确说没有经过 AI 识别并给出失败原因",()=>{
  const text=colorAnalysisSummary({source:"local-pixels",total:4,located:0,needsReview:4,failureReason:"HTTP 499"});
  assert.match(text,/来源：仅本地像素分析（视觉模型本次没有返回结果）/);
  assert.match(text,/视觉模型失败原因：HTTP 499/);
  assert.match(text,/颜色名称和款式细节没有经过 AI 识别，请逐款核对后再锁定/);
  assert.doesNotMatch(text,/%|置信度/);
});

test("沿用缓存时说明是旧结果；全部定位且无待确认时只提示检查后锁定",()=>{
  assert.match(colorAnalysisSummary({source:"cache",total:2,located:2,needsReview:0}),/沿用之前的识别结果（未重新识别）/);
  const ok=colorAnalysisSummary({source:"vision",total:2,located:2,needsReview:0,durationMs:12300});
  assert.match(ok,/未定位/.test(ok)?/^$/:/已定位整件服装 2 个。?/);
  assert.doesNotMatch(ok,/未定位|需要人工确认/);
  assert.match(ok,/请检查后锁定。$/);
});

test("补充原因不重复，来自模型的额外提示会保留",()=>{
  const text=colorAnalysisSummary({source:"vision",total:3,located:3,needsReview:1,reviewReason:"识别到了辅色，但未能确认辅色位于包边、条纹或其他部位，需要人工确认"});
  assert.match(text,/识别到了辅色，但未能确认辅色位于包边/);
});

test("界面和接口不再显示或返回置信度百分比",()=>{
  const panel=readFileSync(new URL("../src/components/workbench/RecolorPanel.tsx",import.meta.url),"utf8");
  assert.doesNotMatch(panel,/`颜色识别置信度|颜色识别完成（置信度|data\.confidence/);
  assert.match(panel,/setAnalysisNotice\(data\.summary \|\| ""\)/);
  const route=readFileSync(new URL("../src/app/api/projects/[id]/colors/analyze/route.ts",import.meta.url),"utf8");
  assert.match(route,/const \{ confidence: _unusedConfidence, \.\.\.rest \} = result;/);
  assert.match(route,/summary: colorAnalysisSummary\(/);
  const details=readFileSync(new URL("../src/components/workbench/ProductDetailsPanel.tsx",import.meta.url),"utf8");
  assert.doesNotMatch(details,/AI裁剪 · 置信度/);
  const analysis=readFileSync(new URL("../src/lib/ai/color-analysis.ts",import.meta.url),"utf8");
  assert.match(analysis,/analysisSource: "vision"/);
  assert.match(analysis,/analysisSource:"local-pixels" as const/);
  assert.match(analysis,/analysisSource: "cache"/);
});
