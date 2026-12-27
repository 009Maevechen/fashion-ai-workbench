import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import {
  deltaE00,
  detectAmbiguousColorPair,
  hexDeltaE00,
  hexToLab,
} from "../src/lib/color-delta-e00";
import {
  deriveRecolorExecutionMode,
  ensureColorVariantPlan,
  groupRegionsForDisplay,
  makeSwatch,
  mergeDetectedRegionsWithExisting,
  type RecolorRegionPlanItem,
} from "../src/lib/recolor-region-plan";
import {
  buildRecolorTask,
  recolorTaskRules,
} from "../src/lib/recolor-task";
import { resolveRecolorReferenceEvidence } from "../src/lib/recolor-reference-source";
import {
  buildReferenceForegroundMask,
  decodeOriginalSrgbForSampling,
  sampleRegionFromDecodedImage,
} from "../src/lib/recolor-pixel-sampler";
import {
  compositeAlignedRecolorOutput,
  renderLocalTexturePreservingRecolor,
} from "../src/lib/recolor-texture-engine";
import { checkRecolorWithRegionPlan } from "../src/lib/recolor-color-check";
import type { TargetColor } from "../src/lib/db";

test("CIEDE2000 数值准确并自动识别纯黑/深藏青与米白/浅杏歧义", () => {
  assert.equal(hexDeltaE00("#9D101F", "#9D101F"), 0);
  const redVsCyan = hexDeltaE00("#9D101F", "#80D8D8");
  assert.ok(redVsCyan > 50);

  const blackNavy = detectAmbiguousColorPair("#1A1F2E", "纯黑色");
  assert.equal(blackNavy.ambiguous, true);
  assert.equal(blackNavy.candidates?.length, 2);

  const creamApricot = detectAmbiguousColorPair("#EAE0D0", "米白色");
  assert.equal(creamApricot.ambiguous, true);
  assert.equal(creamApricot.candidates?.length, 2);

  const pureRed = detectAmbiguousColorPair("#9D101F", "正红色");
  assert.equal(pureRed.ambiguous, false);
});

test("ZM11829 正红色与纯黑色：人工主体色严格优先于局部AI色且不破坏提花与参考图列表", () => {
  const zm11829Red: TargetColor = {
    id: "7d47375d-5f1c-4f28-954f-f47fef42a112",
    name: "正红色",
    hex: "#9D101F",
    baseHex: "#9D101F",
    userConfirmedName: "正红色",
    userConfirmedHex: "#9D101F",
    colorSelectionMode: "uniform_override",
    cropImage: "/api/files/ZM11829/source/colors/red-crop.jpg",
    partRecolor: {
      enabled: true,
      parts: [
        { part: "body", location: "衣身主体色", colorName: "正红色", hex: "#C8232C", confidence: 0.92, source: "ai", confirmed: false },
        { part: "stripe", location: "胸部横向提花条纹区域底色", colorName: "灰白色", hex: "#E0DDD8", confidence: 0.9, source: "ai", confirmed: false },
      ],
    },
    status: "ready",
  };

  const plan = ensureColorVariantPlan(zm11829Red);
  assert.equal(plan.mode, "body_and_parts");
  const body = plan.regions.find((r) => r.part === "body")!;
  const stripe = plan.regions.find((r) => r.part === "stripe")!;
  assert.equal(body.targetColor.hex, "#9D101F");
  assert.equal(body.colorSource, "manual_main");
  // 人工指定主体色不得把提花条纹底带覆写成 #9D101F
  assert.equal(stripe.targetColor.hex, "#E0DDD8");

  const evidence = resolveRecolorReferenceEvidence(zm11829Red);
  assert.equal(evidence.images.length, 1);

  const task = buildRecolorTask(zm11829Red, "上衣");
  assert.equal(task.executionMode, "body_and_parts");
  assert.equal(task.partOnly, false);
  assert.equal(task.mainColor.hex, "#9D101F");
  assert.equal(task.referenceImages.length, 1);
  const rules = recolorTaskRules(task);
  assert.doesNotMatch(rules, /主体不在局部清单中时不得改主体色/);
  assert.match(rules, /#9D101F/);
  assert.match(rules, /#E0DDD8/);
});

test("ZM11832 仅领口/袖口/下摆改色：自动判定 part_only 并锁定衣身主体", () => {
  const zm11832: TargetColor = {
    id: "color-trim-only",
    name: "红边款",
    status: "ready",
    partRecolor: {
      enabled: true,
      parts: [
        { part: "collar", location: "圆领罗纹", colorName: "正红色", hex: "#C81D25", confidence: 0.92, source: "ai", confirmed: true },
        { part: "cuff", location: "袖口", colorName: "正红色", hex: "#C81D25", confidence: 0.9, source: "ai", confirmed: true },
        { part: "hem", location: "下摆", colorName: "正红色", hex: "#C81D25", confidence: 0.88, source: "ai", confirmed: true },
      ],
    },
  };
  const plan = ensureColorVariantPlan(zm11832);
  assert.equal(plan.mode, "part_only");
  const groups = groupRegionsForDisplay(plan.regions);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].isGrouped, true);
  assert.equal(groups[0].items.length, 3);

  const task = buildRecolorTask(zm11832, "上衣");
  assert.equal(task.partOnly, true);
  assert.equal(task.executionMode, "part_only");
});

test("重新自动识别保留用户已锁定区域和已取消区域，不被静默覆盖", () => {
  const prevLocked: RecolorRegionPlanItem = {
    regionId: "collar_locked",
    part: "collar",
    location: "圆领",
    originalColor: makeSwatch("米白", "#F5F1E8"),
    targetColor: makeSwatch("酒红色", "#7A1220"),
    colorSource: "manual_region",
    confirmed: true,
    locked: true,
    enabled: true,
    visibility: "visible",
    evidenceQuality: "high",
    needsReview: false,
    confidence: 1,
  };
  const prevCancelled: RecolorRegionPlanItem = {
    regionId: "hem_cancel",
    part: "hem",
    location: "下摆",
    originalColor: makeSwatch("米白", "#F5F1E8"),
    targetColor: makeSwatch("米白", "#F5F1E8"),
    colorSource: "pixel_sample",
    confirmed: true,
    locked: true,
    enabled: false,
    visibility: "visible",
    evidenceQuality: "high",
    needsReview: false,
    confidence: 0.9,
  };
  const detected: RecolorRegionPlanItem[] = [
    { ...prevLocked, targetColor: makeSwatch("亮红", "#FF0000"), locked: false, colorSource: "ai_estimate" },
    { ...prevCancelled, enabled: true, locked: false, targetColor: makeSwatch("深蓝", "#1A2238") },
  ];
  const merged = mergeDetectedRegionsWithExisting(
    { id: "c1", name: "测试", regionPlan: { version: 2, colorId: "c1", mode: "part_only", regions: [prevLocked, prevCancelled] } },
    detected,
  );
  assert.equal(merged.regions.find((r) => r.regionId === "collar_locked")?.targetColor.hex, "#7A1220");
  assert.equal(merged.regions.find((r) => r.regionId === "hem_cancel")?.enabled, false);
});

test("多点像素取样排除左右相邻红衣串色，准确区分纯黑衣身与米白提花底带", async () => {
  // 构造 200x200 多色混排测试图：左侧 15% 相邻红衣 (#B81C24)，中间黑色主体 (#121216) 含胸部米白带 (#EDE6D8)
  const w = 200;
  const h = 200;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 3;
      let [r, g, b] = [250, 250, 250];
      if (x < 30 && y > 15 && y < 185) {
        [r, g, b] = [184, 28, 36]; // 相邻正红色衣服重叠在裁框左缘
      } else if (x >= 30 && x < 170 && y > 15 && y < 185) {
        if (y >= 55 && y <= 85) {
          [r, g, b] = [237, 230, 216]; // 胸部浅米白提花底带
        } else {
          [r, g, b] = [18, 18, 22]; // 黑色主体
        }
      }
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  const png = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  const decoded = await decodeOriginalSrgbForSampling(png);
  const mask = buildReferenceForegroundMask(decoded, {
    hasSharedCropBorder: true,
    adjacentVariantHexes: ["#B81C24"],
  });

  const bodySample = sampleRegionFromDecodedImage(decoded, mask, {
    box: { x: 0.1, y: 0.5, width: 0.7, height: 0.35 },
  });
  assert.ok(bodySample.hex);
  assert.ok(hexDeltaE00(bodySample.hex!, "#121216") < 4);

  const stripeSample = sampleRegionFromDecodedImage(decoded, mask, {
    box: { x: 0.25, y: 0.28, width: 0.5, height: 0.13 },
    isNarrowOrMotif: true,
  });
  assert.ok(stripeSample.hex);
  assert.ok(hexDeltaE00(stripeSample.hex!, "#EDE6D8") < 4);
});

test("本地质感保持复色 + 掩码 CIEDE2000 质检（含真实 ZM11829 底图对比：不误判为浅青，保留背景零变化与纹理）", async () => {
  const realPosePath = path.join(
    os.homedir(),
    "Pictures/跨境视觉服务系统/outputs/ZM11829/pose",
  );
  let poseBuf: Buffer;
  const realFiles = fs.existsSync(realPosePath)
    ? fs.readdirSync(realPosePath).filter((f) => /\.(jpe?g|png)$/i.test(f))
    : [];
  if (realFiles.length > 0) {
    poseBuf = await sharp(path.join(realPosePath, realFiles[0]))
      .resize({ width: 540, height: 720, fit: "inside" })
      .png()
      .toBuffer();
  } else {
    // 无本地工作目录文件时构造带高对比针织条纹肌理的合成底图
    const w = 300;
    const h = 400;
    const buf = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 3;
        const inBody = x >= 60 && x <= 240 && y >= 70 && y <= 360;
        const tex = ((x + y) % 4) * 5;
        buf[off] = inBody ? 235 - tex : 248;
        buf[off + 1] = inBody ? 230 - tex : 248;
        buf[off + 2] = inBody ? 220 - tex : 248;
      }
    }
    poseBuf = await sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  }

  const redPlan = ensureColorVariantPlan({
    id: "red-test",
    name: "正红色",
    hex: "#9D101F",
    userConfirmedName: "正红色",
    userConfirmedHex: "#9D101F",
    status: "ready",
  });
  assert.equal(deriveRecolorExecutionMode(redPlan.regions), "uniform_body");

  const rendered = await renderLocalTexturePreservingRecolor(poseBuf, redPlan);
  assert.ok(rendered.modifiedPixelCount > 5000);

  // 对渲染图执行对齐无损贴回与掩码 ΔE00 验收：正红色不能被误报浅青，且保护区零变化
  const composited = await compositeAlignedRecolorOutput(poseBuf, rendered.pngBuffer);
  assert.equal(composited.aligned, true);
  assert.ok(composited.compositedBuffer);

  const qcPass = await checkRecolorWithRegionPlan({
    basePoseBuffer: poseBuf,
    outputBuffer: composited.compositedBuffer!,
    plan: redPlan,
    expectedMainHex: "#9D101F",
  });
  assert.equal(qcPass.passed, true);
  assert.ok((qcPass.deltaE00 ?? 99) <= 5.0);
  assert.ok((qcPass.protectedDriftDeltaE00 ?? 99) <= 1.0);
  assert.ok((qcPass.textureRetentionRatio ?? 0) >= 0.45);
  assert.ok(deltaE00(hexToLab(qcPass.outputHex!), hexToLab("#80D8D8")) > 40);

  // 拿未改色的原底图冒充正红色成片时，CIEDE2000 质检必须拦截失败
  const qcWrong = await checkRecolorWithRegionPlan({
    basePoseBuffer: poseBuf,
    outputBuffer: poseBuf,
    plan: redPlan,
    expectedMainHex: "#9D101F",
  });
  assert.equal(qcWrong.passed, false);
  assert.ok(qcWrong.issues.some((i) => /衣身主体/.test(i)));
});
