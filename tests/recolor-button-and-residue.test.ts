import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  buildRecolorTask,
  recolorButtonRule,
  resolveButtonPolicy,
} from "../src/lib/recolor-task";
import { checkRecolorWithRegionPlan } from "../src/lib/recolor-color-check";
import type { TargetColor } from "../src/lib/db";

async function makeGarmentImage(options: {
  bg: [number, number, number];
  garment: [number, number, number];
  residuePatch?: [number, number, number];
  satinHighlight?: boolean;
}) {
  const width = 200;
  const height = 240;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      const inGarment = x >= 45 && x <= 155 && y >= 45 && y <= 195;
      let rgb = options.bg;
      if (inGarment) {
        rgb = [...options.garment] as [number, number, number];
        // 模拟缎面高光带（L > 92），验证高光不被误判为原色残留
        if (options.satinHighlight && x >= 92 && x <= 104 && y >= 55 && y <= 185) {
          rgb = [250, 248, 245];
        }
        // 模拟旧底色残留区域（约占服装区域 ~15%）
        if (options.residuePatch && x >= 85 && x <= 115 && y >= 75 && y <= 145) {
          rgb = options.residuePatch;
        }
      }
      raw[idx] = rgb[0];
      raw[idx + 1] = rgb[1];
      raw[idx + 2] = rgb[2];
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

test("盘扣随衣身变色（同色参考图）与撞色盘扣（红盘扣参考图）自动区分，不再误设为 preserve", () => {
  const sameColorSatin: TargetColor = {
    id: "color-apricot",
    name: "杏仁色",
    status: "ready",
    hex: "#C8A47E",
    userConfirmedHex: "#C8A47E",
    userConfirmedName: "杏仁色",
    materialFeatures: "缎面微光泽，悬垂顺滑",
    colorProfile: {
      primaryColor: "杏仁色",
      primaryHex: "#C8A47E",
      buttonColors: [{ part: "盘扣", colorName: "杏仁色同色盘扣", hex: "#C6A17B" }],
      fabricAppearance: "缎面柔光质感",
      isUniformColor: true,
    } as TargetColor["colorProfile"],
  };

  const taskSame = buildRecolorTask(sameColorSatin, "上衣");
  assert.equal(taskSame.buttons.mode, "follow_body");
  assert.equal(taskSame.variantSpec?.buttonPolicy, "follow_body");
  assert.match(taskSame.variantSpec?.materialObservations || "", /缎面/);
  assert.match(recolorButtonRule(taskSame), /随衣身同步变色/);

  const contrastRedButtons: TargetColor = {
    id: "color-ivory-red-btn",
    name: "米白色红盘扣",
    status: "ready",
    hex: "#F2EBDD",
    userConfirmedHex: "#F2EBDD",
    userConfirmedName: "米白色",
    colorProfile: {
      primaryColor: "米白色",
      primaryHex: "#F2EBDD",
      buttonColors: [{ part: "盘扣", colorName: "酒红盘扣", hex: "#9E1F28" }],
      isUniformColor: false,
    } as TargetColor["colorProfile"],
  };

  const taskContrast = buildRecolorTask(contrastRedButtons, "上衣");
  assert.equal(taskContrast.buttons.mode, "change");
  if (taskContrast.buttons.mode === "change") {
    assert.equal(taskContrast.buttons.hex, "#9E1F28");
  }
  assert.match(recolorButtonRule(taskContrast), /#9E1F28/);

  // 显式选择保留原扣时，仍严格返回 preserve
  const explicitPreserve = resolveButtonPolicy(
    { enabled: false, mode: "preserve" },
    { mainHex: "#C8A47E", profile: sameColorSatin.colorProfile },
  );
  assert.equal(explicitPreserve.mode, "preserve");
});

test("人工主色与参考图主色冲突时记录 conflicts 且不静默丢弃", () => {
  const conflictColor: TargetColor = {
    id: "color-conflict",
    name: "深黑色",
    status: "ready",
    userConfirmedHex: "#181818",
    userConfirmedName: "深黑色",
    colorSelectionMode: "uniform_override",
    colorProfile: {
      primaryColor: "酒红色",
      primaryHex: "#8C1D28",
      isUniformColor: true,
    } as TargetColor["colorProfile"],
  };
  const task = buildRecolorTask(conflictColor, "上衣");
  assert.ok((task.variantSpec?.conflicts.length || 0) >= 1);
  assert.match(task.variantSpec!.conflicts[0], /差异较大/);
});

test("CIELAB 原色残留检测：干净变色（含缎面高光）通过，旧红底色残留被准确拦截", async () => {
  // 深酒红母图 → 杏仁色目标
  const baseWine = await makeGarmentImage({
    bg: [240, 240, 240],
    garment: [140, 28, 38],
  });
  const cleanApricot = await makeGarmentImage({
    bg: [240, 240, 240],
    garment: [200, 164, 126],
    satinHighlight: true,
  });
  const dirtyApricotWithRedResidue = await makeGarmentImage({
    bg: [240, 240, 240],
    garment: [200, 164, 126],
    residuePatch: [140, 28, 38],
  });

  const cleanCheck = await checkRecolorWithRegionPlan({
    basePoseBuffer: baseWine,
    outputBuffer: cleanApricot,
    expectedMainHex: "#C8A47E",
  });
  assert.equal(cleanCheck.passed, true);
  assert.ok((cleanCheck.oldColorResidueRatio ?? 0) < 0.03);

  const dirtyCheck = await checkRecolorWithRegionPlan({
    basePoseBuffer: baseWine,
    outputBuffer: dirtyApricotWithRedResidue,
    expectedMainHex: "#C8A47E",
  });
  assert.equal(dirtyCheck.passed, false);
  assert.ok((dirtyCheck.oldColorResidueRatio ?? 0) >= 0.06);
  assert.ok(dirtyCheck.issues.some((item) => item.includes("旧底色残留")));
});
