import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import sharp from "sharp";
import { parsePoseReferenceResult, POSE_REFERENCE_JSON_FORMAT } from "../src/lib/ai/pose-reference-result";
import { runPoseAnalysisBatch, PoseAnalysisBatchError } from "../src/lib/pose-analysis-batch";
import { POSE_ANALYSIS_VERSION } from "../src/lib/pose-analysis-version";

const base = {
  shotType: "下半身", poseDescription: "背对镜头，右腿向后勾起",
  framingDescription: "上边缘在腰部，下边缘在鞋底", compositionDescription: "人物居中",
  orientationEvidence: "后腰与臀部朝向镜头，脸在画面外", garmentSide: "back",
};

test("原有文字保持左右、接触点与朝向，兼容后仍保存为字符串", () => {
  const text = "左臂不可见；右手扶后腰（画面右侧）；左腿支撑；右腿脚跟向后勾到小腿高度";
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement: ` ${text} ` });
  assert.equal(parsed.limbPlacement, text);
  assert.equal(parsed.garmentSide, "back");
  assert.ok(parsed.instruction.includes(text));
});

test("复现截图里的对象返回：四肢按固定顺序整理，无需再识别", () => {
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement: {
    rightLeg: "脚跟向后勾到小腿高度", leftLeg: "支撑，膝盖伸直",
    rightArm: "右手扶后腰，位于画面右侧", leftArm: "不可见",
  } });
  assert.equal(parsed.limbPlacement, "左臂：不可见；右臂：右手扶后腰，位于画面右侧；左腿：支撑，膝盖伸直；右腿：脚跟向后勾到小腿高度");
  assert.ok(parsed.instruction.includes(parsed.limbPlacement));
  assert.ok(!parsed.instruction.includes("[object Object]"));
});

test("中文、snake_case 及嵌套的画面左右和接触点保留在对应肢体下", () => {
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement: {
    right_arm: { position: "手腕弯曲", screen_side: "画面左侧", contact_point: "右手捏裙摆提至大腿中部" },
    左臂: "不可见", left_leg: ["左腿支撑", "脚尖向前"], 右腿: "膝盖向前抬起",
    notes: "人物自身左右不等于画面左右",
  } });
  assert.equal(parsed.limbPlacement, "左臂：不可见；右臂：（位置：手腕弯曲；画面侧别：画面左侧；接触点：右手捏裙摆提至大腿中部）；左腿：左腿支撑、脚尖向前；右腿：膝盖向前抬起；补充说明：人物自身左右不等于画面左右");
});

test("必须分别给出左右臂和左右腿，确实在画外的部位保留不可见", () => {
  for (const limbPlacement of [
    { leftArm: "画面外不可见" },
    "左臂：垂下；右手：握杯；双腿：站立",
    "左臂：垂下；右手：握杯；左腿：不可见；右腿：…",
  ]) assert.throws(() => parsePoseReferenceResult({ ...base, limbPlacement }), /须分项描述/);
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement: {
    leftArm: "下垂", rightArm: "右手握杯", leftLeg: "画面外不可见", rightLeg: "画面外不可见",
  } });
  assert.equal(parsed.limbPlacement, "左臂：下垂；右臂：右手握杯；左腿：画面外不可见；右腿：画面外不可见");
});

test("空值、无关对象或任一损坏分项必须拦截，不丢掉坏分项后继续", () => {
  for (const value of [undefined, null, "", "   ", 1, true, [], ["左腿支撑"], {},
    { foo: "bar" }, { constructor: "不是四肢描述" }, { leftArm: "正常", rightArm: null }, { leftLeg: false },
    { leftArm: {} }, { leftArm: ["", "下垂"] }, { leftArm: { position: { a: { b: "过深" } } } },
  ]) {
    assert.throws(() => parsePoseReferenceResult({ ...base, limbPlacement: value }), /limbPlacement.*四肢位置.*未自动重试/s);
  }
  assert.throws(() => parsePoseReferenceResult({ ...base, limbPlacement: "姿势".repeat(601) }), /limbPlacement/);
});

test("长四肢文字不静默截断；超出整段保存上限时明确停止", () => {
  const limbPlacement = "左臂不可见；右手扶后腰；" + "左腿支撑；".repeat(100) + "右腿向后勾起";
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement });
  assert.equal(parsed.limbPlacement, limbPlacement);
  assert.ok(parsed.instruction.includes("右腿向后勾起"));
  assert.throws(() => parsePoseReferenceResult({ ...base,
    orientationEvidence: "朝".repeat(240), limbPlacement: limbPlacement + "证".repeat(1190 - limbPlacement.length),
    poseDescription: "姿".repeat(400), framingDescription: "景".repeat(240),
    compositionDescription: "构".repeat(240),
  }), /超过2000字.*未截断/);
});

test("其他字段仍严格校验，不用默认站姿替换识别失败", () => {
  assert.throws(() => parsePoseReferenceResult({ ...base, limbPlacement: "不可见", poseDescription: "  " }), /poseDescription/);
  assert.throws(() => parsePoseReferenceResult({ ...base, limbPlacement: "不可见", garmentSide: "wrong" }), /garmentSide/);
});

test("真实解析器与三张批处理衔接：对象成功逐张保存，坏数据停止且不重试", async () => {
  const images = ["first", "second", "third"];
  const calls: string[] = [];
  const saved: string[][] = [];
  const results = await runPoseAnalysisBatch(images, async (image) => {
    calls.push(image);
    return { ...parsePoseReferenceResult({ ...base, limbPlacement: {
      leftArm: "画面外", rightArm: "画面外", leftLeg: "左腿支撑", rightLeg: "向后勾起",
    } }),
      referenceImage: image, analysisVersion: POSE_ANALYSIS_VERSION };
  }, { model: "test", providerId: "test", onProgress: async (items) => { saved.push(items.map((item) => item.referenceImage)); } });
  assert.equal(results.length, 3);
  assert.deepEqual(calls, images);
  assert.deepEqual(saved, [["first"], ["first", "second"], images]);
  calls.length = 0;
  await assert.rejects(runPoseAnalysisBatch(images, async (image) => {
    calls.push(image);
    return { ...parsePoseReferenceResult({ ...base, limbPlacement: { leftLeg: null } }), referenceImage: image };
  }, { model: "test", providerId: "test" }), (error: unknown) => {
    assert.ok(error instanceof PoseAnalysisBatchError);
    assert.match(error.message, /第 1 张；已完成 0\/3 张.*limbPlacement/s);
    assert.deepEqual(error.analyses, []);
    return true;
  });
  assert.deepEqual(calls, ["first"]);
});

test("交叉腿、前后站位和承重脚分别保留在生成描述的开头", () => {
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement: {
    leftArm: "画面右侧下垂", rightArm: "画面左侧，屈肘握杯",
    leftLeg: "在右腿前方交叉，膝微弯，左脚向画面左前方跨出，脚尖点地",
    rightLeg: "在后方支撑，右脚踩实地面，小腿部分被左腿遮挡",
  } });
  assert.match(parsed.instruction, /^四肢与接触点：.*左腿：在右腿前方交叉，膝微弯，左脚向画面左前方跨出，脚尖点地；右腿：在后方支撑，右脚踩实地面，小腿部分被左腿遮挡/);
});

test("提示词给出完整 JSON 示例，并明确四肢字段为文字", () => {
  const example = JSON.parse(POSE_REFERENCE_JSON_FORMAT.slice(POSE_REFERENCE_JSON_FORMAT.indexOf('{"limbPlacement"')));
  assert.equal(typeof example.limbPlacement, "string");
  assert.doesNotThrow(() => parsePoseReferenceResult(example, { requireScreenPlacement: true }));
  assert.match(POSE_REFERENCE_JSON_FORMAT, /不要返回嵌套对象或数组/);
});

test("新识别保留髋起点与鞋落点的不同画面侧，并要求先记录双腿关系", () => {
  const reportedPlacement = "左臂（画面右侧）：手掌握住透明塑料杯杯身；右臂（画面左侧）：上臂自然下垂；左腿（画面右侧）：大腿在前且略偏右；右腿（画面左侧）：大腿在后且向左侧分开";
  assert.throws(() => parsePoseReferenceResult({ ...base, limbPlacement: reportedPlacement }, { requireScreenPlacement: true }), /须按画面起始侧描述/);
  const parsed = parsePoseReferenceResult({ ...base, limbPlacement: {
    screenRightArm: "手臂下垂至画面右侧", screenLeftArm: "屈肘，手在画面左侧握杯",
    screenRightLeg: "从画面右侧髋跨过另一腿，鞋位于画面左侧前景近底边",
    screenLeftLeg: "部分被前腿遮挡，后鞋在画面右侧且更靠画面中部",
    legRelation: "前腿斜跨并遮挡后腿；前鞋画面左且更低，后鞋画面右且更高",
  } }, { requireScreenPlacement: true });
  assert.match(parsed.instruction, /^四肢与接触点：双腿关系：前腿斜跨并遮挡后腿/);
  assert.match(parsed.limbPlacement, /画面右起腿：从画面右侧髋跨过另一腿，鞋位于画面左侧前景近底边/);
  assert.match(parsed.limbPlacement, /画面左起臂：屈肘，手在画面左侧握杯/);
  assert.doesNotMatch(parsed.limbPlacement, /人物自身[左右]/);
});

test("同图上部、下部保留全宽和原始左右，下部覆盖原图最底端", async t => {
  const hook = registerHooks({ resolve(specifier, context, next) { return next(specifier === "server-only" ? "next/dist/compiled/server-only/empty.js" : specifier, context); } });
  t.after(() => hook.deregister());
  const { preparePoseReferenceViews } = await import("../src/lib/ai/pose-reference-analysis");
  const width = 60, height = 100;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 3;
    pixels[offset] = x < width / 2 ? 230 : 10;
    pixels[offset + 1] = y * 2;
    pixels[offset + 2] = x < width / 2 ? 10 : 230;
  }
  const input = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
  const views = await preparePoseReferenceViews(input);
  const [full, upper, lower] = await Promise.all(views.map(view => sharp(view).raw().toBuffer({ resolveWithObject: true })));
  assert.deepEqual([full.info.height, upper.info.height, lower.info.height], [100, 64, 68]);
  for (const view of [full, upper, lower]) {
    assert.equal(view.info.width, width);
    assert.ok(view.data[5 * 3] > 210, "画面左边仍为红色");
    assert.ok(view.data[(width - 5) * 3 + 2] > 210, "画面右边仍为蓝色");
  }
  const greenAt = (view: typeof full, y: number) => view.data[(y * width + 5) * 3 + 1];
  assert.ok(Math.abs(greenAt(upper, 1) - greenAt(full, 1)) < 8);
  assert.ok(Math.abs(greenAt(lower, 1) - greenAt(full, 33)) < 8);
  assert.ok(Math.abs(greenAt(lower, 66) - greenAt(full, 98)) < 8);
});
