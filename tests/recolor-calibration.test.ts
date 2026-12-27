import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  autoSampleVariantZonesFromReference,
  buildInitialCalibratedPalette,
  buildRecolorAcceptanceReport,
  computeReferenceSignature,
  detectZoneColorAmbiguity,
  evaluateCrossPoseConsistency,
  evaluatePoseRecolorAcceptance,
  mergeReestimatedZoneSpecs,
  provisionalZonesBlockingBatch,
  renderZonedTexturePreservingRecolor,
  sampleReferenceMidtoneAtPoints,
  type RecolorZoneKey,
  type ZoneTargetColorSpec,
} from "../src/lib/recolor-calibration";
import type { TargetColor } from "../src/lib/db";

/**
 * 构造带针织竖纹质感、褶皱明暗、酒红主体、白色胸前条纹/门襟/裤脚条纹和金色纽扣的测试底图（240x360）。
 */
async function createKnitSetFixture(
  width = 240,
  height = 360,
  lightBias = 0,
): Promise<{
  basePng: Buffer;
  masks: Partial<Record<RecolorZoneKey, Buffer>>;
}> {
  const rgba = Buffer.alloc(width * height * 4);
  const maskBits: Record<RecolorZoneKey, Buffer> = {
    top_body: Buffer.alloc(width * height * 4),
    bottom_body: Buffer.alloc(width * height * 4),
    chest_stripe: Buffer.alloc(width * height * 4),
    neckline_trim: Buffer.alloc(width * height * 4),
    placket: Buffer.alloc(width * height * 4),
    hem_stripe: Buffer.alloc(width * height * 4),
  };

  const mark = (z: RecolorZoneKey, o: number) => {
    maskBits[z][o] = 255;
    maskBits[z][o + 1] = 255;
    maskBits[z][o + 2] = 255;
    maskBits[z][o + 3] = 255;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      // 柔和墙面背景（保护区）
      let r = 232;
      let g = 230;
      let b = 225;

      const inGarment = x >= 56 && x <= 184 && y >= 48 && y <= 324;
      if (inGarment) {
        // 针织竖纹高频纹理 + 自然褶皱大面明暗
        const rib = (x % 3 === 0 ? 7 : x % 3 === 1 ? -5 : 1);
        const fold = Math.round(Math.sin((x - 56) / 14) * 14 + lightBias);
        const isPlacket = x >= 112 && x <= 128 && y >= 62 && y <= 172;
        const isNeckline = y >= 48 && y < 62 && x >= 88 && x <= 152;
        const isChestStripe =
          !isPlacket &&
          y >= 80 &&
          y <= 152 &&
          ((y >= 88 && y <= 98) ||
            (y >= 112 && y <= 122) ||
            (y >= 136 && y <= 146));
        const isHemStripe = y >= 302 && y <= 314;
        const isButton =
          isPlacket &&
          [84, 114, 144].some((by) => Math.hypot(x - 120, y - by) <= 5);

        if (isButton) {
          // 金色纽扣：保护区，绝不改色
          r = 198;
          g = 166;
          b = 82;
        } else if (isNeckline || isPlacket || isChestStripe || isHemStripe) {
          // 浅米白针织条纹/包边/门襟
          r = Math.max(0, Math.min(255, 232 + fold + rib));
          g = Math.max(0, Math.min(255, 229 + fold + rib));
          b = Math.max(0, Math.min(255, 222 + fold + rib));
          if (isNeckline) mark("neckline_trim", o);
          else if (isPlacket) mark("placket", o);
          else if (isChestStripe) mark("chest_stripe", o);
          else mark("hem_stripe", o);
        } else {
          // 酒红针织主体（上衣 y<=172，裤身 y>172）
          r = Math.max(0, Math.min(255, 110 + fold + rib));
          g = Math.max(0, Math.min(255, 36 + Math.round(fold * 0.4) + rib));
          b = Math.max(0, Math.min(255, 52 + Math.round(fold * 0.5) + rib));
          if (y <= 172) mark("top_body", o);
          else mark("bottom_body", o);
        }
      }

      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }

  const basePng = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const masks: Partial<Record<RecolorZoneKey, Buffer>> = {};
  for (const [k, buf] of Object.entries(maskBits)) {
    masks[k as RecolorZoneKey] = await sharp(buf, {
      raw: { width, height, channels: 4 },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
  }
  return { basePng, masks };
}

test("易混色待确认标记 + 重估色保留人工锁定值 + 多点中间调取色", async () => {
  // 米白/浅卡其易混
  assert.match(detectZoneColorAmbiguity("#DCDAD1", "米白色") || "", /待确认/);
  // 藏蓝/黑色易混
  assert.match(detectZoneColorAmbiguity("#1E2B4F", "藏蓝色") || "", /待确认/);

  const color: TargetColor = {
    id: "c1",
    name: "米白色",
    hex: "#DCDAD1",
    status: "ready",
  };
  const palette = buildInitialCalibratedPalette(color);
  palette.zones.top_body.targetHex = "#ECE8DF";
  palette.zones.top_body.manualLocked = true;
  palette.zones.top_body.status = "confirmed";

  const merged = mergeReestimatedZoneSpecs(palette.zones, {
    top_body: { hex: "#C8BFA8" },
    bottom_body: { hex: "#EAE6DC" },
  });
  // 人工锁定的上衣主体必须保留 #ECE8DF，不被重估色覆盖
  assert.equal(merged.top_body.targetHex, "#ECE8DF");
  assert.equal(merged.top_body.manualLocked, true);
  // 未锁定的裤身允许更新预估值
  assert.equal(merged.bottom_body.targetHex, "#EAE6DC");

  // 多点取样避开强反光/阴影
  const swatch = await sharp({
    create: {
      width: 60,
      height: 60,
      channels: 4,
      background: { r: 220, g: 218, b: 209, alpha: 255 },
    },
  })
    .png()
    .toBuffer();
  const sampled = await sampleReferenceMidtoneAtPoints({
    referenceBuffer: swatch,
    points: [
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.7 },
    ],
  });
  assert.equal(sampled.hex, "#DCDAD1");
  assert.equal(sampled.samplePoints.length, 2);
});

test("R19589 酒红→米白主体 + 浅条纹→深条纹，及藏蓝款对照：保质感、不串色、保护区 0 像素差异", async () => {
  const { basePng, masks } = await createKnitSetFixture();

  // 1. 米白主体 (#E6E2D8) + 深色条纹/包边/门襟 (#232732)
  const offWhiteColor: TargetColor = {
    id: "offwhite",
    name: "米白色",
    hex: "#E6E2D8",
    userConfirmedHex: "#E6E2D8",
    status: "ready",
    colorRegions: [
      { part: "胸部条纹1", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
      { part: "领口包边", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
      { part: "门襟包边", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
      { part: "裤脚条纹1", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
    ],
  };
  const offWhitePalette = buildInitialCalibratedPalette(offWhiteColor);
  const offWhiteRender = await renderZonedTexturePreservingRecolor({
    baseBuffer: basePng,
    zoneMasks: masks,
    zones: offWhitePalette.zones,
    featherRadius: 2,
  });
  assert.equal(offWhiteRender.outsideDiffPixels, 0, "保护区（含背景与金扣）必须 0 像素差异");

  const offWhiteCheck = await evaluatePoseRecolorAcceptance({
    slot: 1,
    outputUrl: "/api/files/test/offwhite_p1.png",
    baseBuffer: basePng,
    outputBuffer: offWhiteRender.pngBuffer,
    zoneMasks: masks,
    zones: offWhitePalette.zones,
  });
  assert.equal(offWhiteCheck.outsideDiffPixels, 0);
  assert.equal(offWhiteCheck.status, "passed", `米白款验收应通过：${offWhiteCheck.issues.join("；")}`);
  const topTex = offWhiteCheck.textureChecks.find((t) => t.zone === "top_body")!;
  assert.ok(topTex.textureRetentionRatio >= 0.7, `米白主体针织布纹保留率应 >= 0.7，实际 ${topTex.textureRetentionRatio}`);
  assert.ok(topTex.highlightClipRatio < 0.05, "米白亮部不能过曝成一片白");

  // 2. 藏蓝款对照 (#1E2B4F) + 白色条纹 (#F2F1EC)
  const navyColor: TargetColor = {
    id: "navy",
    name: "藏蓝色",
    hex: "#1E2B4F",
    userConfirmedHex: "#1E2B4F",
    status: "ready",
    colorRegions: [
      { part: "胸部条纹1", colorName: "米白", hex: "#F2F1EC", confidence: 0.9 },
      { part: "领口包边", colorName: "米白", hex: "#F2F1EC", confidence: 0.9 },
      { part: "门襟包边", colorName: "米白", hex: "#F2F1EC", confidence: 0.9 },
      { part: "裤脚条纹1", colorName: "米白", hex: "#F2F1EC", confidence: 0.9 },
    ],
  };
  const navyPalette = buildInitialCalibratedPalette(navyColor);
  const navyRender = await renderZonedTexturePreservingRecolor({
    baseBuffer: basePng,
    zoneMasks: masks,
    zones: navyPalette.zones,
    featherRadius: 2,
  });
  assert.equal(navyRender.outsideDiffPixels, 0);
  const navyCheck = await evaluatePoseRecolorAcceptance({
    slot: 1,
    outputUrl: "/api/files/test/navy_p1.png",
    baseBuffer: basePng,
    outputBuffer: navyRender.pngBuffer,
    zoneMasks: masks,
    zones: navyPalette.zones,
  });
  assert.equal(navyCheck.status, "passed", `藏蓝款验收应通过：${navyCheck.issues.join("；")}`);
});

test("三姿势一致性检查：同套锁定目标色三姿一致；单姿裤身偏黄时准确点名姿势 2 裤身", async () => {
  const poses = await Promise.all([
    createKnitSetFixture(240, 360, -4),
    createKnitSetFixture(240, 360, 0),
    createKnitSetFixture(240, 360, 4),
  ]);
  const baseSpec: ZoneTargetColorSpec = {
    zone: "top_body",
    label: "上衣主体",
    targetHex: "#E6E2D8",
    colorName: "米白色",
    sourceKind: "manual_confirmed",
    sourceLabel: "人工确认锁定",
    status: "confirmed",
    luminanceShift: 0,
    saturationShift: 0,
    hueShift: 0,
    manualLocked: true,
  };
  const zones: Record<RecolorZoneKey, ZoneTargetColorSpec> = {
    top_body: baseSpec,
    bottom_body: { ...baseSpec, zone: "bottom_body", label: "裤身" },
    chest_stripe: { ...baseSpec, zone: "chest_stripe", label: "胸前条纹", targetHex: "#232732" },
    neckline_trim: { ...baseSpec, zone: "neckline_trim", label: "领口包边", targetHex: "#232732" },
    placket: { ...baseSpec, zone: "placket", label: "门襟", targetHex: "#232732" },
    hem_stripe: { ...baseSpec, zone: "hem_stripe", label: "裤脚条纹", targetHex: "#232732" },
  };

  // 正常三姿：使用同一套锁定配色，三姿一致通过
  const checksOk = [];
  for (let i = 0; i < 3; i++) {
    const rendered = await renderZonedTexturePreservingRecolor({
      baseBuffer: poses[i].basePng,
      zoneMasks: poses[i].masks,
      zones,
    });
    checksOk.push(
      await evaluatePoseRecolorAcceptance({
        slot: i + 1,
        outputUrl: `/api/files/test/p${i + 1}.png`,
        baseBuffer: poses[i].basePng,
        outputBuffer: rendered.pngBuffer,
        zoneMasks: poses[i].masks,
        zones,
      }),
    );
  }
  const okReport = buildRecolorAcceptanceReport({
    referenceStandardKind: "color_card",
    hasManualLocks: true,
    poses: checksOk,
  });
  assert.equal(okReport.overallStatus, "passed");

  // 故意让姿势 2 的裤身严重偏黄（#D4B86A），验证跨姿势验收能准确指出「姿势 2 的裤身偏暖/偏黄」
  const driftedRender = await renderZonedTexturePreservingRecolor({
    baseBuffer: poses[1].basePng,
    zoneMasks: poses[1].masks,
    zones,
    poseOverrides: { bottom_body: { targetHex: "#D4B86A" } },
  });
  const driftedPose2 = await evaluatePoseRecolorAcceptance({
    slot: 2,
    outputUrl: "/api/files/test/p2_drift.png",
    baseBuffer: poses[1].basePng,
    outputBuffer: driftedRender.pngBuffer,
    zoneMasks: poses[1].masks,
    zones,
  });
  const cross = evaluateCrossPoseConsistency([checksOk[0], driftedPose2, checksOk[2]]);
  const bottomCross = cross.find((c) => c.zone === "bottom_body")!;
  assert.equal(bottomCross.passed, false);
  assert.deepEqual(bottomCross.outlierSlots, [2]);
  assert.match(bottomCross.issues[0], /姿势 2 的裤身.*偏暖/);
});

test("叠挂合照多部位像素取色：避开衣架与相邻款、缓存签名隔离重算、暂定色批量门禁", async () => {
  // 构造左右叠挂两款（左：米白+黑条纹，右：藏蓝+白条纹，顶部有木色衣架）
  const w = 240;
  const h = 300;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r = 180;
      let g = 148;
      let b = 104; // 顶部衣架区 y < 36
      if (y >= 36) {
        const isStripe = (y >= 90 && y <= 104) || (y >= 118 && y <= 132) || (y >= 264 && y <= 278);
        if (x < 120) {
          // 左侧：米白主体 + 深黑条纹
          r = isStripe ? 34 : 236;
          g = isStripe ? 36 : 234;
          b = isStripe ? 44 : 226;
        } else {
          // 右侧：藏蓝主体 + 白色条纹
          r = isStripe ? 244 : 30;
          g = isStripe ? 243 : 43;
          b = isStripe ? 238 : 79;
        }
      }
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  const groupPhoto = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
    .png()
    .toBuffer();

  const offWhiteInit = buildInitialCalibratedPalette({
    id: "ow",
    name: "米白色",
    hex: "#DCDAD1",
    status: "ready",
  });
  // 人工锁定上衣主体为 #EFECE4，验证重新取色时保留人工值
  offWhiteInit.zones.top_body.targetHex = "#EFECE4";
  offWhiteInit.zones.top_body.manualLocked = true;
  offWhiteInit.zones.top_body.status = "confirmed";

  const sampled = await autoSampleVariantZonesFromReference({
    referenceBuffer: groupPhoto,
    cropRegion: { x: 0, y: 0, width: 0.49, height: 1 },
    currentZones: offWhiteInit.zones,
  });
  assert.equal(sampled.zones.top_body.targetHex, "#EFECE4", "人工锁定值必须保留");
  assert.equal(sampled.zones.bottom_body.targetHex, "#ECEAE2", "裤身应精准取到米白且避开衣架与右侧藏蓝");
  assert.equal(sampled.zones.chest_stripe.targetHex, "#22242C", "胸前条纹应取到深色条纹");

  // 缓存签名：更换一款参考图只改变该款签名，不影响其他款
  const sigA1 = computeReferenceSignature("/api/files/R19589/ref_a_v1.jpg");
  const sigA2 = computeReferenceSignature("/api/files/R19589/ref_a_v2.jpg");
  const sigB = computeReferenceSignature("/api/files/R19589/ref_b.jpg");
  assert.notEqual(sigA1, sigA2);
  assert.equal(sigB, computeReferenceSignature("/api/files/R19589/ref_b.jpg"));

  // 暂定色批量门禁：暂定推测色可用于单张预览，批量应用前必须拦截
  sampled.zones.placket.status = "provisional";
  sampled.zones.placket.manualLocked = false;
  const blocked = provisionalZonesBlockingBatch(sampled.zones);
  assert.ok(blocked.length >= 1);
  assert.ok(blocked.some((z) => z.zone === "placket"));
});

test("三张不同遮挡姿势（包遮挡下摆、手机遮挡胸口）：独立保护区 0 像素改动且跨姿配色一致", async () => {
  const poses = await Promise.all([
    createKnitSetFixture(240, 360, -2),
    createKnitSetFixture(240, 360, 0),
    createKnitSetFixture(240, 360, 2),
  ]);

  // 为姿势 2 加右下角编织包保护蒙版，为姿势 3 加胸口手机/手部保护蒙版
  const makeProtectBox = async (x0: number, y0: number, x1: number, y1: number) => {
    const buf = Buffer.alloc(240 * 360 * 4);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = (y * 240 + x) * 4;
        buf[o] = 255;
        buf[o + 1] = 255;
        buf[o + 2] = 255;
        buf[o + 3] = 255;
      }
    }
    return sharp(buf, { raw: { width: 240, height: 360, channels: 4 } }).png().toBuffer();
  };

  const protectMasks = [
    undefined,
    await makeProtectBox(130, 210, 190, 320), // 姿势 2：包遮挡右裤腿
    await makeProtectBox(95, 75, 145, 130), // 姿势 3：手机/手遮挡胸口
  ];

  const palette = buildInitialCalibratedPalette({
    id: "ow",
    name: "米白色",
    hex: "#E6E2D8",
    userConfirmedHex: "#E6E2D8",
    status: "ready",
    colorRegions: [
      { part: "胸部条纹1", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
      { part: "领口包边", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
      { part: "门襟包边", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
      { part: "裤脚条纹1", colorName: "深炭黑", hex: "#232732", confidence: 0.9 },
    ],
  });

  const checks = [];
  for (let i = 0; i < 3; i++) {
    const res = await renderZonedTexturePreservingRecolor({
      baseBuffer: poses[i].basePng,
      zoneMasks: poses[i].masks,
      protectMaskBuffer: protectMasks[i],
      zones: palette.zones,
    });
    assert.equal(res.outsideDiffPixels, 0, `姿势 ${i + 1} 保护区（含遮挡物）必须 0 像素改动`);
    checks.push(
      await evaluatePoseRecolorAcceptance({
        slot: i + 1,
        outputUrl: `/api/files/test/occ_p${i + 1}.png`,
        baseBuffer: poses[i].basePng,
        outputBuffer: res.pngBuffer,
        zoneMasks: poses[i].masks,
        protectMaskBuffer: protectMasks[i],
        zones: palette.zones,
      }),
    );
  }
  const cross = evaluateCrossPoseConsistency(checks);
  assert.ok(cross.every((c) => c.passed), "不同遮挡下的三姿势配色应保持一致");
});
