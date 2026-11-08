import test from "node:test";
import assert from "node:assert/strict";
import { tryonPrompt } from "../src/lib/ai/prompts/tryon";
import { posePrompt } from "../src/lib/ai/prompts/pose";
import { recolorPrompt } from "../src/lib/ai/prompts/recolor";
import { COMMERCIAL_FASHION_CONTEXT_PROMPT } from "../src/lib/ai/prompts/commercial-fashion";

test("换装、姿势和复色都使用正向的专业电商语境", () => {
  const prompts = [
    tryonPrompt("上衣", "针织上衣", "保持细节"),
    posePrompt("自然站立", "上衣", "全身", true, true, "保持细节"),
    recolorPrompt("上衣", "黑色", "#111111", ["背景"], "保持细节"),
  ];
  for (const prompt of prompts) {
    assert.match(prompt, /专业服装电商制作/);
    assert.match(prompt, /公开电商目录/);
    assert.match(prompt, /自然、规范、客观/);
  }
});

test("共享商业语境不通过罗列敏感概念来声明合规", () => {
  assert.doesNotMatch(
    COMMERCIAL_FASHION_CONTEXT_PROMPT,
    /成年|暗示性|露肤|领口深度|透明度|扩大开口/,
  );
});
