import assert from "node:assert/strict";
import test from "node:test";
import {
  DETAIL_NOTE_PART_LABELS,
  cleanDetailNoteDraft,
  detailNotePrompt,
} from "../src/lib/ai/prompts/detail-note";
import { normalizeGarmentDetailNote } from "../src/lib/garment-detail-note";

test("每个可框选部位都有提示词，并按部位给出不同的关注点", () => {
  for (const key of Object.keys(DETAIL_NOTE_PART_LABELS) as Array<keyof typeof DETAIL_NOTE_PART_LABELS>)
    assert.match(detailNotePrompt(key), /第1张是用户从产品图里框出的/);
  assert.match(detailNotePrompt("buttonCloseupImage"), /扣子的数量.*表面工艺/);
  assert.match(detailNotePrompt("fabricTextureImage"), /织法或纹理的走向与密度/);
  assert.notEqual(detailNotePrompt("buttonCloseupImage"), detailNotePrompt("pocketCloseupImage"));
});

test("提示词禁止写颜色和猜测，只允许在看得清时写“没有”", () => {
  const prompt = detailNotePrompt("necklineCloseupImage");
  assert.match(prompt, /严禁写颜色/);
  assert.match(prompt, /看不清的不写，不猜/);
  assert.match(prompt, /明确看出“没有”某个结构时/);
  assert.match(prompt, /不超过100个字/);
});

test("清理模型输出的引号、前缀、代码块和换行，但不改内容", () => {
  assert.equal(cleanDetailNoteDraft("“4颗凹凸金属块扣；直径约3cm”"), "4颗凹凸金属块扣；直径约3cm");
  assert.equal(cleanDetailNoteDraft("细节要求：门襟边有细滚边线"), "门襟边有细滚边线");
  assert.equal(cleanDetailNoteDraft("```\n横向罗纹\n密度均匀\n```"), "横向罗纹；密度均匀");
});

test("清理后的草稿仍受200字上限约束，空输出视为没有", () => {
  const long = normalizeGarmentDetailNote(cleanDetailNoteDraft("扣".repeat(500)));
  assert.equal(long?.length, 200);
  assert.equal(normalizeGarmentDetailNote(cleanDetailNoteDraft("  \n ")), undefined);
});
