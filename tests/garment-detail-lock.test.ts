import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type {
  GarmentDetailLock,
  GarmentDetailLockFieldKey,
  Project,
} from "../src/lib/db";
import {
  GARMENT_DETAIL_FIELD_KEYS,
  buildGarmentDetailProtectedDetails,
  confirmGarmentDetailEvidence,
  assertGarmentDetailReferencesApplied,
  collectGarmentDetailReferences,
  garmentDetailLockBlockingIssues,
  garmentDetailFieldFacts,
  garmentDetailSourceSignature,
  pendingAiGarmentDetailLabels,
  reconcileUnsupportedPocketClaims,
  requiresSingleGarmentCrop,
  singleGarmentCropReason,
  requiresStrictGarmentVisualValidation,
  resolveTryonDetailStatus,
} from "../src/lib/garment-detail-lock";
import {
  MAX_SAFE_GENERATION_SEED,
  randomGenerationSeed,
} from "../src/lib/generation-seed";

function project(assets: Project["assets"]): Project {
  return {
    id: "p",
    sku: "SKU",
    productName: "上衣",
    productType: "上衣",
    currentStep: 2,
    status: "进行中",
    createdAt: "",
    updatedAt: "",
    assets,
    settings: {},
    targetColors: [],
  };
}

function lockField(value = "无") {
  return {
    value,
    confidence: 0.95,
    visibility: "visible" as const,
    sourceRoles: ["garment_primary"],
  };
}

test("细节参考按角色去重并限制为最多八张", () => {
  const p = project({
    garmentImage: "/api/files/main.jpg",
    productFrontImage: "/api/files/front.jpg",
    productBackImage: "/api/files/back.jpg",
    productDetailImage: "/api/files/detail.jpg",
    printCloseupImage: "/api/files/print.jpg",
    buttonCloseupImage: "/api/files/button.jpg",
    pocketCloseupImage: "/api/files/pocket.jpg",
    necklineCloseupImage: "/api/files/neck.jpg",
    sleeveCloseupImage: "/api/files/sleeve.jpg",
    hemCloseupImage: "/api/files/hem.jpg",
    stitchingCloseupImage: "/api/files/stitch.jpg",
    fabricTextureImage: "/api/files/fabric.jpg",
  });
  const refs = collectGarmentDetailReferences(p, "/api/files/main.jpg");
  assert.equal(refs.length, 8);
  assert.equal(refs[0].role, "front");
  assert.ok(refs.some((ref) => ref.role === "buttons"));
  assert.equal(new Set(refs.map((ref) => ref.image)).size, refs.length);
});

test("未人工确认的AI裁图不进入换装，人工框选细节优先", () => {
  const p = project({
    garmentImage: "/api/files/main.jpg",
    productFrontImage: "/api/files/front-ai.jpg",
    buttonCloseupImage: "/api/files/button-confirmed.jpg",
    pocketCloseupImage: "/api/files/pocket-manual.jpg",
  });
  p.assetEvidence = {
    productFrontImage: {
      source: "ai_crop",
      confirmed: false,
      needsReview: true,
      createdAt: "",
    },
    buttonCloseupImage: {
      source: "ai_crop",
      confirmed: true,
      needsReview: false,
      createdAt: "",
      reviewedAt: "",
    },
    pocketCloseupImage: {
      source: "manual_crop",
      confirmed: true,
      needsReview: false,
      createdAt: "",
      reviewedAt: "",
    },
  };
  const refs = collectGarmentDetailReferences(p, "/api/files/main.jpg");
  assert.equal(
    refs.some((ref) => ref.image === "/api/files/front-ai.jpg"),
    false,
  );
  assert.equal(refs[0].image, "/api/files/pocket-manual.jpg");
  assert.match(refs[0].label, /用户从主图框选确认/);
  assert.match(refs[1].label, /AI裁图并经用户确认/);
});

test("存在待确认AI细节图时可阻止静默忽略", () => {
  const p = project({
    garmentImage: "/api/files/main.jpg",
    necklineCloseupImage: "/api/files/neck-ai.jpg",
    fabricTextureImage: "/api/files/fabric-confirmed.jpg",
  });
  p.assetEvidence = {
    necklineCloseupImage: {
      source: "ai_crop",
      confirmed: false,
      needsReview: true,
      createdAt: "",
    },
    fabricTextureImage: {
      source: "ai_crop",
      confirmed: true,
      needsReview: false,
      createdAt: "",
    },
  };
  assert.deepEqual(pendingAiGarmentDetailLabels(p), ["领口特写"]);
});

test("批量确认会一次写入全部已检查细节，任一素材无证据时整体拒绝", () => {
  const p = project({
    garmentImage: "/api/files/main.jpg",
    necklineCloseupImage: "/api/files/neck-ai.jpg",
    sleeveCloseupImage: "/api/files/sleeve-ai.jpg",
  });
  p.assetEvidence = {
    necklineCloseupImage: {
      source: "ai_crop",
      confirmed: false,
      needsReview: true,
      createdAt: "",
    },
    sleeveCloseupImage: {
      source: "ai_crop",
      confirmed: false,
      needsReview: true,
      createdAt: "",
    },
  };
  const confirmed = confirmGarmentDetailEvidence(
    p,
    ["necklineCloseupImage", "sleeveCloseupImage"],
    "2026-10-13T08:00:00.000Z",
  );
  assert.equal(confirmed.necklineCloseupImage?.confirmed, true);
  assert.equal(confirmed.sleeveCloseupImage?.needsReview, false);
  assert.equal(
    confirmed.sleeveCloseupImage?.reviewedAt,
    "2026-10-13T08:00:00.000Z",
  );

  delete p.assetEvidence.sleeveCloseupImage;
  assert.throws(
    () =>
      confirmGarmentDetailEvidence(
        p,
        ["necklineCloseupImage", "sleeveCloseupImage"],
        "2026-10-13T08:00:00.000Z",
      ),
    /没有可确认的来源信息/,
  );
});

test("已确认细节必须同时进入图片请求并标注职责", () => {
  const reference = {
    role: "neckline",
    label: "领口特写（AI裁图并经用户确认）",
    image: "/api/files/neck.jpg",
    priority: 212,
  };
  assert.doesNotThrow(() =>
    assertGarmentDetailReferencesApplied({
      images: [
        "/api/files/model.jpg",
        "/api/files/main.jpg",
        reference.image,
      ],
      prompt: `第3张=${reference.label}`,
      references: [reference],
    }),
  );
  assert.throws(
    () =>
      assertGarmentDetailReferencesApplied({
        images: ["/api/files/model.jpg", "/api/files/main.jpg"],
        prompt: "没有逐图角色",
        references: [reference],
      }),
    /未进入多图请求.*未标注图片职责/,
  );
});

test("已确认细节可通过一张持久化参考板进入请求，但仍须逐项标注职责", () => {
  const references = [
    {
      role: "neckline",
      label: "领口特写（AI裁图并经用户确认）",
      image: "/api/files/neck.jpg",
      priority: 212,
    },
    {
      role: "fabric",
      label: "面料特写（用户上传确认）",
      image: "/api/files/fabric.jpg",
      priority: 268,
    },
  ];
  const board = "/api/files/SKU/source/detail-reference-boards/board.jpg";
  assert.doesNotThrow(() =>
    assertGarmentDetailReferencesApplied({
      images: ["/api/files/model.jpg", "/api/files/main.jpg", board],
      prompt: references.map((reference) => reference.label).join("；"),
      references,
      referenceBoardImage: board,
    }),
  );
  assert.throws(
    () =>
      assertGarmentDetailReferencesApplied({
        images: ["/api/files/model.jpg", "/api/files/main.jpg"],
        prompt: references.map((reference) => reference.label).join("；"),
        references,
        referenceBoardImage: board,
      }),
    /未进入多图请求/,
  );
});

test("结构化细节逐项进入 protectedDetails", () => {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, lockField()]),
  ) as Record<GarmentDetailLockFieldKey, ReturnType<typeof lockField>>;
  fields.buttonCount = lockField("4颗");
  fields.buttonPosition = lockField("前中单排等距");
  fields.pocketCount = lockField("2个");
  fields.fabricTexture = lockField("细斜纹、轻微光泽、挺括垂感");
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: "locked",
    sourceImage: "/api/files/main.jpg",
    sourceSignature: "x",
    productType: "上衣",
    fields,
    protectedDetails: ["不得新增装饰"],
    detailReferences: [],
    issues: [],
    lockedAt: "",
  };
  const prompt = buildGarmentDetailProtectedDetails(lock);
  assert.match(prompt, /扣子数量：4颗/);
  assert.match(prompt, /扣子位置：前中单排等距/);
  assert.match(prompt, /口袋数量：2个/);
  assert.match(prompt, /面料纹理与垂感：细斜纹/);
  assert.match(prompt, /禁止新增/);
});

test("扣子车线和开叉不可见时不再阻止整次换装", () => {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, lockField()]),
  ) as GarmentDetailLock["fields"];
  for (const key of [
    "buttonCount",
    "buttonPosition",
    "buttonShape",
    "stitching",
    "slit",
  ] as const)
    fields[key] = {
      value: "无法从图片确认",
      confidence: 0,
      visibility: "not_visible",
      sourceRoles: ["garment_primary"],
    };
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: "needs_review",
    sourceImage: "/api/files/main.jpg",
    sourceSignature: "partial-details",
    productType: "上衣",
    fields,
    protectedDetails: ["只使用左侧卡其色风衣"],
    detailReferences: [],
    issues: ["扣子、车线和开叉不可见"],
    lockedAt: "",
  };
  assert.deepEqual(garmentDetailLockBlockingIssues(lock), []);
});

test("商品类别和主体结构都不可见时仍阻止自由生成", () => {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [
      key,
      {
        value: "无法从图片确认",
        confidence: 0,
        visibility: "not_visible" as const,
        sourceRoles: ["garment_primary"],
      },
    ]),
  ) as GarmentDetailLock["fields"];
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: "needs_review",
    sourceImage: "/api/files/main.jpg",
    sourceSignature: "no-main-evidence",
    productType: "上衣",
    fields,
    protectedDetails: [],
    detailReferences: [],
    issues: [],
    lockedAt: "",
  };
  assert.equal(garmentDetailLockBlockingIssues(lock).length, 2);
});

test("多色产品拼图没有单件框选时必须阻止换装", () => {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, lockField()]),
  ) as GarmentDetailLock["fields"];
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: "needs_review",
    sourceImage: "/api/files/collage.jpg",
    sourceSignature: "multi-color",
    productType: "上衣",
    fields,
    protectedDetails: [],
    detailReferences: [],
    issues: ["图片展示5种不同颜色款式，已选定左上款"],
    lockedAt: "",
  };
  const p = project({ garmentImage: "/api/files/collage.jpg" });
  assert.equal(requiresSingleGarmentCrop(p, lock), true);
  assert.equal(
    requiresSingleGarmentCrop(
      { ...p, assets: { ...p.assets, garmentCropImage: "/api/files/crop.jpg" } },
      lock,
    ),
    false,
  );
  // 没有框选时，结构化的多件标记也不能漏过；已框选后以用户的人工确认为准。
  const structured = { ...lock, issues: [], hasMultipleGarments: true };
  assert.equal(requiresSingleGarmentCrop(p, structured), true);
  assert.equal(requiresSingleGarmentCrop(
    { ...p, assets: { ...p.assets, garmentCropImage: "/api/files/crop.jpg" } },
    structured,
  ), false);
});

test("拦截原因区分多色款和多件服装", () => {
  const base = project({ garmentImage: "/api/files/main.jpg" });
  const lock = {
    version: "garment-detail-lock-v2", status: "needs_review", sourceImage: "/api/files/main.jpg",
    sourceSignature: "", productType: "裤装", fields: {} as GarmentDetailLock["fields"],
    protectedDetails: [], detailReferences: [], issues: [], lockedAt: "",
  } as GarmentDetailLock;
  assert.equal(singleGarmentCropReason(base, { ...lock, hasMultipleGarments: true }), "garments");
  assert.equal(
    singleGarmentCropReason(base, { ...lock, issues: ["主图为多色款拼图"] }),
    "colorways",
  );
  assert.equal(singleGarmentCropReason(base, lock), undefined);
  const cropped = { ...base, assets: { ...base.assets, garmentCropImage: "/api/files/crop.jpg" } };
  assert.equal(
    singleGarmentCropReason(cropped, { ...lock, hasMultipleGarments: true, issues: ["主图为多色款拼图"] }),
    undefined,
  );
});

test("已确认没有口袋的事实保留，未知和低置信度不能成为硬约束", () => {
  const fields = Object.fromEntries(GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, lockField()])) as GarmentDetailLock["fields"];
  fields.pocketCount = { ...lockField("无"), visibility: "not_applicable" };
  fields.print = { ...lockField("不适用"), visibility: "not_applicable" };
  fields.stitching = { ...lockField("公主线"), confidence: 0.4 };
  fields.buttonCount = { ...lockField("无"), visibility: "not_visible" };
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2", status: "needs_review", sourceImage: "/api/files/main.jpg",
    sourceSignature: "", productType: "上衣", fields, protectedDetails: [], detailReferences: [], issues: [], lockedAt: "",
  };
  const facts = garmentDetailFieldFacts(lock).join("\n");
  assert.match(facts, /口袋数量：无（产品证据已确认不存在，禁止添加）/);
  assert.doesNotMatch(facts, /公主线|扣子数量：|印花：/);
  assert.doesNotMatch(buildGarmentDetailProtectedDetails(lock), /公主线/);
});

test("改变商品类目后不能复用旧的细节识别缓存", () => {
  const p = project({ garmentImage: "/api/files/main.jpg" });
  assert.notEqual(
    garmentDetailSourceSignature(p, p.assets.garmentImage!),
    garmentDetailSourceSignature({ ...p, productType: "连衣裙" }, p.assets.garmentImage!),
  );
});

test("波点等图案款必须完成严格视觉质检", () => {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, lockField()]),
  ) as GarmentDetailLock["fields"];
  fields.print = lockField("满版白色圆形波点");
  const lock: GarmentDetailLock = {
    version: "garment-detail-lock-v2",
    status: "locked",
    sourceImage: "/api/files/crop.jpg",
    sourceSignature: "dots",
    productType: "上衣",
    fields,
    protectedDetails: [],
    detailReferences: [],
    issues: [],
    lockedAt: "",
  };
  assert.equal(requiresStrictGarmentVisualValidation(lock), true);
  fields.print = lockField("无");
  assert.equal(requiresStrictGarmentVisualValidation(lock), false);
});

test("任一关键服装细节不一致会进入 needs_redo", () => {
  const allPassed = {
    singleSourceGarment: true,
    silhouette: true,
    material: true,
    texture: true,
    construction: true,
    details: true,
    color: true,
    buttons: true,
    pockets: true,
    stripesTrimStitching: true,
    graphics: true,
    necklineSleeveHem: true,
    symmetry: true,
    extraDesigns: true,
    missingDesigns: true,
  };
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 96,
      checks: allPassed,
    }),
    "passed",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 96,
      checks: { ...allPassed, buttons: false },
    }),
    "needs_redo",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 96,
      checks: { ...allPassed, singleSourceGarment: false },
    }),
    "needs_redo",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 85,
      checks: allPassed,
    }),
    "needs_review",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 96,
      checks: { ...allPassed, texture: false },
    }),
    "needs_redo",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 96,
      checks: { ...allPassed, details: false },
    }),
    "needs_redo",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 96,
      checks: { ...allPassed, color: false },
    }),
    "needs_redo",
  );
  assert.equal(
    resolveTryonDetailStatus({
      consistent: true,
      score: 94,
      checks: allPassed,
    }),
    "needs_review",
  );
});

test("生成随机种子始终位于方舟兼容的正整数范围", () => {
  for (let index = 0; index < 200; index++) {
    const seed = randomGenerationSeed();
    assert.ok(Number.isInteger(seed));
    assert.ok(seed >= 1 && seed <= MAX_SAFE_GENERATION_SEED);
  }
});

function pocketFields() {
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, lockField()]),
  ) as Record<GarmentDetailLockFieldKey, ReturnType<typeof lockField>>;
  fields.pocketCount = lockField("2个");
  fields.pocketPosition = lockField("前片左右各1，腰线上方");
  fields.pocketShape = lockField("矩形贴袋");
  return fields;
}

test("没有口袋特写或人工确认资料时，识别出的口袋降级为无法确认", () => {
  const result = reconcileUnsupportedPocketClaims({
    fields: pocketFields(),
    protectedDetails: ["2个矩形贴袋在腰线上方", "2颗花形装饰扣"],
    detailReferences: [],
    profile: { reviewStatus: "confirmed", tags: [], attributes: { pocketDetails: "无法从图片确认" } },
  });
  assert.equal(result.fields.pocketCount.visibility, "not_visible");
  assert.equal(result.fields.pocketCount.confidence, 0);
  assert.deepEqual(result.protectedDetails, ["2颗花形装饰扣"]);
  assert.equal(result.issues.length, 1);
  assert.deepEqual(garmentDetailFieldFacts({
    ...({} as GarmentDetailLock),
    fields: result.fields,
  }).filter((line) => line.includes("口袋")), []);
});

test("有口袋特写或人工确认的口袋资料时保留口袋锁定", () => {
  const withCloseup = reconcileUnsupportedPocketClaims({
    fields: pocketFields(),
    protectedDetails: ["2个矩形贴袋在腰线上方"],
    detailReferences: [{ role: "pockets", label: "口袋特写", image: "/api/files/p.jpg", priority: 1 }],
  });
  assert.equal(withCloseup.fields.pocketCount.value, "2个");
  assert.equal(withCloseup.issues.length, 0);
  const withProfile = reconcileUnsupportedPocketClaims({
    fields: pocketFields(),
    protectedDetails: [],
    detailReferences: [],
    profile: { reviewStatus: "confirmed", tags: [], attributes: { pocketDetails: "两个贴袋" } },
  });
  assert.equal(withProfile.fields.pocketShape.value, "矩形贴袋");
});

test("明确无口袋的识别结果不被改动", () => {
  const fields = pocketFields();
  fields.pocketCount = { ...lockField("无"), visibility: "visible" };
  fields.pocketPosition = lockField("无");
  fields.pocketShape = lockField("无");
  const result = reconcileUnsupportedPocketClaims({ fields, protectedDetails: [], detailReferences: [] });
  assert.equal(result.fields.pocketCount.value, "无");
  assert.equal(result.issues.length, 0);
});

test("边缘齿痕作为独立字段进入锁定事实和识别、生成、质检提示词", () => {
  assert.ok(GARMENT_DETAIL_FIELD_KEYS.includes("edgeDetail"));
  const fields = Object.fromEntries(
    GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, { ...lockField("无"), visibility: "not_visible" as const, confidence: 0 }]),
  ) as unknown as Record<GarmentDetailLockFieldKey, ReturnType<typeof lockField>>;
  fields.edgeDetail = lockField("侧缝白色织带，两侧密排小圆齿花边");
  const lock = { fields } as unknown as GarmentDetailLock;
  const facts = garmentDetailFieldFacts(lock).join("\n");
  assert.match(facts, /边缘与微观纹理.*小圆齿花边/);
  const read = (file: string) => fs.readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8");
  assert.match(read("ai/garment-detail-lock.ts"), /edgeDetail：必须放大逐条检查/);
  assert.match(read("ai/prompts/tryon.ts"), /边缘齿痕\/花边/);
  assert.match(read("ai/prompts/consistency.ts"), /边缘齿痕硬门槛/);
});

test("褶痕只按产品图：换装两条路径和质检都带上模特褶裥烫线规则", async () => {
  const { GARMENT_NO_MODEL_FOLDS_RULE } = await import("../src/lib/ai/prompts/garment-one-to-one");
  const { tryonPrompt } = await import("../src/lib/ai/prompts/tryon");
  assert.match(GARMENT_NO_MODEL_FOLDS_RULE, /褶裥.*烫线.*不得复制到新服装上/s);
  assert.match(GARMENT_NO_MODEL_FOLDS_RULE, /产品图里没有褶裥就不能画褶裥/);
  assert.ok(tryonPrompt("裤装", "米白色西装裤", "保持细节").includes(GARMENT_NO_MODEL_FOLDS_RULE));
  const read = (file: string) => fs.readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8");
  assert.match(read("tryon-edit-pipeline.ts"), /GARMENT_NO_MODEL_FOLDS_RULE,\n\s+GARMENT_NO_PHOTO_LIGHTING_RULE/);
  assert.match(read("ai/prompts/consistency.ts"), /褶裥烫线硬门槛/);
});

test("同品类换装：整件重画而不是在原衣上修改，两条路径和质检都带上", async () => {
  const { GARMENT_REPLACE_NOT_EDIT_RULE } = await import("../src/lib/ai/prompts/garment-one-to-one");
  const { tryonPrompt } = await import("../src/lib/ai/prompts/tryon");
  assert.match(GARMENT_REPLACE_NOT_EDIT_RULE, /同一品类.*整件删除后.*重新画一件/s);
  assert.match(GARMENT_REPLACE_NOT_EDIT_RULE, /完全不参考模特原衣/);
  assert.ok(tryonPrompt("上衣", "米白色亮片针织衫", "保持细节").includes(GARMENT_REPLACE_NOT_EDIT_RULE));
  const read = (file: string) => fs.readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8");
  assert.match(read("tryon-edit-pipeline.ts"), /GARMENT_REPLACE_NOT_EDIT_RULE,\n\s+GARMENT_NO_MODEL_FOLDS_RULE/);
  assert.match(read("ai/tryon-subject-fidelity.ts"), /逐部位把结果与第2张产品图对照/);
});
