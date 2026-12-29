import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { recolorApprovedResultRule } from "../src/lib/ai/prompts/recolor";

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("基准结果规则只借用颜色和设计，不借用人物姿势背景", () => {
  const rule = recolorApprovedResultRule(3);
  assert.match(rule, /第3张/);
  assert.match(rule, /主体色.*条纹.*以它为准/s);
  assert.match(rule, /人物、脸、姿势、动作、构图、背景、光线和道具一律不得使用/);
  assert.match(rule, /结构以第1张为准，只借用颜色/);
});

test("服务端校验基准图属于当前颜色款并作为最后一张参考图传入", () => {
  const route = read("src/app/api/recolor/route.ts");
  assert.match(route, /approvedResultImage: image\.optional\(\)/);
  assert.match(route, /resultWorkflow\(job\) === "recolor"/);
  assert.match(route, /job\.workflow === "inpaint"/);
  assert.match(route, /job\.targetColorId === input\.targetColorId/);
  assert.match(route, /job\.outputImages\.includes\(input\.approvedResultImage!\)/);
  assert.match(route, /targetColor\.poseResults\?\.includes\(input\.approvedResultImage\)/);
  const workflow = read("src/lib/workflow.ts");
  assert.match(workflow, /refs = approved \? \[\.\.\.baseRefs, approved\] : baseRefs/);
  assert.match(workflow, /currentRecolorPrompt\(task, confirmedSpec\?\.buttonCount, approved \? refs\.length : undefined\)/);
  const panel = read("src/components/workbench/RecolorPanel.tsx");
  assert.match(panel, /recolor-regenerate-from/);
  assert.doesNotMatch(
    panel,
    /className="secondary recolor-regenerate-from"[\s\S]{0,220}canManuallyConfirmRecolorJob/,
  );
});
