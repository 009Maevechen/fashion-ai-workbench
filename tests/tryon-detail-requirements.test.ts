import test from "node:test";
import assert from "node:assert/strict";
import {composeTryonDetailRequirements,editablePoseDetailRequirements,normalizeTryonDetailRequirements} from "../src/lib/tryon-detail-requirements";

test("换装细节会去除重复累积的商品结构段落",()=>{
  const structure="商品结构：保持领口和袖口。",manual="禁止改变服装类别。";
  assert.equal(composeTryonDetailRequirements(structure,manual,`${structure}\n${manual}`),`${structure}\n${manual}`);
});

test("超长换装细节会在完整语句边界安全收敛",()=>{
  const value=Array.from({length:1000},(_,index)=>`要求${index}：保持商品细节。`).join("\n");
  const normalized=normalizeTryonDetailRequirements(value,6000);
  assert.ok(normalized.length<=6000);
  assert.match(normalized,/。$/);
});

test("旧姿势设置会剔除系统保护规则和咒语机器指令",()=>{
  const protection="商品结构：保持领口。\n严格保护：保持袖口。";
  const manual="保持服装长度，不得改变商品设计。";
  const polluted=`${protection}\n${manual}\n【最高优先级：用户强制命令】\n必须修改项：不露出脸部\n【强制命令JSONv2】{}`;
  assert.equal(editablePoseDetailRequirements(polluted,protection,"备用要求"),manual);
});

test("更早版本的姿势保护模板也不会污染用户要求",()=>{
  const oldProtection=[
    "这是上衣类别，禁止改变服装类别。",
    "只选产品图中同一个颜色款。",
    "商品结构：保持领口。",
    "跨流程材质与设计锁定：保持面料。",
  ].join("\n");
  const manual="保持服装长度，不得改变商品设计。";
  const polluted=`${oldProtection}\n${manual}\n【最高优先级：用户强制命令】\n必须修改项：不露出脸部`;
  assert.equal(editablePoseDetailRequirements(polluted,"新版本保护规则","备用要求"),manual);
});
