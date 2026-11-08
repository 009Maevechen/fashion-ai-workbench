import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(path: string) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const route = source("../src/app/api/projects/[id]/shein-references/route.ts");
const validator = source("../src/app/api/shein-references/validate-candidates/route.ts");
const skill = source("../src/components/SheinPoseSkill.tsx");
const tryon = source("../src/components/workbench/TryonPanel.tsx");
const pose = source("../src/components/workbench/PosePanel.tsx");
const db = source("../src/lib/db.ts");

test("SHEIN Skill 保留旧三图模式并新增四图生产模式", () => {
  assert.match(route, /templateSize:[\s\S]*optional\(\)\.default\(3\)/);
  assert.match(route, /fourImageMode \? created\.slice\(1\) : created/);
  assert.match(route, /modelReferenceImage: created\[0\]/);
  assert.match(route, /replaceLegacyModelAlias/);
  assert.match(route, /modelImage: created\[0\]/);
  assert.match(route, /templateType: fourImageMode \? "production_4" : "pose_3"/);
  assert.match(route, /downloadAllowlistedImage/);
  assert.match(route, /salesText: z\.string\(\)\.max\(80\)/);
  assert.match(route, /这些图片已经过模特图预筛/);
  assert.match(validator, /filterModelReferenceCandidates/);
  assert.match(validator, /白底单品图不会作为姿势参考/);
});

test("四图参考组持久化 SKU 级组标识、版本、来源、确认和逐图锁定", () => {
  for (const field of ["groupId", "version", "confirmedAt", "productionImagePaths", "productionSourceImageUrls", "slotLocks", "slotSources", "usageRights"])
    assert.match(db, new RegExp(`${field}\\?`));
  assert.match(route, /action: z\.literal\("confirm"\)/);
  assert.match(route, /action: z\.literal\("setLock"\)/);
  assert.match(route, /action: z\.literal\("syncSlot"\)/);
  assert.match(route, /不标记为自有素材/);
});

test("换装页使用图1，姿势页自动继承图2至图4且允许单图替换", () => {
  assert.match(tryon, /<SheinPoseSkill[\s\S]*surface="tryon"/);
  assert.match(tryon, /modelImage: model\.url/);
  assert.match(skill, /图1 · 首次换装模特/);
  assert.match(skill, /自动继承为三姿势/);
  assert.match(pose, /已继承换装参考组/);
  assert.match(pose, /syncSlot[\s\S]*slotIndex: index \+ 1/);
  assert.match(pose, /每张仍可单独预览和替换，不会影响另外两张/);
});

test("SHEIN 候选界面区分严格同类型与相似类型且传递完整视觉类型约束", () => {
  assert.match(skill, /garmentType: search\.garmentType/);
  assert.match(skill, /length: search\.length/);
  assert.match(skill, /silhouette: search\.silhouette/);
  assert.match(skill, /material: search\.material/);
  assert.match(skill, /fit: search\.fit/);
  assert.match(skill, /minimumReferenceImages: \(productionMode \? 4 : 3\)/);
  assert.match(skill, /validate-candidates/);
  assert.match(skill, /原图严格同类型/);
  assert.match(skill, /原图相似类型/);
  assert.doesNotMatch(skill, /candidate\.categoryMatch === "subcategory"/);
  assert.match(skill, /销量只用于同匹配层级内排序，不设硬性销量门槛/);
  assert.match(skill, /没有足够真人模特主图的白底单品商品也不会进入候选/);
});


