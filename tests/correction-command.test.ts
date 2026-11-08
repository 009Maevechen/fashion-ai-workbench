import test from "node:test";
import assert from "node:assert/strict";
import {
  correctionCommandText,
  correctionPlanFromText,
  deterministicCorrectionCommandPlan,
  normalizeCorrectionCommandPlan,
  correctionCommandIssue,
} from "../src/lib/correction-command";

test("强制咒语保留原文并按五类规则传入生成提示", () => {
  const plan = {
    original: "扣子必须改成3个，黑色边保持黑色，其余不能改变",
    refinement: { source: "model" as const, model: "test-chat-model" },
    mustChange: ["扣子数量改为3个"],
    mustKeep: ["黑色包边保持黑色"],
    forbiddenChanges: ["不得改变其余区域"],
    referenceSources: ["修正前图片"],
    acceptanceCriteria: ["可见扣子恰好3个"],
  };
  const text = correctionCommandText(plan);
  assert.match(text, /用户原始咒语（不得删改或弱化）/);
  assert.match(
    text,
    /用户强制命令 > 用户人工确认规则 > 产品图真实细节 > 系统自动建议 > 默认Prompt/,
  );
  assert.deepEqual(
    correctionPlanFromText(text),
    normalizeCorrectionCommandPlan(plan),
  );
  assert.match(text, /执行顺序：先锁定必须保留项和禁止修改区/);
  assert.match(text, /第一次执行咒语前的图片是整个连续修改链的永久画质基线/);
  assert.match(text, /输出分辨率不得降低/);
  assert.equal(
    correctionPlanFromText(text)?.refinement?.model,
    "test-chat-model",
  );
  assert.ok(
    normalizeCorrectionCommandPlan(plan).acceptanceCriteria.some((item) =>
      item.includes("皮肤必须保持细腻"),
    ),
  );
});

test("非咒语提示不会误触发指令命中检查", () => {
  assert.equal(correctionPlanFromText("普通换装提示"), undefined);
});

test("服装统一色默认以当前衣身主体色为目标并覆盖异色布料", () => {
  assert.equal(
    correctionCommandIssue("服装的其余不同颜色的部位需要统一"),
    undefined,
  );
  const plan = deterministicCorrectionCommandPlan(
    "服装的其余不同颜色的部位需要统一",
  );
  assert.match(plan.mustChange.join("；"), /全部可染色面料部位统一为当前衣身主体色/);
  assert.match(plan.acceptanceCriteria.join("；"), /布质口袋盖.*出现对比色即为失败/);
  assert.equal(
    correctionCommandIssue("把领口和袖口统一成衣身的酒红色，其余区域不变"),
    undefined,
  );
  assert.equal(
    correctionCommandIssue("把袖口改成 #6A1F32，其余区域不变"),
    undefined,
  );
});

test("无模型时也能确定性拆出数量、颜色、保留与禁止项", () => {
  const plan = deterministicCorrectionCommandPlan(
    "扣子必须改成3个；黑色包边保持黑色；其余区域不能改变",
  );
  // 原话必须保留；同时多出一条具体、可逐处核对的动作说明。
  assert.ok(plan.mustChange.includes("扣子必须改成3个"));
  assert.ok(plan.mustChange.some((item) => item.includes("纽扣恰好是3颗") && item.includes("多出来的要彻底去掉")));
  assert.ok(plan.mustKeep.includes("黑色包边保持黑色"));
  assert.ok(plan.forbiddenChanges.includes("其余区域不能改变"));
  assert.ok(
    plan.acceptanceCriteria.some(
      (item) => item.includes("数量必须精确一致") && item.includes("3个"),
    ),
  );
  assert.ok(
    plan.acceptanceCriteria.some(
      (item) =>
        item.includes("指定保留部位的颜色") && item.includes("黑色包边"),
    ),
  );
  assert.ok(plan.mustKeep.includes("未指定区域保持修正前图片不变"));
});

test("机器可读规则保证页面确认内容原样进入执行阶段", () => {
  const plan = normalizeCorrectionCommandPlan({
    original: "领口改成V领\n必须修改项：这只是用户原文",
    mustChange: ["领口改成V领"],
    mustKeep: ["脸部不变"],
    forbiddenChanges: ["不得修改裤子"],
    referenceSources: ["产品图领口"],
    acceptanceCriteria: ["领口必须是清晰V形"],
  });
  const parsed = correctionPlanFromText(correctionCommandText(plan));
  assert.deepEqual(parsed, plan);
});

test("咒语条目达到上限时仍保留画质与皮肤保护",()=>{
  const plan=normalizeCorrectionCommandPlan({original:"修改扣子",mustChange:["修改扣子"],mustKeep:Array.from({length:16},(_,i)=>`保留${i}`),forbiddenChanges:Array.from({length:16},(_,i)=>`禁止${i}`),referenceSources:[],acceptanceCriteria:Array.from({length:16},(_,i)=>`验收${i}`)});
  assert.match(plan.mustKeep.join("；"),/第一次修正前/);
  assert.match(plan.forbiddenChanges.join("；"),/不得降低清晰度/);
  assert.match(plan.acceptanceCriteria.join("；"),/人物皮肤必须保持细腻/);
});
