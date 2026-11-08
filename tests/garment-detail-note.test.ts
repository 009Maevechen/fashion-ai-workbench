import assert from "node:assert/strict";
import test from "node:test";
import type { GarmentDetailLock, Project } from "../src/lib/db";
import {
  GARMENT_DETAIL_FIELD_KEYS,
  buildGarmentDetailProtectedDetails,
  collectGarmentDetailReferences,
  garmentDetailSourceSignature,
} from "../src/lib/garment-detail-lock";
import {
  GARMENT_DETAIL_NOTE_MAX_LENGTH,
  normalizeGarmentDetailNote,
} from "../src/lib/garment-detail-note";
import { buildGarmentProtectionRules } from "../src/lib/tryon-edit-pipeline";

function projectWithButtonNote(note?: string): Project {
  return {
    id: "p",
    sku: "S",
    productType: "上衣",
    assets: {
      garmentImage: "/api/files/main.jpg",
      buttonCloseupImage: "/api/files/button.jpg",
    },
    assetEvidence: {
      buttonCloseupImage: {
        source: "manual_crop",
        confirmed: true,
        createdAt: "",
        ...(note ? { note } : {}),
      },
    },
  } as unknown as Project;
}

function lockWith(detailReferences: GarmentDetailLock["detailReferences"]): GarmentDetailLock {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [
      key,
      { value: "无", confidence: 0.9, visibility: "not_visible", sourceRoles: [] },
    ]),
  ) as unknown as GarmentDetailLock["fields"];
  return {
    version: "garment-detail-lock-v2",
    status: "locked",
    sourceImage: "/api/files/main.jpg",
    sourceSignature: "x",
    productType: "上衣",
    fields,
    protectedDetails: [],
    detailReferences,
    issues: [],
    lockedAt: "",
  };
}

test("备注压成单行、去掉控制字符并限长，空备注视为没有", () => {
  assert.equal(
    normalizeGarmentDetailNote("  4颗\n金属块扣\t不是光面圆扣\u0000  "),
    "4颗 金属块扣 不是光面圆扣",
  );
  assert.equal(normalizeGarmentDetailNote("   \n "), undefined);
  assert.equal(normalizeGarmentDetailNote(undefined), undefined);
  assert.equal(normalizeGarmentDetailNote(42), undefined);
  assert.equal(
    normalizeGarmentDetailNote("扣".repeat(GARMENT_DETAIL_NOTE_MAX_LENGTH + 50))?.length,
    GARMENT_DETAIL_NOTE_MAX_LENGTH,
  );
});

test("框选细节的备注随细节参考带出，没写备注时不带 note 字段", () => {
  const withNote = collectGarmentDetailReferences(
    projectWithButtonNote("4颗不规则凹凸金属块扣"),
    "/api/files/main.jpg",
  );
  assert.equal(withNote[0].note, "4颗不规则凹凸金属块扣");
  const without = collectGarmentDetailReferences(projectWithButtonNote(), "/api/files/main.jpg");
  assert.equal("note" in without[0], false);
});

test("备注作为人工确认要求进入换装提示词，并强调颜色按主图", () => {
  const references = collectGarmentDetailReferences(
    projectWithButtonNote("门襟边有一条细滚边线；没有纵向分割线"),
    "/api/files/main.jpg",
  );
  const prompt = buildGarmentDetailProtectedDetails(lockWith(references));
  assert.match(prompt, /用户对框选细节的具体要求/);
  assert.match(prompt, /门襟边有一条细滚边线；没有纵向分割线/);
  assert.match(prompt, /颜色不取自这些要求，一律以产品主图选定的颜色款为准/);
});

test("没有任何备注时提示词不出现用户要求段落", () => {
  const references = collectGarmentDetailReferences(projectWithButtonNote(), "/api/files/main.jpg");
  assert.doesNotMatch(buildGarmentDetailProtectedDetails(lockWith(references)), /用户对框选细节的具体要求/);
});

test("备注同样进入换装编辑任务的保护细节", () => {
  const references = collectGarmentDetailReferences(
    projectWithButtonNote("扣子直径约3cm"),
    "/api/files/main.jpg",
  );
  const rules = buildGarmentProtectionRules(lockWith(references));
  assert.ok(rules.protectedDetails.some((item) => item.includes("扣子直径约3cm")));
});

test("修改备注会改变来源签名，让旧细节锁自动作废重建", () => {
  const signature = (note?: string) =>
    garmentDetailSourceSignature(projectWithButtonNote(note), "/api/files/main.jpg");
  assert.notEqual(signature("扣子直径约3cm"), signature());
  assert.notEqual(signature("扣子直径约3cm"), signature("扣子直径约2cm"));
  assert.equal(signature("扣子直径约3cm"), signature("扣子直径约3cm"));
});
