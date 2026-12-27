import test from "node:test";
import assert from "node:assert/strict";
import type { Job, Project } from "../src/lib/db";
import { posePrompt, resolvePoseReferenceSide } from "../src/lib/ai/prompts/pose";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import {
  NEUTRAL_POSE_INSTRUCTION,
  refreshPoseReferencePayload,
} from "../src/lib/pose-reference-refresh";

const BACK_MARK = "本张姿势参考图展示服装背面";

test("姿势参考图是背面时提示词禁止把正面设计带到背面", () => {
  const back = posePrompt("背对镜头站立", "上衣", "全身", false, true, "保持结构", false, "", "back");
  assert.match(back, new RegExp(BACK_MARK));
  assert.match(back, /正面的立体花朵/);
  assert.match(back, /不得发明装饰、图案或纹理/);
  for (const side of ["front", "side", "unknown"] as const)
    assert.doesNotMatch(
      posePrompt("自然站立", "上衣", "全身", false, true, "保持结构", false, "", side),
      new RegExp(BACK_MARK),
    );
  assert.doesNotMatch(posePrompt("自然站立", "上衣", "全身", false, true, "保持结构"), new RegExp(BACK_MARK));
});

test("没有服装证据图时背面规则也生效", () => {
  const prompt = posePrompt("背对镜头", "上衣", "全身", false, true, "保持结构", [], "", "back");
  assert.match(prompt, new RegExp(BACK_MARK));
});

test("朝向优先用识别结果，缺失时只认明确的背对镜头文字", () => {
  assert.equal(resolvePoseReferenceSide("back", "自然站立"), "back");
  assert.equal(resolvePoseReferenceSide("front", "背对镜头站立"), "front");
  assert.equal(resolvePoseReferenceSide(undefined, "姿势：背对镜头站立，身体向左侧旋转"), "back");
  assert.equal(resolvePoseReferenceSide("unknown", "背对镜头站立"), "back");
  assert.equal(resolvePoseReferenceSide(undefined, "身体正对镜头，背景是楼梯"), "unknown");
  assert.equal(resolvePoseReferenceSide(undefined, undefined), "unknown");
});

test("质检在背面参考图下不把缺少正面设计当缺失，并把混入正面设计判失败", () => {
  const project = {
    assets: { garmentImage: "/api/files/garment.jpg" },
    settings: {
      pose: {
        referenceAnalyses: [{ referenceImage: "/api/files/ref-2.jpg", garmentSide: "back" }],
        poseInstructions: ["", "", ""],
      },
    },
  } as unknown as Project;
  const job = { sourceModelImage: "/model.jpg", slot: 2, poseReferenceImage: "/api/files/ref-2.jpg" } as Job;
  const prompt = garmentConsistencyPrompt("pose", project, job);
  assert.match(prompt, /背面姿势验收/);
  assert.match(prompt, /extraDesigns=false/);
  assert.match(prompt, /不算缺失/);
  const front = garmentConsistencyPrompt("pose", project, { sourceModelImage: "/model.jpg", slot: 1, poseReferenceImage: "/api/files/ref-1.jpg" } as Job);
  assert.doesNotMatch(front, /背面姿势验收/);
});

const analysis = (image: string, instruction: string) => ({
  referenceImage: image,
  instruction,
  shotType: "全身" as const,
  poseDescription: "",
  framingDescription: "",
  compositionDescription: "",
});
const projectWith = (images: string[], analyses: ReturnType<typeof analysis>[] = []) => ({
  assets: { poseReferenceImages: images },
  settings: { pose: { referenceAnalyses: analyses } },
});

test("重新生成按项目当前参考图取值，换过的槽位不再沿用旧描述", () => {
  const result = refreshPoseReferencePayload(
    {
      poseReferenceImages: ["/a1.jpg", "/old2.jpg", "/a3.jpg"],
      poseInstructions: ["姿势一", "姿势：背对镜头站立", "姿势三"],
      referenceMode: "upload",
    },
    projectWith(["/a1.jpg", "/new2.jpg", "/a3.jpg"]),
  );
  assert.deepEqual(result.poseReferenceImages, ["/a1.jpg", "/new2.jpg", "/a3.jpg"]);
  assert.deepEqual(result.poseInstructions, ["姿势一", NEUTRAL_POSE_INSTRUCTION, "姿势三"]);
});

test("换过的槽位有对应识别结果时使用识别描述", () => {
  const result = refreshPoseReferencePayload(
    { poseReferenceImages: ["/a1.jpg", "/old2.jpg", "/a3.jpg"], poseInstructions: ["一", "二", "三"], referenceMode: "upload" },
    projectWith(["/a1.jpg", "/new2.jpg", "/a3.jpg"], [analysis("/new2.jpg", "姿势：正面站立")]),
  );
  assert.equal(result.poseInstructions?.[1], "姿势：正面站立");
});

test("参考图没变时原样保留", () => {
  const result = refreshPoseReferencePayload(
    { poseReferenceImages: ["/a1.jpg", "/a2.jpg", "/a3.jpg"], poseInstructions: ["一", "二", "三"], referenceMode: "upload" },
    projectWith(["/a1.jpg", "/a2.jpg", "/a3.jpg"]),
  );
  assert.deepEqual(result.poseInstructions, ["一", "二", "三"]);
});

test("参考图不完整时给出明确提示，没有可用来源时不改载荷", () => {
  assert.throws(
    () => refreshPoseReferencePayload({ referenceMode: "upload" }, projectWith(["/a1.jpg", "", "/a3.jpg"])),
    /完整的3张/,
  );
  assert.deepEqual(
    refreshPoseReferencePayload({ referenceMode: "library" }, { assets: {}, settings: {} }),
    {},
  );
});

test("姿势库模式使用快照里的参考图", () => {
  const result = refreshPoseReferencePayload(
    { poseReferenceImages: ["/x1.jpg", "/x2.jpg", "/x3.jpg"], poseInstructions: ["一", "二", "三"], referenceMode: "library" },
    {
      assets: { poseReferenceImages: ["/ignored.jpg", "/ignored.jpg", "/ignored.jpg"] },
      poseTemplateSnapshot: {
        poses: [
          { referenceImagePath: "/x1.jpg" },
          { referenceImagePath: "/lib2.jpg" },
          { referenceImagePath: "/x3.jpg" },
        ],
      },
      settings: {},
    },
  );
  assert.deepEqual(result.poseReferenceImages, ["/x1.jpg", "/lib2.jpg", "/x3.jpg"]);
});

test("库图改成商品图框选后，历史任务重试读取当前上传槽位和参考模式", () => {
  const result = refreshPoseReferencePayload(
    { poseReferenceImages: ["/x1.jpg", "/old-library.jpg", "/x3.jpg"], poseInstructions: ["一", "原来的站姿", "三"], referenceMode: "library" },
    { assets: { poseReferenceImages: ["/x1.jpg", "/product-crop.jpg", "/x3.jpg"] }, settings: { pose: { referenceMode: "upload" } } },
  );
  assert.equal(result.referenceMode, "upload");
  assert.deepEqual(result.poseReferenceImages, ["/x1.jpg", "/product-crop.jpg", "/x3.jpg"]);
  assert.deepEqual(result.poseInstructions, ["一", NEUTRAL_POSE_INSTRUCTION, "三"]);
});

test("姿势库模式下缺少模板快照但项目已持久化3张参考图时，重新生成回退读取已持久化参考图", () => {
  const result = refreshPoseReferencePayload(
    { poseReferenceImages: ["/p1.jpg", "/p2.jpg", "/p3.jpg"], poseInstructions: ["一", "二", "三"], referenceMode: "library" },
    {
      assets: { poseReferenceImages: ["/p1.jpg", "/p2.jpg", "/p3.jpg"] },
      settings: { pose: { referenceMode: "library" } },
    },
  );
  assert.equal(result.referenceMode, "library");
  assert.deepEqual(result.poseReferenceImages, ["/p1.jpg", "/p2.jpg", "/p3.jpg"]);
  assert.deepEqual(result.poseInstructions, ["一", "二", "三"]);
});

test("姿势提示词把姿势复刻放在最前并在结尾复核，且要求丢弃底图原姿势", () => {
  const prompt = posePrompt("自然站立", "连衣裙", "上半身", false, true, "保持结构");
  const first = prompt.indexOf("姿势复刻 · 本任务第一目标");
  assert.ok(first > 0 && first < 400, `rule should be near the top, got ${first}`);
  assert.match(prompt, /底图里人物原来的姿势、手的位置、手里拿的东西.*全部作废/);
  assert.match(prompt, /手拉起裙摆、提衣角、扶腰/);
  assert.match(prompt, /三张姿势图必须各自对应各自的参考图，不得三张都画成同一个姿势/);
  assert.match(prompt, /最后再核对一遍姿势/);
  assert.ok(prompt.lastIndexOf("最后再核对一遍姿势") > prompt.indexOf("姿势模板拥有最高优先级"));
  assert.match(prompt, /姿势本身不在“保持不变”之列/);
});

test("姿势质检逐项核对手与衣服的接触，沿用底图姿势判失败", () => {
  const project = { assets: { garmentImage: "/g.jpg" }, settings: { pose: {} }, targetColors: [] } as unknown as Project;
  const withRef = garmentConsistencyPrompt("pose", project, { sourceModelImage: "/model.jpg", slot: 2, poseReferenceImage: "/ref.jpg" } as Job);
  assert.match(withRef, /姿势逐项验收/);
  assert.match(withRef, /沿用了人物底图的原姿势/);
  assert.match(withRef, /checks\.composition=false/);
  assert.doesNotMatch(garmentConsistencyPrompt("pose", project, { sourceModelImage: "/model.jpg", slot: 2 } as Job), /姿势逐项验收/);
});
