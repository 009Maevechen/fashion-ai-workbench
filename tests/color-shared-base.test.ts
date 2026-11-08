import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  colorSpread,
  mergeSharedBaseColors,
  STRIPE_AUTO_ACCEPT_MIN_CONFIDENCE,
  stripeVariantReviewDecision,
  type StripeEvidenceInput,
} from "../src/lib/color-shared-base";

// ZM11766 的真实识别结果：5 款条纹毛衣，底色其实是同一个奶白色。
const REAL = [
  { id: "黑", name: "奶白色", hex: "#DAD6CC" },
  { id: "深蓝", name: "奶白色", hex: "#D3D3CF" },
  { id: "墨绿", name: "奶白色", hex: "#D3D3CF" },
  { id: "酒红", name: "奶白色", hex: "#CFCFCB" },
  { id: "宝蓝", name: "奶白色", hex: "#FEFEFE" },
];

test("同名且接近的底色归并成同一个，过曝的 #FEFEFE 也并入", () => {
  const merged = mergeSharedBaseColors(REAL);
  assert.deepEqual(new Set(merged.map((item) => item.hex)).size, 1);
  assert.equal(merged[0].hex, "#D3D3CF");
  assert.equal(merged.find((item) => item.id === "宝蓝")!.merged, true);
  assert.equal(merged.find((item) => item.id === "宝蓝")!.originalHex, "#FEFEFE");
  // 本来就是共同底色的那几款没有被改动
  assert.equal(merged.find((item) => item.id === "深蓝")!.merged, false);
});

test("偏粉、偏米黄的同名款不会被误并，名称不同和单款也保持原样", () => {
  const base = REAL.slice(0, 3);
  const pink = mergeSharedBaseColors([...base, { id: "粉", name: "奶白色", hex: "#F0D5D8" }]);
  assert.equal(pink.find((item) => item.id === "粉")!.hex, "#F0D5D8");
  assert.equal(pink.find((item) => item.id === "粉")!.merged, false);
  const yellow = mergeSharedBaseColors([...base, { id: "黄", name: "奶白色", hex: "#E8DCC0" }]);
  assert.equal(yellow.find((item) => item.id === "黄")!.hex, "#E8DCC0");
  const different = mergeSharedBaseColors([
    { id: "a", name: "奶白色", hex: "#DAD6CC" },
    { id: "b", name: "米色", hex: "#D8D4CA" },
  ]);
  assert.deepEqual(different.map((item) => item.merged), [false, false]);
  assert.equal(mergeSharedBaseColors([REAL[0]])[0].merged, false);
  assert.deepEqual(mergeSharedBaseColors([]), []);
});

test("无效色值和空名称不参与归并也不会报错", () => {
  const result = mergeSharedBaseColors([
    { id: "x", name: "奶白色", hex: "not-a-hex" },
    { id: "y", name: "", hex: "#DAD6CC" },
    { id: "z", name: "奶白色", hex: "#DAD6CC" },
  ]);
  assert.equal(result.find((item) => item.id === "x")!.hex, "not-a-hex");
  assert.ok(result.every((item) => item.merged === false));
  assert.ok(colorSpread("#FEFEFE") < colorSpread("#F0D5D8"));
});

const stripe = (confidence: number, extra: Partial<StripeEvidenceInput> = {}): StripeEvidenceInput => ({
  cropImage: "/api/files/x.jpg",
  occlusion: "partial",
  structureMode: "same_style",
  colorRegions: [
    { part: "条纹1-胸部", colorName: "深蓝色", hex: "#1C3A5C", confidence: 0.92 },
    { part: "条纹3-左袖上", colorName: "深蓝色", hex: "#1C3A5C", confidence },
    { part: "拉链", colorName: "银色", hex: "#C0C0C0", confidence: 0.7 },
  ],
  ...extra,
});

test("只看条纹色：条纹可靠就放行，拉链等五金置信度低不拦", () => {
  assert.deepEqual(stripeVariantReviewDecision(stripe(0.85), true), { accept: true, reason: undefined });
  assert.equal(stripeVariantReviewDecision(stripe(STRIPE_AUTO_ACCEPT_MIN_CONFIDENCE), true).accept, true);
  // 底色的“局部遮挡”不再拦截
  assert.equal(stripeVariantReviewDecision(stripe(0.85, { occlusion: "partial" }), true).accept, true);
});

test("条纹色证据不足时仍然标待确认并说明原因", () => {
  const weak = stripeVariantReviewDecision(stripe(0.75), true);
  assert.equal(weak.accept, false);
  assert.match(weak.reason!, /条纹颜色置信度偏低（75%/);
  assert.match(stripeVariantReviewDecision(stripe(0.9), false).reason!, /底色没有和其他款归并/);
  assert.match(stripeVariantReviewDecision(stripe(0.9, { occlusion: "heavy" }), true).reason!, /遮挡较重/);
  assert.match(stripeVariantReviewDecision(stripe(0.9, { structureDifferences: ["领型不同"] }), true).reason!, /款式与原款存在差异/);
  assert.match(stripeVariantReviewDecision(stripe(0.9, { structureMode: "explicit_variant" }), true).reason!, /款式与原款存在差异/);
  assert.match(stripeVariantReviewDecision(stripe(0.9, { referenceNeedsReview: true }), true).reason!, /证据存在冲突/);
  assert.match(stripeVariantReviewDecision(stripe(0.9, { cropImage: undefined }), true).reason!, /还没有定位/);
  assert.match(stripeVariantReviewDecision(stripe(0.9, { colorRegions: [] }), true).reason!, /没有识别到条纹/);
  assert.match(
    stripeVariantReviewDecision(stripe(0.9, { colorRegions: [{ part: "条纹1-胸部", colorName: "待人工确认", hex: "#000000", confidence: 0.95 }] }), true).reason!,
    /颜色无法确认/,
  );
  assert.match(
    stripeVariantReviewDecision(
      stripe(0.9, {
        colorRegions: [
          { part: "条纹1-胸部", colorName: "深蓝色", hex: "#1C3A5C", confidence: 0.95 },
          { part: "条纹2-腰部", colorName: "黑色", hex: "#1A1A1A", confidence: 0.95 },
        ],
      }),
      true,
    ).reason!,
    /各条纹识别出的颜色不一致/,
  );
});

test("用 ZM11766 的真实数据：5 款底色归并后全部可只按条纹色放行", () => {
  const regions = (hex: string, name: string, tail: number) => [
    { part: "条纹1-胸部", colorName: name, hex, confidence: 0.92 },
    { part: "条纹3-左袖上", colorName: name, hex, confidence: tail },
    { part: "拉链", colorName: "银色", hex: "#C0C0C0", confidence: 0.7 },
  ];
  const cards = [
    stripe(0.95, { colorRegions: regions("#1A1A1A", "黑色", 0.95) }),
    stripe(0.85, { colorRegions: regions("#1C3A5C", "深蓝色", 0.85) }),
    stripe(0.85, { colorRegions: regions("#2C4A3A", "墨绿色", 0.85) }),
    stripe(0.85, { colorRegions: regions("#8B2E3C", "酒红色", 0.85) }),
    stripe(0.8, { colorRegions: regions("#2F5A9E", "宝蓝色", 0.8) }),
  ];
  const shared = mergeSharedBaseColors(REAL.map((item) => ({ ...item })));
  assert.equal(new Set(shared.map((item) => item.hex)).size, 1);
  for (const card of cards) assert.equal(stripeVariantReviewDecision(card, true).accept, true);
});

test("面板只在底色归并、条纹放行后才跳过待确认，且不再带旧的底色提示", () => {
  const panel = fs.readFileSync(new URL("../src/components/workbench/RecolorPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /mergeSharedBaseColors\(/);
  assert.match(panel, /const baseShared = Boolean\(shared && sameNameCount > 1\);/);
  assert.match(panel, /canAutoAcceptPartialColorReference\(candidate\) \|\| acceptedByStripe/);
  assert.match(panel, /designReviewReason: acceptedByStripe \? undefined : color\.reviewReason/);
  assert.match(panel, /底色：\{color\.name\}（与其他款一致）/);
  assert.match(panel, /只需确认条纹色/);
});
