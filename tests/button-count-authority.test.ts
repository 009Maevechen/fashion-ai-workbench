import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { GarmentDetailLock, ProductProfile } from "../src/lib/db";
import {
  buildProductProtectionPrompt,
  lockHasReliableButtonCount,
  stripButtonCountClaimsWhenLocked,
} from "../src/lib/product-structure";

const profile = {
  reviewStatus: "confirmed",
  attributes: { buttonCount: "6颗纽扣，左右各3颗", placketType: "双排扣门襟", neckline: "西装领" },
  protectionItems: ["西装领设计", "双排扣门襟6颗纽扣布局", "无袖设计", "刺绣从肩部至腰部的分布位置"],
  detailDescription: "黑色西装马甲。前胸有6颗纽扣。两侧白色刺绣。",
} as unknown as ProductProfile;

const lock = (confidence: number, visibility: "visible" | "not_visible" = "visible") =>
  ({ fields: { buttonCount: { value: "2颗功能扣，竖向排列", confidence, visibility, sourceRoles: [] } } }) as unknown as GarmentDetailLock;

test("细节锁里可信的扣子数量压过商品资料里的数量，提示词里只剩一个数字", () => {
  const prompt = buildProductProtectionPrompt("上衣", profile, undefined, lock(0.9));
  assert.doesNotMatch(prompt, /6颗/);
  assert.doesNotMatch(prompt, /纽扣数量：/);
  // 其他商品信息保留。
  assert.match(prompt, /领型：西装领/);
  assert.match(prompt, /门襟：双排扣门襟/);
  assert.match(prompt, /西装领设计/);
  assert.match(prompt, /无袖设计/);
  assert.match(prompt, /两侧白色刺绣/);
  assert.match(prompt, /黑色西装马甲/);
});

test("细节锁没有可信数量时，商品资料里的数量原样保留，不凭空删除", () => {
  for (const noLock of [undefined, lock(0.5), lock(0.9, "not_visible")]) {
    assert.equal(lockHasReliableButtonCount(noLock), false);
    assert.match(buildProductProtectionPrompt("上衣", profile, undefined, noLock), /6颗纽扣/);
  }
  assert.equal(stripButtonCountClaimsWhenLocked(undefined, lock(0.9)), undefined);
});

test("不改动原始资料对象", () => {
  const copy = structuredClone(profile);
  stripButtonCountClaimsWhenLocked(profile, lock(0.9));
  assert.deepEqual(profile, copy);
});

test("换装使用确认资料；姿势保留旧锁兼容，复色使用底图与本次清单", () => {
  const workflow = fs.readFileSync(new URL("../src/lib/workflow.ts", import.meta.url), "utf8");
  assert.match(workflow, /buildConfirmedTryOnEditTask\(confirmedSpec, correctionActions\)/);
  // 复色不再拼入旧细节锁，以免旧颜色回流；姿势兼容分支保留。
  assert.equal((workflow.match(/buildProductProtectionPrompt\([^)]*garmentProfile, (?:promptLock|poseLock|recolorLock), (?:correctionActions|poseCorrectionActions|recolorCorrectionActions)\)/g) || []).length, 1);
  const pose = fs.readFileSync(new URL("../src/app/api/pose/route.ts", import.meta.url), "utf8");
  assert.match(pose, /project\.garmentProfile,project\.garmentDetailLock\)/);
});

test("识别提示词要求逐颗数扣子并对照特写核对", () => {
  const source = fs.readFileSync(new URL("../src/lib/ai/garment-detail-lock.ts", import.meta.url), "utf8");
  assert.match(source, /扣子数量必须逐颗数，不能凭“双排扣”“西装款”估算/);
  assert.match(source, /主图与特写扣子数量不一致/);
});

import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import type { Job, Project } from "../src/lib/db";

test("换装质检要求自己对着产品图数扣子，不能照抄细节锁里可能数错的数字", () => {
  const project = { assets: { garmentImage: "/g.jpg" }, settings: {}, targetColors: [] } as unknown as Project;
  const job = {
    slot: 1,
    tryonEditTask: { garmentProtectedDetails: ["扣子数量：4颗可见"] },
  } as unknown as Job;
  const prompt = garmentConsistencyPrompt("tryon", project, job);
  assert.match(prompt, /扣子数量：4颗可见/);
  assert.match(prompt, /数量必须自己数/);
  assert.match(prompt, /不能照抄锁里的数字/);
  assert.match(prompt, /细节锁数量与产品图不一致/);
  assert.match(prompt, /以产品图为准/);
});
