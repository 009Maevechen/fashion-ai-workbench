import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  buildExternalRepairInstruction,
  collectProjectProductCloseups,
  compositeExternalRepair,
  generateAnnotatedPreview,
  inspectExternalRepairImport,
  normalizeAndValidateMask,
  normalizeCleanBasePng,
  verifyExternalRepairLosslessPng,
} from "../src/lib/external-repair";
import { POST as legacyInpaintPost } from "../src/app/api/inpaint/route";

/**
 * 构造一张包含门襟、缝线、4 颗纽扣和胸口印花的服装成片（360x480）。
 */
async function createGarmentFixture(
  width = 360,
  height = 480,
): Promise<Buffer> {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      // 柔和米白色面料底色 + 细腻织纹
      const weave = ((x + y) % 4 === 0 ? 6 : 0) - ((x * 3 + y) % 5 === 0 ? 4 : 0);
      let r = 232 + weave;
      let g = 224 + weave;
      let b = 212 + weave;

      // 背景两侧
      if (x < 40 || x > width - 40) {
        r = 245;
        g = 246;
        b = 249;
      }

      // 门襟区域（中心竖条）
      if (x >= 166 && x <= 194 && y >= 60 && y <= 440) {
        r = 220;
        g = 210;
        b = 196;
      }

      // 门襟两侧缝线（虚线）
      if ((x === 168 || x === 192) && y >= 60 && y <= 440 && y % 8 < 4) {
        r = 140;
        g = 128;
        b = 114;
      }

      // 左侧胸口印花块（深海军蓝 + 条纹）
      if (x >= 80 && x <= 145 && y >= 110 && y <= 175) {
        const stripe = (y - 110) % 10 < 5;
        r = stripe ? 38 : 196;
        g = stripe ? 58 : 74;
        b = stripe ? 98 : 68;
      }

      // 4 颗纽扣（x=180, y=120, 200, 280, 360）
      for (const by of [120, 200, 280, 360]) {
        const dist = Math.hypot(x - 180, y - by);
        if (dist <= 11) {
          r = 92;
          g = 64;
          b = 44;
          if (dist >= 8.5) {
            r = 66;
            g = 45;
            b = 30;
          }
        }
      }

      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }

  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** 圈选从上往下第 2 颗纽扣区域（圆心 180, 200，半径 22） */
async function createButtonMask(
  width = 360,
  height = 480,
  cx = 180,
  cy = 200,
  radius = 22,
): Promise<Buffer> {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.hypot(x - cx, y - cy) <= radius) {
        const o = (y * width + x) * 4;
        rgba[o] = 226;
        rgba[o + 1] = 60;
        rgba[o + 2] = 60;
        rgba[o + 3] = 255;
      }
    }
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/**
 * 模拟外部工具返回的修复图：
 * - 圈选区内（第 2 颗纽扣）被正确修复为珍珠金色纽扣
 * - 圈选区外故意叠加明显改动（印花变色、右上角大片洋红伪影），用于验证蒙版外零改动
 */
async function createExternalEditedFixture(
  basePng: Buffer,
  options?: { mutateOutside?: boolean; shiftX?: number; shiftY?: number },
): Promise<Buffer> {
  const { data, info } = await sharp(basePng)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = Buffer.from(data);
  const { width, height } = info;

  // 在第 2 颗纽扣（180, 200）内修复成明亮的米金色纽扣
  for (let y = 180; y <= 220; y++) {
    for (let x = 160; x <= 200; x++) {
      const dist = Math.hypot(x - 180, y - 200);
      if (dist <= 12) {
        const o = (y * width + x) * 4;
        out[o] = 212;
        out[o + 1] = 178;
        out[o + 2] = 104;
        out[o + 3] = 255;
      }
    }
  }

  if (options?.mutateOutside) {
    // 故意在蒙版外改动胸口印花和右上角区域
    for (let y = 110; y <= 175; y++) {
      for (let x = 80; x <= 145; x++) {
        const o = (y * width + x) * 4;
        out[o] = 240;
        out[o + 1] = 20;
        out[o + 2] = 210;
        out[o + 3] = 255;
      }
    }
    for (let y = 30; y <= 95; y++) {
      for (let x = 230; x <= 320; x++) {
        const o = (y * width + x) * 4;
        out[o] = 20;
        out[o + 1] = 215;
        out[o + 2] = 180;
        out[o + 3] = 255;
      }
    }
  }

  if (options?.shiftX || options?.shiftY) {
    const sx = options.shiftX || 0;
    const sy = options.shiftY || 0;
    const shifted = Buffer.alloc(out.length, 245);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const srcX = x - sx;
        const srcY = y - sy;
        const dstO = (y * width + x) * 4;
        if (srcX >= 0 && srcX < width && srcY >= 0 && srcY < height) {
          const srcO = (srcY * width + srcX) * 4;
          shifted[dstO] = out[srcO];
          shifted[dstO + 1] = out[srcO + 1];
          shifted[dstO + 2] = out[srcO + 2];
          shifted[dstO + 3] = 255;
        } else {
          shifted[dstO + 3] = 255;
        }
      }
    }
    return sharp(shifted, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
  }

  return sharp(out, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

test("外部局部返修完整合成流程：仅采用蒙版内改动，蒙版外逐像素差异为零（含落盘回读校验）", async () => {
  const basePng = await createGarmentFixture();
  const maskPng = await createButtonMask();
  const externalWithOutsideDrift = await createExternalEditedFixture(basePng, {
    mutateOutside: true,
  });

  // 1. 规范化底图与蒙版，生成独立的标注预览
  const cleanBase = await normalizeCleanBasePng(basePng);
  const validatedMask = await normalizeAndValidateMask(
    maskPng,
    cleanBase.width,
    cleanBase.height,
  );
  assert.ok(validatedMask.editedPixelCount > 500);

  const annotatedPng = await generateAnnotatedPreview(
    cleanBase.pngBuffer,
    validatedMask.maskPngBuffer,
  );
  assert.notEqual(
    Buffer.compare(cleanBase.pngBuffer, annotatedPng),
    0,
    "标注预览图应与干净底图分开保存且内容不同",
  );

  // 2. 检查返修指令与商品特写收集
  const instruction = buildExternalRepairInstruction({
    issueDescription: "从上往下数第二颗纽扣颜色偏暗",
    targetChange: "参照商品特写恢复纽扣形状、颜色和大小，保持纽扣中心位置及周围缝线",
    hasProductCloseups: true,
  });
  assert.match(instruction, /第二颗纽扣/);
  assert.match(instruction, /通用服装保护要求/);
  assert.match(instruction, /商品特写/);

  const closeups = collectProjectProductCloseups({
    buttonCloseupImage: "/api/files/SKU1/assets/button.jpg",
    printCloseupImage: "/api/files/SKU1/assets/print.jpg",
    garmentImage: "/api/files/SKU1/assets/garment.jpg",
  });
  assert.equal(closeups.length, 3);
  assert.equal(closeups[0].label, "纽扣特写");

  // 3. 导回含蒙版外明显变化的外部图片并合成（包含蒙版内 2px 向内过渡）
  const report = await inspectExternalRepairImport({
    baseBuffer: cleanBase.pngBuffer,
    maskBuffer: validatedMask.maskPngBuffer,
    externalBuffer: externalWithOutsideDrift,
  });
  assert.equal(report.dimensionStatus, "exact");
  assert.equal(report.canComposite, true);
  assert.ok(report.outsideMeanDelta > 5, "测试样例应在蒙版外存在明显变化");

  const composed = await compositeExternalRepair({
    baseBuffer: cleanBase.pngBuffer,
    maskBuffer: validatedMask.maskPngBuffer,
    externalBuffer: externalWithOutsideDrift,
    featherRadius: 2,
  });
  assert.ok(composed.insideChangedPixels > 100, "蒙版内纽扣修改应被采用");

  // 4. 落盘保存无损 PNG 后重新读取并逐像素校验
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ext-repair-test-"));
  try {
    const savedPath = path.join(tmpDir, "repaired.png");
    await fs.writeFile(savedPath, composed.pngBuffer);
    const reloaded = await fs.readFile(savedPath);

    const verification = await verifyExternalRepairLosslessPng({
      baseBuffer: cleanBase.pngBuffer,
      maskBuffer: validatedMask.maskPngBuffer,
      savedPngBuffer: reloaded,
    });
    assert.equal(verification.passed, true);
    assert.equal(verification.outsideDiffPixels, 0);
    assert.equal(verification.outsideMaxDelta, 0);
    assert.ok(verification.insideChangedPixels > 100);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("异常分支校验：空蒙版、损坏文件、不同画幅、同画幅缩放确认、裁切偏移与回读失败检测", async () => {
  const basePng = await createGarmentFixture();
  const maskPng = await createButtonMask();

  // 1. 空蒙版
  const emptyMask = await sharp({
    create: {
      width: 360,
      height: 480,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .png()
    .toBuffer();
  await assert.rejects(
    () => normalizeAndValidateMask(emptyMask, 360, 480),
    /选区蒙版为空/,
  );

  // 2. 损坏文件
  const corruptBuffer = Buffer.from("not-a-valid-image-file-1234567890");
  await assert.rejects(
    () =>
      inspectExternalRepairImport({
        baseBuffer: basePng,
        maskBuffer: maskPng,
        externalBuffer: corruptBuffer,
      }),
    /无法解码|已损坏/,
  );

  // 3. 不同画幅（正方形裁切 360x360）—— 禁止静默拉伸或裁剪
  const croppedSquare = await sharp(basePng)
    .extract({ left: 0, top: 0, width: 360, height: 360 })
    .png()
    .toBuffer();
  const mismatchReport = await inspectExternalRepairImport({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    externalBuffer: croppedSquare,
  });
  assert.equal(mismatchReport.dimensionStatus, "aspect_mismatch");
  assert.equal(mismatchReport.canComposite, false);
  await assert.rejects(
    () =>
      compositeExternalRepair({
        baseBuffer: basePng,
        maskBuffer: maskPng,
        externalBuffer: croppedSquare,
        allowUniformScale: true,
      }),
    /宽高比与原图不一致|画幅/,
  );

  // 4. 同画幅不同分辨率（720x960）—— 未确认前阻止，确认后无损合成且蒙版外 0 差异
  const edited = await createExternalEditedFixture(basePng, {
    mutateOutside: true,
  });
  const scaled2x = await sharp(edited).resize(720, 960).webp({ quality: 92 }).toBuffer();
  const scaleReport = await inspectExternalRepairImport({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    externalBuffer: scaled2x,
  });
  assert.equal(scaleReport.dimensionStatus, "same_aspect_scaled");
  assert.equal(scaleReport.requiresResizeConfirm, true);
  await assert.rejects(
    () =>
      compositeExternalRepair({
        baseBuffer: basePng,
        maskBuffer: maskPng,
        externalBuffer: scaled2x,
        allowUniformScale: false,
      }),
    /等比缩放/,
  );
  const scaledComposed = await compositeExternalRepair({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    externalBuffer: scaled2x,
    allowUniformScale: true,
  });
  const scaledVerify = await verifyExternalRepairLosslessPng({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    savedPngBuffer: scaledComposed.pngBuffer,
  });
  assert.equal(scaledVerify.passed, true);
  assert.equal(scaledVerify.outsideDiffPixels, 0);

  // 5. 同尺寸但发生裁切/平移偏移（偏移 16px）—— 必须检出并给出警告
  const shifted = await createExternalEditedFixture(basePng, {
    shiftX: 16,
    shiftY: 12,
  });
  const shiftReport = await inspectExternalRepairImport({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    externalBuffer: shifted,
  });
  assert.equal(shiftReport.dimensionStatus, "exact");
  assert.equal(shiftReport.cropShiftDetected, true);
  assert.ok(shiftReport.warnings.length > 0);

  // 6. 验证失败不能标记为成功：篡改蒙版外 1 个像素后回读校验必须失败
  const composed = await compositeExternalRepair({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    externalBuffer: edited,
  });
  const raw = await sharp(composed.pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // (10, 10) 位于蒙版外，将其 R 通道 +1
  raw.data[(10 * raw.info.width + 10) * 4] =
    (raw.data[(10 * raw.info.width + 10) * 4] + 1) % 256;
  const tamperedPng = await sharp(raw.data, {
    raw: { width: raw.info.width, height: raw.info.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const failedVerify = await verifyExternalRepairLosslessPng({
    baseBuffer: basePng,
    maskBuffer: maskPng,
    savedPngBuffer: tamperedPng,
  });
  assert.equal(failedVerify.passed, false);
  assert.equal(failedVerify.outsideDiffPixels, 1);
  assert.match(failedVerify.reason || "", /蒙版外逐像素校验失败/);
});

test("旧内部局部重绘提交接口已停用（返回 410）", async () => {
  const response = await legacyInpaintPost();
  assert.equal(response.status, 410);
  const body = (await response.json()) as { code?: string; error?: string };
  assert.equal(body.code, "internal_inpaint_disabled");
  assert.match(body.error || "", /外部局部返修/);
});
