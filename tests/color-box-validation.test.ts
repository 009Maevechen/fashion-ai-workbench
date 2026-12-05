import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { z } from "zod";
import { normalizeColorAnalysisPayload } from "../src/lib/ai/color-analysis-normalize";
import { describeColorAnalysisError } from "../src/lib/ai/color-analysis-error";

const color = (box: unknown) => ({ name: "橄榄绿", hex: "#585E3B", boundingBox: box });
function boxes(payload: unknown, size?: { width: number; height: number }) {
  return (normalizeColorAnalysisPayload(payload, size) as { colors: Array<{ name: string; hex: string; boundingBox?: unknown; stripeSampleBoxes: unknown[] }> }).colors;
}

test("正常归一化坐标保持不变", () => {
  const box = { x: .1, y: .15, width: .12, height: .8 };
  assert.deepEqual(boxes({ colors: [color(box)] })[0].boundingBox, box);
});

test("只有明确的百分比、千分坐标或像素单位才换算，像素使用实际输入图尺寸", () => {
  assert.deepEqual(boxes({ coordinateUnit: "percent", colors: [color({ x: 10, y: 15, width: 12, height: 80 })] })[0].boundingBox, { x: .1, y: .15, width: .12, height: .8 });
  assert.deepEqual(boxes({ colors: [color({ x: 100, y: 150, width: 120, height: 800, unit: "0-1000" })] })[0].boundingBox, { x: .1, y: .15, width: .12, height: .8 });
  const pixels = { x: 80, y: 180, width: 96, height: 960, unit: "pixels" };
  assert.deepEqual(boxes({ colors: [color(pixels)] }, { width: 800, height: 1200 })[0].boundingBox, { x: .1, y: .15, width: .12, height: .8 });
  assert.equal(boxes({ colors: [color(pixels)] })[0].boundingBox, undefined);
});

test("明确百分号可逐字段换算，不猜测未标单位的混合数值", () => {
  assert.deepEqual(boxes({ colors: [color({ x: .1, y: "15%", width: .12, height: "80%" })] })[0].boundingBox, { x: .1, y: .15, width: .12, height: .8 });
  assert.equal(boxes({ colors: [color({ x: .1, y: 15, width: .12, height: .8 })] })[0].boundingBox, undefined);
});

test("六个 y 越界的色款保留颜色与数量，坏框不被夹紧为别的服装框", async t => {
  const hook = registerHooks({ resolve(specifier, context, next) { return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context); } });
  t.after(() => hook.deregister());
  const { parseColorAnalysisPayload } = await import("../src/lib/ai/color-analysis");
  const raw = { garmentCount: 6, colors: Array.from({ length: 6 }, (_, i) => color({ x: i * .15, y: 15, width: .12, height: .8 })) };
  const parsed = parseColorAnalysisPayload(raw);
  assert.equal(parsed.colors.length, 6);
  assert.ok(parsed.colors.every(item => item.boundingBox === undefined && item.hex === "#585E3B"));
});

test("越界、负尺寸、非数值框被隔离，有效框与条纹取样保持可用", () => {
  const valid = { x: .1, y: .1, width: .2, height: .8 };
  const result = boxes({ colors: [color(valid), color({ x: .9, y: .1, width: .2, height: .8 }), color({ x: 0, y: -1, width: .2, height: .8 }), color({ x: 0, y: 0, width: 0, height: .8 }), { ...color(valid), stripeSampleBoxes: [valid, { ...valid, y: 18 }] }] });
  assert.deepEqual(result[0].boundingBox, valid);
  assert.ok(result.slice(1, 4).every(item => item.boundingBox === undefined));
  assert.deepEqual(result[4].stripeSampleBoxes, [valid]);
});

test("内部坐标校验错误显示中文原因，不泄漏整段校验 JSON", () => {
  const error = new z.ZodError(Array.from({ length: 6 }, (_, index) => ({ code: z.ZodIssueCode.too_big, maximum: 1, type: "number", inclusive: true, exact: false, message: "Number must be less than or equal to 1", path: ["colors", index, "boundingBox", "y"] })));
  const message = describeColorAnalysisError(error);
  assert.match(message, /第 1、2、3、4、5、6 款/);
  assert.match(message, /定位框坐标无效或超出图片范围/);
  assert.doesNotMatch(message, /too_big|maximum|boundingBox|\[\{/);
});

test("其他响应格式错误指出字段，服务商真实错误保留", () => {
  const error = new z.ZodError([{ code: z.ZodIssueCode.invalid_type, expected: "array", received: "string", message: "Expected array", path: ["colors", 0, "designDetails"] }]);
  assert.match(describeColorAnalysisError(error), /第 1 款的设计细节应为列表/);
  assert.equal(describeColorAnalysisError(new Error("HTTP 429 request-id=abc")), "HTTP 429 request-id=abc");
});

test("单色款设计观察和冲突文字兼容列表，错误对象不能被当作没有冲突", async t => {
  const hook = registerHooks({ resolve(specifier, context, next) { return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context); } });
  t.after(() => hook.deregister());
  const { parseColorVariantProfile } = await import("../src/lib/color-variant");
  const parsed = parseColorVariantProfile({ primaryColor: "橄榄绿", primaryHex: "#585E3B", designDifferences: "白色条纹；白色花边", conflicts: "", confidence: .9 });
  assert.deepEqual(parsed.designDifferences, ["白色条纹", "白色花边"]);
  assert.deepEqual(parsed.conflicts, []);
  const conflict = parseColorVariantProfile({ conflicts: "花边颜色被遮挡，无法确认", confidence: .8 });
  assert.deepEqual(conflict.conflicts, ["花边颜色被遮挡，无法确认"]);
  assert.throws(() => parseColorVariantProfile({ conflicts: { invalid: true } }), /参考图待确认事项应为列表/);
});
