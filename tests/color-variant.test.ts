import test from "node:test";
import assert from "node:assert/strict";
import {
  buildColorMap,
  colorVariantAnalysisSignature,
  isCurrentColorVariantAnalysis,
  reconcileVariantPrimaryColor,
  referenceNeedsReview,
} from "../src/lib/color-variant-map";
import type { ColorVariantColorProfile } from "../src/lib/db";
import {
  activeIndependentReference,
  resolveRecolorReferenceEvidence,
} from "../src/lib/recolor-reference-source";

test("buildColorMap 从识别结果生成部位颜色映射", () => {
  const profile: ColorVariantColorProfile = {
    primaryColor: "绿色",
    primaryHex: "#2F5B43",
    trimColors: [{ part: "包边", colorName: "黑色", hex: "#000000" }],
    secondaryColors: [{ part: "侧条纹", colorName: "白色", hex: "#FFFFFF" }],
    buttonColors: [{ part: "扣子", colorName: "黑色", hex: "#000000" }],
    printColors: [
      { part: "白色波点", colorName: "奶白色", hex: "#F7F2E8" },
    ],
  };
  const map = buildColorMap(profile);
  assert.equal(map.mainBody, "#2F5B43");
  assert.equal(map["包边"], "#000000");
  assert.equal(map["侧条纹"], "#FFFFFF");
  assert.equal(map.buttons, "#000000");
  assert.equal(map["白色波点"], "#F7F2E8");
});

test("不同颜色款的局部配色档案互相隔离", () => {
  const brown = buildColorMap({
    primaryHex: "#4A2B26",
    printColors: [{ part: "波点", colorName: "奶白", hex: "#F5EFE2" }],
    trimColors: [{ part: "领口", colorName: "深棕", hex: "#2F1917" }],
  });
  const black = buildColorMap({
    primaryHex: "#171717",
    printColors: [{ part: "波点", colorName: "纯白", hex: "#FFFFFF" }],
    trimColors: [{ part: "领口", colorName: "黑色", hex: "#171717" }],
  });
  assert.deepEqual(brown, {
    mainBody: "#4A2B26",
    领口: "#2F1917",
    波点: "#F5EFE2",
  });
  assert.deepEqual(black, {
    mainBody: "#171717",
    领口: "#171717",
    波点: "#FFFFFF",
  });
});

test("buildColorMap 无主色 HEX 时回退到颜色名称", () => {
  const map = buildColorMap({ primaryColor: "米白" });
  assert.equal(map.mainBody, "米白");
});

test("buildColorMap 用用户选定基本色锁定主体并保留照片局部配色", () => {
  const map = buildColorMap(
    {
      primaryColor: "深炭灰色",
      primaryHex: "#3A3A3A",
      secondaryColors: [
        { part: "下摆条纹", colorName: "酒红色", hex: "#7A2E3A" },
      ],
      trimColors: [{ part: "领口罗纹", colorName: "深炭灰色", hex: "#3B3B3B" }],
    },
    { name: "纯黑色", hex: "#1A1A1A" },
  );
  assert.equal(map.mainBody, "#1A1A1A");
  assert.equal(map["领口罗纹"], "#1A1A1A");
  assert.equal(map["下摆条纹"], "#7A2E3A");
});

test("色款分析签名包含用户基本色，改色后不会命中旧缓存", () => {
  const images = [{ id: "primary", hash: "same-image" }];
  assert.notEqual(
    colorVariantAnalysisSignature(images, {
      name: "纯黑色",
      hex: "#1A1A1A",
    }),
    colorVariantAnalysisSignature(images, {
      name: "米白色",
      hex: "#F5F3EE",
    }),
  );
});

test("buildColorMap 同一部位多道颜色按顺序编号保留", () => {
  const profile: ColorVariantColorProfile = {
    primaryColor: "米白",
    primaryHex: "#F5F3ED",
    secondaryColors: [
      { part: "下摆条纹", colorName: "深蓝色", hex: "#1C2F47" },
      { part: "下摆条纹", colorName: "酒红色", hex: "#6B2C3A" },
      { part: "袖口条纹", colorName: "深蓝色", hex: "#1C2F47" },
    ],
  };
  const map = buildColorMap(profile);
  assert.equal(map["下摆条纹"], "#1C2F47");
  assert.equal(map["下摆条纹2"], "#6B2C3A");
  assert.equal(map["袖口条纹"], "#1C2F47");
});

test("referenceNeedsReview 在存在冲突时返回 true", () => {
  assert.equal(
    referenceNeedsReview({ conflicts: ["主色一张偏绿一张偏蓝"] }),
    true,
  );
});

test("referenceNeedsReview 在置信度过低时返回 true", () => {
  assert.equal(referenceNeedsReview({ confidence: 0.4 }), true);
});

test("referenceNeedsReview 无冲突且高置信度时返回 false", () => {
  assert.equal(referenceNeedsReview({ confidence: 0.9, conflicts: [] }), false);
  assert.equal(referenceNeedsReview(undefined), false);
});

test("单独上传的颜色款参考图完全覆盖共享颜色参考", () => {
  const referenceImages = [
    {
      id: "support",
      path: "/api/files/green-detail.jpg",
      hash: "support",
      role: "supporting" as const,
      isPrimary: false,
      uploadedAt: "2026-09-15T00:00:00.000Z",
    },
    {
      id: "primary",
      path: "/api/files/green-primary.jpg",
      hash: "primary",
      role: "primary" as const,
      isPrimary: true,
      uploadedAt: "2026-09-15T00:00:00.000Z",
    },
  ];
  const evidence = resolveRecolorReferenceEvidence(
    {
      id: "green",
      name: "旧共享绿色",
      hex: "#123456",
      cropImage: "/api/files/shared-green.jpg",
      status: "ready",
      referenceImages,
      referenceAnalysisSignature:
        colorVariantAnalysisSignature([referenceImages[1]]),
      colorProfile: {
        primaryColor: "墨绿色",
        primaryHex: "#234B36",
        confidence: 0.92,
      },
      colorMap: { mainBody: "#234B36", 包边: "#F5F0E6" },
    },
    "/api/files/global-crop.jpg",
  );
  assert.equal(evidence.mode, "independent");
  assert.deepEqual(evidence.images, ["/api/files/green-primary.jpg"]);
  assert.equal(evidence.images.includes("/api/files/global-crop.jpg"), false);
  assert.equal(evidence.images.includes("/api/files/shared-green.jpg"), false);
  assert.equal(evidence.promptColorName, "墨绿色");
  assert.equal(evidence.promptHex, "#234B36");
});

test("没有单独参考图时沿用共享色款裁图并锁定同款结构", () => {
  const evidence = resolveRecolorReferenceEvidence(
    {
      id: "beige",
      name: "米色",
      hex: "#E8DCC8",
      cropImage: "/api/files/beige-crop.jpg",
      status: "ready",
      designDetails: ["共享图疑似有不同口袋"],
      structureMode: "same_style",
    },
    "/api/files/global-crop.jpg",
  );
  assert.equal(evidence.mode, "shared");
  assert.deepEqual(evidence.images, ["/api/files/beige-crop.jpg"]);
  assert.equal(evidence.structureMode, "same_style");
  assert.deepEqual(evidence.structureDifferences, []);
  assert.equal(evidence.mainColorAuthority, "reference");
  assert.equal(evidence.promptColorName, "当前参考图主体色");
  assert.deepEqual(evidence.colorMap, { mainBody: "#E8DCC8" });
});

test("只确认裁图和同款结构不得把 AI HEX 冒充成人工选色", () => {
  const evidence = resolveRecolorReferenceEvidence({
    id: "taupe",
    name: "驼色",
    hex: "#C9A882",
    baseHex: "#C9A882",
    cropImage: "/api/files/taupe-crop.jpg",
    manualReviewConfirmed: true,
    status: "ready",
  });
  assert.equal(evidence.mode, "shared");
  assert.equal(evidence.mainColorAuthority, "reference");
  assert.equal(evidence.promptColorName, "当前参考图主体色");
  assert.equal(evidence.promptHex, "#C9A882");
});

test("共享参考款人工改主体色后仍保留已确认的局部配色", () => {
  const evidence = resolveRecolorReferenceEvidence({
    id: "green",
    name: "墨绿色",
    userConfirmedName: "墨绿色",
    userConfirmedHex: "#234B36",
    hex: "#234B36",
    cropImage: "/api/files/green-crop.jpg",
    colorMap: { mainBody: "#456B52", 刺绣: "#F4E9D3" },
    status: "ready",
  });
  assert.equal(evidence.mainColorAuthority, "selected");
  assert.deepEqual(evidence.colorMap, {
    mainBody: "#234B36",
    刺绣: "#F4E9D3",
  });
});

test("AI 观察到的疑似设计差异不能自动解除同款结构锁", () => {
  const referenceImages = [
    {
      id: "primary",
      path: "/api/files/black.jpg",
      hash: "black",
      role: "primary" as const,
      isPrimary: true,
      uploadedAt: "2026-09-15T00:00:00.000Z",
    },
  ];
  const evidence = resolveRecolorReferenceEvidence({
    id: "black",
    name: "黑色",
    status: "ready",
    referenceImages,
    referenceAnalysisSignature: colorVariantAnalysisSignature(referenceImages),
    colorProfile: {
      primaryColor: "纯黑色",
      designDifferences: ["下摆为红白双条纹"],
      confidence: 0.9,
      conflicts: [],
    },
    designOverrides: ["下摆为红白双条纹"],
    referenceNeedsReview: false,
  });
  assert.equal(evidence.structureMode, "same_style");
  assert.deepEqual(evidence.structureDifferences, []);
  assert.equal(evidence.structureDifferenceConfidence, 0);
});

test("旧版错误颜色分析不得进入新的复色生成", () => {
  assert.equal(isCurrentColorVariantAnalysis("primary:old-hash"), false);
  const evidence = resolveRecolorReferenceEvidence({
    id: "black",
    name: "纯黑色",
    hex: "#1A1A1A",
    status: "ready",
    referenceImages: [
      {
        id: "primary",
        path: "/api/files/black.jpg",
        hash: "black",
        role: "primary",
        isPrimary: true,
        uploadedAt: "2026-09-15T00:00:00.000Z",
      },
    ],
    referenceAnalysisSignature: "primary:old-hash",
    colorProfile: {
      primaryColor: "米白色",
      primaryHex: "#F5F3EE",
      confidence: 0.95,
    },
    colorMap: { mainBody: "#F5F3EE" },
    designOverrides: ["米白色主体"],
  });
  assert.equal(evidence.promptColorName, "以当前唯一参考图为准");
  assert.equal(evidence.promptHex, "");
  assert.deepEqual(evidence.colorMap, {});
  assert.deepEqual(evidence.designDetails, []);
});

test("人工取色覆盖独立参考图旧主体色并保留局部配色", () => {
  const referenceImages = [
    {
      id: "primary",
      path: "/api/files/black.jpg",
      hash: "black",
      role: "primary" as const,
      isPrimary: true,
      uploadedAt: "2026-09-15T00:00:00.000Z",
    },
  ];
  const evidence = resolveRecolorReferenceEvidence({
    id: "black",
    name: "纯黑色",
    userConfirmedName: "纯黑色",
    userConfirmedHex: "#1A1A1A",
    baseHex: "#1A1A1A",
    hex: "#1A1A1A",
    status: "ready",
    referenceImages,
    referenceAnalysisSignature: colorVariantAnalysisSignature(referenceImages),
    colorProfile: {
      primaryColor: "深炭灰色",
      primaryHex: "#3A3A3A",
      secondaryColors: [
        { part: "下摆条纹", colorName: "酒红色", hex: "#7A2E3A" },
      ],
      confidence: 0.94,
    },
    colorMap: {
      mainBody: "#3A3A3A",
      下摆条纹: "#7A2E3A",
    },
  });
  assert.equal(evidence.mainColorAuthority, "selected");
  assert.equal(evidence.promptColorName, "纯黑色");
  assert.equal(evidence.promptHex, "#1A1A1A");
  assert.equal(evidence.colorMap.mainBody, "#1A1A1A");
  assert.equal(evidence.colorMap["下摆条纹"], "#7A2E3A");
});

test("整体取色模式完全忽略旧参考图和旧局部配色", () => {
  const evidence = resolveRecolorReferenceEvidence({
    id: "ivory",
    name: "象牙白",
    userConfirmedName: "象牙白",
    userConfirmedHex: "#F3F0E7",
    baseHex: "#F3F0E7",
    hex: "#F3F0E7",
    colorSelectionMode: "uniform_override",
    status: "ready",
    cropImage: "/api/files/old-black-crop.jpg",
    referenceImages: [
      {
        id: "old-black",
        path: "/api/files/old-black.jpg",
        hash: "old-black",
        role: "primary",
        isPrimary: true,
        uploadedAt: "2026-09-15T00:00:00.000Z",
      },
    ],
    colorMap: { mainBody: "#F3F0E7" },
    colorRegions: [],
    isUniformColor: true,
  });
  assert.equal(evidence.mode, "selected");
  assert.deepEqual(evidence.images, []);
  assert.equal(evidence.primaryImage, undefined);
  assert.equal(evidence.promptColorName, "象牙白");
  assert.equal(evidence.promptHex, "#F3F0E7");
  assert.deepEqual(evidence.colorMap, { mainBody: "#F3F0E7" });
  assert.equal(evidence.mainColorAuthority, "selected");
  assert.equal(evidence.requiresImageReference, false);
});

test("primaryReferenceId 决定唯一生效图，其他图只保留历史", () => {
  const color = {
    id: "black",
    name: "黑色",
    status: "ready" as const,
    primaryReferenceId: "new",
    referenceImages: [
      {
        id: "old",
        path: "/api/files/old-white.jpg",
        hash: "old",
        role: "supporting" as const,
        isPrimary: false,
        uploadedAt: "2026-09-14T00:00:00.000Z",
      },
      {
        id: "new",
        path: "/api/files/new-black.jpg",
        hash: "new",
        role: "primary" as const,
        isPrimary: true,
        uploadedAt: "2026-09-16T00:00:00.000Z",
      },
    ],
  };
  assert.equal(activeIndependentReference(color)?.id, "new");
  assert.deepEqual(resolveRecolorReferenceEvidence(color).images, [
    "/api/files/new-black.jpg",
  ]);
});

test("复杂款没有独立图时可使用共享参考图，完全无图才禁止猜色", () => {
  const complex = resolveRecolorReferenceEvidence(
    {
      id: "striped",
      name: "黑白条纹",
      hex: "#111111",
      status: "ready",
      colorRegions: [
        { part: "侧条纹", colorName: "白色", hex: "#FFFFFF", confidence: 1 },
      ],
    },
    "/api/files/shared-striped.jpg",
  );
  assert.equal(complex.mode, "shared");
  assert.equal(complex.requiresImageReference, false);
  const complexWithoutImage = resolveRecolorReferenceEvidence({
    id: "striped-without-image",
    name: "黑白条纹",
    hex: "#111111",
    status: "ready",
    colorRegions: [
      { part: "侧条纹", colorName: "白色", hex: "#FFFFFF", confidence: 1 },
    ],
  });
  assert.equal(complexWithoutImage.requiresImageReference, true);
  const simple = resolveRecolorReferenceEvidence({
    id: "plain",
    name: "纯黑色",
    userConfirmedName: "纯黑色",
    userConfirmedHex: "#111111",
    status: "ready",
  });
  assert.equal(simple.mode, "selected");
  assert.equal(simple.requiresImageReference, false);
  assert.equal(simple.mainColorAuthority, "selected");
});

test("远程识别误读为底图白色时由当前参考图本地主色纠正", () => {
  const corrected = reconcileVariantPrimaryColor(
    { primaryColor: "米白色", primaryHex: "#F5F3EE", confidence: 0.95 },
    { hex: "#424345", pixelRatio: 0.53, confidence: 1 },
    { hex: "#F0EEE8", pixelRatio: 0.5, confidence: 1 },
  );
  assert.equal(corrected.primaryHex, "#424345");
  assert.notEqual(corrected.primaryColor, "米白色");
});
