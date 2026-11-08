import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { GarmentDetailLock, ProductProfile } from "../src/lib/db";
import { GARMENT_DETAIL_FIELD_KEYS, garmentDetailFieldFacts } from "../src/lib/garment-detail-lock";
import {
  correctionActionAcceptance,
  correctionActionInstruction,
  correctionActionsFromRequest,
  correctionOverridePreface,
  dropCorrectionConflicts,
  lockForCorrection,
  parseChineseCount,
} from "../src/lib/correction-actions";
import {
  correctionCommandText,
  correctionPlanFromText,
  deterministicCorrectionCommandPlan,
} from "../src/lib/correction-command";
import { buildProductProtectionPrompt } from "../src/lib/product-structure";
import { buildGarmentProtectionRules } from "../src/lib/tryon-edit-pipeline";

const summary = (text: string) =>
  correctionActionsFromRequest(text).map((a) => `${a.topic}:${a.kind}${a.count ?? ""}`).join(" + ") || "none";

test("识别‘去掉/没有’类命令，成对的左右部位都要处理", () => {
  for (const text of ["服装没有口袋的", "去掉口袋", "口袋去掉", "把裤子的口袋删除", "不要有口袋", "无口袋"])
    assert.equal(summary(text), "pocket:remove", text);
  assert.match(correctionActionInstruction(correctionActionsFromRequest("服装没有口袋的")[0]), /左右两侧各自检查并处理，不能只处理一边/);
  assert.match(correctionActionAcceptance(correctionActionsFromRequest("服装没有口袋的")[0]), /左、右两侧/);
});

test("识别‘只有N个/改成N个’类数量命令，含中文数字和跨句的‘只要两个’", () => {
  assert.equal(summary("上衣只有两个扣子"), "button:count2");
  assert.equal(summary("扣子改成3个"), "button:count3");
  assert.equal(summary("纽扣减少到2颗"), "button:count2");
  assert.equal(summary("只保留一个扣子"), "button:count1");
  assert.equal(summary("不要有多余的扣子，只要两个"), "button:count2");
  assert.equal(summary("扣子改成0个"), "button:remove");
  assert.deepEqual(["三", "十", "十二", "二十", "两"].map(parseChineseCount), [3, 10, 12, 20, 2]);
  assert.match(correctionActionInstruction(correctionActionsFromRequest("上衣只有两个扣子")[0]), /恰好是2颗/);
  assert.match(correctionActionAcceptance(correctionActionsFromRequest("上衣只有两个扣子")[0]), /数一遍最终画面里可见的纽扣，必须恰好2颗/);
});

test("‘保持/不要去掉/要和产品图一致’不是修改动作，不能被当成去掉", () => {
  for (const text of [
    "不要去掉口袋", "别去掉扣子", "不能删除口袋", "保持口袋不变", "口袋要保持和产品图一致",
    "不要改变扣子数量", "裤子的臀部是有口袋的，要保持和服装产品图的服装设计一致",
    "袖子袖口要和服装产品图保持一致", "图片只有两只手不要多生成", "去掉多余的口袋",
  ])
    assert.equal(summary(text), "none", text);
  assert.equal(summary("去掉口袋，扣子改成2个"), "pocket:remove + button:count2");
});

const field = (value: string, confidence = 0.9, visibility: "visible" | "not_visible" | "not_applicable" = "visible") =>
  ({ value, confidence, visibility, sourceRoles: ["garment_primary"] });
const lock = () => {
  const fields = Object.fromEntries(GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, field("无法从图片确认", 0.3, "not_visible")]));
  Object.assign(fields, {
    category: field("上装", 0.95),
    pocketCount: field("2个"),
    pocketPosition: field("前片左右各1，腰线上方"),
    pocketShape: field("矩形贴袋"),
    buttonCount: field("4颗"),
    buttonPosition: field("前中线，间距均匀"),
    buttonShape: field("花瓣形，米白色"),
  });
  return {
    version: "garment-detail-lock-v2", status: "locked", fields,
    protectedDetails: ["前片左右各1个矩形贴袋", "4颗米白色花形扣在前中线", "V领无翻折"],
    issues: [], detailReferences: [], lockedAt: "2026-11-03T00:00:00.000Z",
  } as unknown as GarmentDetailLock;
};

test("去掉口袋：细节锁里的口袋数量/位置/形状改成‘已确认不存在’，相关保护句作废，其他保留，原锁不被改动", () => {
  const original = lock();
  const before = JSON.stringify(original);
  const adjusted = lockForCorrection(original, correctionActionsFromRequest("服装没有口袋的"));
  const facts = garmentDetailFieldFacts(adjusted);
  assert.ok(facts.includes("口袋数量：无（产品证据已确认不存在，禁止添加）"), facts.join("|"));
  assert.ok(!facts.some((line) => /2个|矩形贴袋|腰线上方/.test(line)));
  assert.deepEqual(adjusted.protectedDetails, ["4颗米白色花形扣在前中线", "V领无翻折"]);
  assert.ok(facts.some((line) => line.startsWith("扣子数量：4颗")), "unrelated facts stay");
  assert.equal(JSON.stringify(original), before, "must not mutate the stored lock");
});

test("扣子改成2个：数量改成咒语里的数字，位置不再沿用，形状保留", () => {
  const adjusted = lockForCorrection(lock(), correctionActionsFromRequest("上衣只有两个扣子"));
  const facts = garmentDetailFieldFacts(adjusted);
  assert.ok(facts.includes("扣子数量：2颗（用户咒语指定）"), facts.join("|"));
  assert.ok(!facts.some((line) => line.startsWith("扣子位置")));
  assert.ok(facts.some((line) => line.startsWith("扣子形状：花瓣形")));
  assert.ok(!adjusted.protectedDetails.some((line) => /4颗/.test(line)));
});

test("没有咒语动作时细节锁原样返回", () => {
  const original = lock();
  assert.equal(lockForCorrection(original, []), original);
  assert.equal(lockForCorrection(original, correctionActionsFromRequest("保持口袋不变")), original);
});

test("商品资料里与咒语冲突的‘保持口袋/保持纽扣数量/6颗纽扣’不再写进提示词，其他保护项保留", () => {
  const profile = {
    reviewStatus: "confirmed",
    attributes: { pocketDetails: "左右各1个贴袋", neckline: "V领", buttonCount: "6颗" },
    protectionItems: ["保持口袋", "保持领口", "双排扣6颗纽扣布局"],
    detailDescription: "黑色马甲。左右各有一个贴袋。V领。",
  } as unknown as ProductProfile;
  const removePocket = buildProductProtectionPrompt("上衣", profile, undefined, undefined, correctionActionsFromRequest("服装没有口袋的"));
  assert.doesNotMatch(removePocket, /保持口袋|贴袋|口袋：/);
  assert.match(removePocket, /保持领口/);
  assert.match(removePocket, /领型：V领/);
  assert.match(removePocket, /双排扣6颗纽扣布局/);
  const twoButtons = buildProductProtectionPrompt("上衣", profile, undefined, undefined, correctionActionsFromRequest("上衣只有两个扣子"));
  assert.doesNotMatch(twoButtons, /保持纽扣数量|6颗/);
  assert.match(twoButtons, /保持口袋/);
  // 没有咒语时完全不变。
  assert.match(buildProductProtectionPrompt("上衣", profile), /保持口袋/);
});

test("换装任务里‘禁止删除/改变数量’等通用禁令对咒语涉及的部位加例外", () => {
  const rules = buildGarmentProtectionRules(lock(), correctionActionsFromRequest("服装没有口袋的"));
  const guarded = rules.forbiddenChanges.filter((line) => /删除|新增|数量/.test(line));
  assert.ok(guarded.length >= 2);
  for (const line of guarded) assert.match(line, /本次用户咒语要求修改的部位除外：口袋/);
  assert.ok(rules.forbiddenChanges.some((line) => line.startsWith("禁止用相似款") && !line.includes("除外")));
  assert.ok(!buildGarmentProtectionRules(lock()).forbiddenChanges.some((line) => line.includes("除外")));
});

test("咒语文本以‘咒语优先’声明开头，机器可读计划仍能完整还原", () => {
  const plan = deterministicCorrectionCommandPlan("服装没有口袋的");
  const text = correctionCommandText(plan);
  assert.ok(text.startsWith("【咒语优先 · 必须在画面中真实改到】"));
  assert.match(text, /口袋）：提示词后面凡是写着这些部位的数量、位置、形状/);
  assert.match(text, /把服装上所有口袋彻底去掉/);
  assert.deepEqual(correctionPlanFromText(text)?.original, "服装没有口袋的");
  assert.match(correctionOverridePreface([]), /与咒语冲突的锁定条款/);
});

test("没有识别出具体部位时，计划里至少保留原话，并不会误加动作", () => {
  const plan = deterministicCorrectionCommandPlan("把人物表情改自然一点");
  assert.deepEqual(plan.mustChange, ["把人物表情改自然一点"]);
  assert.equal(dropCorrectionConflicts(["保持口袋"], []).length, 1);
});

test("验收要求逐处核对、残留一处就不通过；解析失败原因会保留；流程接线齐全", () => {
  const check = fs.readFileSync(new URL("../src/lib/ai/correction-check.ts", import.meta.url), "utf8");
  assert.match(check, /逐处核对 · 防止只改一半/);
  assert.match(check, /左边和右边分别看/);
  assert.match(check, /只要还残留一处（哪怕只剩轮廓线、缝线、袋口线或阴影），就必须 passed=false/);
  const refine = fs.readFileSync(new URL("../src/lib/ai/correction-refine.ts", import.meta.url), "utf8");
  assert.match(refine, /原因：\$\{detail\}/);
  assert.match(refine, /解析模型返回的内容格式不对/);
  assert.match(refine, /“没有X\/不要X\/去掉X”这类否定或口语命令必须改写成明确的动作/);
  const workflow = fs.readFileSync(new URL("../src/lib/workflow.ts", import.meta.url), "utf8");
  assert.match(workflow, /lockForCorrection\(lock, correctionActions\)/);
  assert.match(workflow, /buildGarmentProtectionRules\(promptLock, correctionActions\)/);
  assert.match(workflow, /buildProductProtectionPrompt\(v\.productType, p\.profile, p\.garmentProfile, promptLock, correctionActions\)/);
  assert.match(workflow, /garmentLock \? lockForCorrection\(garmentLock, poseCorrectionActions\)/);
  assert.match(workflow, /p\.garmentDetailLock \? lockForCorrection\(p\.garmentDetailLock, recolorCorrectionActions\)/);
  assert.match(workflow, /if \(!args\.prompt\.startsWith\(preface\)\) args\.prompt = `\$\{preface\}\\n\$\{args\.prompt\}`/);
  // 写回项目的仍是原始细节锁，不是为咒语调整过的副本。
  assert.match(workflow, /garmentDetailLock: lock,/);
  const card = fs.readFileSync(new URL("../src/components/workbench/ResultCard.tsx", import.meta.url), "utf8");
  assert.match(card, /job\.correctionPlan\.refinement\.reason \? `：\$\{job\.correctionPlan\.refinement\.reason\}`/);
});

test("只写‘扣’字的描述（花形扣、4颗扣在前中线）也算纽扣，但‘扣合状态’说的是闭合，不算", () => {
  const adjusted = lockForCorrection(lock(), correctionActionsFromRequest("上衣只有两个扣子"));
  assert.ok(!adjusted.protectedDetails.some((line) => /4颗米白色花形扣/.test(line)));
  assert.equal(dropCorrectionConflicts(["门襟：前中暗门襟，扣合状态"], correctionActionsFromRequest("扣子改成2个")).length, 1);
  assert.equal(dropCorrectionConflicts(["4颗米白色花形扣在前中线"], correctionActionsFromRequest("扣子改成2个")).length, 0);
  assert.equal(summary("花形扣只要两个"), "button:count2");
});

import { GARMENT_DETAIL_FIELD_LABELS } from "../src/lib/garment-detail-lock";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import type { Job, Project } from "../src/lib/db";

test("细节锁有单独的‘扣子颜色与材质’字段，并出现在提示词的锁定事实里", () => {
  assert.ok(GARMENT_DETAIL_FIELD_KEYS.includes("buttonColor"));
  assert.equal(GARMENT_DETAIL_FIELD_LABELS.buttonColor, "扣子颜色与材质");
  const withColor = lock();
  withColor.fields.buttonColor = field("金色金属圆扣，带金属光泽", 0.9);
  assert.ok(garmentDetailFieldFacts(withColor).includes("扣子颜色与材质：金色金属圆扣，带金属光泽"));
});

test("旧细节锁里没有扣子颜色字段也不会出错，咒语去掉/改数量扣子时颜色那行一并作废", () => {
  const old = lock();
  delete (old.fields as Partial<typeof old.fields>).buttonColor;
  assert.doesNotThrow(() => garmentDetailFieldFacts(old));
  assert.doesNotThrow(() => lockForCorrection(old, correctionActionsFromRequest("上衣只有两个扣子")));
  const withColor = lock();
  withColor.fields.buttonColor = field("金色金属圆扣", 0.9);
  const removed = garmentDetailFieldFacts(lockForCorrection(withColor, correctionActionsFromRequest("去掉扣子")));
  assert.ok(!removed.some((line) => line.includes("金色金属圆扣")));
});

test("识别提示词要求单独写扣子颜色、不能默认写‘与面料同色’；质检要自己对着产品图看扣子颜色", () => {
  const extraction = fs.readFileSync(new URL("../src/lib/ai/garment-detail-lock.ts", import.meta.url), "utf8");
  assert.match(extraction, /buttonColor：扣子和五金/);
  assert.match(extraction, /更不能默认写“与面料同色”/);
  assert.match(extraction, /只有确认扣子是用衣身面料包出来的、整体颜色完全一致时才写“同色包布扣”/);
  const project = { assets: { garmentImage: "/g.jpg" }, settings: {}, targetColors: [] } as unknown as Project;
  const job = { slot: 1, tryonEditTask: { garmentProtectedDetails: ["扣子形状：圆形包扣，与面料同色"] } } as unknown as Job;
  const prompt = garmentConsistencyPrompt("tryon", project, job);
  assert.match(prompt, /扣子颜色与材质也要自己看/);
  assert.match(prompt, /把金色\/银色\/黑色扣子写成“与面料同色”/);
  assert.match(prompt, /扣子颜色与产品图不一致/);
});
