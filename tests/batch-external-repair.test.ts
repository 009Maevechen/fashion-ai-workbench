import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  buildBatchExportFileName,
  buildBatchExternalRepairPrompt,
} from "../src/lib/batch-external-repair-types";
import {
  detectItemIdFromFilename,
  extractVisualSignature,
  matchBatchExternalRepairCandidates,
} from "../src/lib/batch-external-repair-matcher";

async function makePoseImage(options: {
  width?: number;
  height?: number;
  pose: "front" | "back" | "side";
  garmentRgb: [number, number, number];
}) {
  const width = options.width || 180;
  const height = options.height || 240;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      // 不同姿势拥有不同的背景纹理与人体轮廓位置
      let rgb: [number, number, number] =
        options.pose === "front"
          ? [235, 228, 215]
          : options.pose === "back"
            ? x < width / 2
              ? [210, 220, 230]
              : [170, 185, 200]
            : y < height / 2
              ? [225, 200, 175]
              : [185, 195, 165];

      const inBody =
        options.pose === "front"
          ? x >= 50 && x <= 130 && y >= 60 && y <= 190
          : options.pose === "back"
            ? x >= 60 && x <= 145 && y >= 50 && y <= 185
            : x >= 35 && x <= 115 && y >= 70 && y <= 200;

      if (inBody) {
        rgb = options.garmentRgb;
      }
      raw[idx] = rgb[0];
      raw[idx + 1] = rgb[1];
      raw[idx + 2] = rgb[2];
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

test("批量外部修图文件名与动态咒语结构符合要求", () => {
  const fileName = buildBatchExportFileName({
    sku: "SKU-001",
    colorName: "杏仁色",
    workflow: "recolor",
    slot: 2,
    itemId: "ER02AB12",
    ext: "jpg",
  });
  assert.equal(fileName, "SKU-001_杏仁色_姿势2_ER02AB12.jpg");
  assert.equal(detectItemIdFromFilename("edited_ER02AB12_v2.png", ["ER01FF00", "ER02AB12"]), "ER02AB12");

  const prompt = buildBatchExternalRepairPrompt({
    items: [
      {
        itemId: "ER01AA11",
        sku: "SKU-001",
        colorName: "杏仁色",
        displayPosition: "杏仁色 · 姿势1",
        itemInstruction: "盘扣改为与衣身同色的杏仁色，去除红色残留",
      },
      {
        itemId: "ER02BB22",
        sku: "SKU-001",
        colorName: "纯黑色",
        displayPosition: "纯黑色 · 姿势3",
        itemInstruction: "盘扣改为黑色，保持缎面光泽",
      },
    ],
    commonInstruction: "只修复盘扣与边缘漏染，其余保持原样",
    referenceCount: 3,
    hasMultipleColors: true,
  });

  assert.match(prompt, /本批次有 2 张待修图，另有 3 张明确标注/);
  assert.match(prompt, /\[ER01AA11\]/);
  assert.match(prompt, /\[ER02BB22\]/);
  assert.match(prompt, /包含多个色款/);
  assert.match(prompt, /不合成拼图/);
});

test("文件全部乱序重命名 + 复色改色 + 轻微缩放时，视觉联合匹配准确归位", async () => {
  // 3 张不同姿势的原图（原衣身酒红色）
  const origFront = await makePoseImage({ pose: "front", garmentRgb: [140, 28, 38] });
  const origBack = await makePoseImage({ pose: "back", garmentRgb: [140, 28, 38] });
  const origSide = await makePoseImage({ pose: "side", garmentRgb: [140, 28, 38] });

  // 外部修图后：衣身改成了杏仁色 + 轻微缩放 + 全部重命名且乱序
  const editSide = await makePoseImage({ width: 162, height: 216, pose: "side", garmentRgb: [200, 164, 126] });
  const editFront = await makePoseImage({ width: 170, height: 226, pose: "front", garmentRgb: [200, 164, 126] });
  const editBack = await makePoseImage({ width: 180, height: 240, pose: "back", garmentRgb: [200, 164, 126] });

  const items = [
    { itemId: "ER01A1A1", signature: await extractVisualSignature(origFront) },
    { itemId: "ER02B2B2", signature: await extractVisualSignature(origBack) },
    { itemId: "ER03C3C3", signature: await extractVisualSignature(origSide) },
  ];

  const candidates = [
    { candidateId: "c1", fileName: "IMG_9901.png", fileHash: "h1", signature: await extractVisualSignature(editSide) },
    { candidateId: "c2", fileName: "IMG_9902.png", fileHash: "h2", signature: await extractVisualSignature(editFront) },
    { candidateId: "c3", fileName: "IMG_9903.png", fileHash: "h3", signature: await extractVisualSignature(editBack) },
  ];

  const decisions = matchBatchExternalRepairCandidates(items, candidates, "recolor");
  assert.equal(decisions.find((d) => d.candidateId === "c1")?.matchedItemId, "ER03C3C3");
  assert.equal(decisions.find((d) => d.candidateId === "c2")?.matchedItemId, "ER01A1A1");
  assert.equal(decisions.find((d) => d.candidateId === "c3")?.matchedItemId, "ER02B2B2");
  assert.ok(decisions.every((d) => d.confidenceTier === "reliable"));
});

test("重复文件、重复编号冲突与误命名必须被拦截，禁止错误自动归位", async () => {
  const origFront = await makePoseImage({ pose: "front", garmentRgb: [140, 28, 38] });
  const origBack = await makePoseImage({ pose: "back", garmentRgb: [140, 28, 38] });

  const items = [
    { itemId: "ER01A1A1", signature: await extractVisualSignature(origFront) },
    { itemId: "ER02B2B2", signature: await extractVisualSignature(origBack) },
  ];

  const sigFront = await extractVisualSignature(origFront);
  const sigBack = await extractVisualSignature(origBack);

  // 1) 重复文件（同 hash）不能冒充不同姿势
  const dupDecisions = matchBatchExternalRepairCandidates(
    items,
    [
      { candidateId: "d1", fileName: "a.png", fileHash: "same-hash", signature: sigFront },
      { candidateId: "d2", fileName: "b.png", fileHash: "same-hash", signature: sigFront },
    ],
    "recolor",
  );
  assert.equal(dupDecisions.find((d) => d.candidateId === "d2")?.confidenceTier, "duplicate");

  // 2) 两个不同文件都带相同编号 ER01A1A1 → 冲突转 needs_review
  const conflictDecisions = matchBatchExternalRepairCandidates(
    items,
    [
      { candidateId: "x1", fileName: "ER01A1A1_v1.png", fileHash: "hx1", signature: sigFront },
      { candidateId: "x2", fileName: "ER01A1A1_v2.png", fileHash: "hx2", signature: sigBack },
    ],
    "recolor",
  );
  assert.ok(conflictDecisions.every((d) => d.confidenceTier === "needs_review"));
});
