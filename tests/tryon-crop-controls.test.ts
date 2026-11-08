import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const panel = fs.readFileSync(new URL("../src/components/workbench/TryonPanel.tsx", import.meta.url), "utf8");

test("框选本次服装卡片紧跟在服装产品图/模特参考图上传卡后面，在SHEIN四图参考之前", () => {
  const upload = panel.indexOf('<div className="upload-pair">');
  const crop = panel.indexOf('id="tryon-garment-crop-start"');
  const shein = panel.indexOf('<SheinPoseSkill');
  assert.ok(upload > 0 && crop > upload && shein > crop, `${upload} ${crop} ${shein}`);
  // 旧位置（SHEIN 之后）不再保留一份重复的卡片。
  assert.equal(panel.split("框选本次服装</h3>").length - 1, 1);
});

test("开始框选服装按钮独占一行并醒目：未框选时是主按钮，需要框选时卡片高亮", () => {
  assert.match(panel, /garmentCropUrl \? "secondary tryon-garment-crop-button" : "primary tryon-garment-crop-button"/);
  assert.match(panel, /needsGarmentCrop \? " needs-action" : ""/);
  assert.match(panel, /p\.status === "需要框选单件服装" \|\| Boolean\(detailLock\?\.hasMultipleGarments\)/);
  const css = fs.readFileSync(new URL("../src/app/workflow.css", import.meta.url), "utf8");
  assert.match(css, /\.tryon-garment-crop-start \.tryon-garment-crop-button\{width:100%/);
  assert.match(css, /\.tryon-garment-crop-start\.needs-action\{/);
});

test("细节特写可以多处框选，保存走已有的 detail-assets 接口并作废旧细节锁", () => {
  assert.match(panel, /框选细节特写（可多处）/);
  assert.match(panel, /TRYON_DETAIL_ASSET_KEYS\.map\(\(key\) =>/);
  assert.match(panel, /post\(`\/api\/projects\/\$\{p\.id\}\/detail-assets`, \{\s*assetKey: detailCropKey,\s*boundingBox: detailCropDraft,/);
  assert.match(panel, /setDetailLock\(null\);\s*await refreshProject\(\)/);
  for (const label of ["纽扣", "口袋", "领口", "袖口", "下摆/裤脚", "车线/拼接", "面料纹理"])
    assert.ok(panel.includes(`"${label}"`) || panel.includes(`: "${label}",`), label);
  // 主服装仍然只框一件，保证一次换装只绑定同一件、同一颜色款。
  assert.match(panel, /only|只框选其中一件完整服装/);
});
