import test from "node:test";
import assert from "node:assert/strict";
import type { GarmentDetailLock, GarmentDetailLockValue, Job, Project } from "../src/lib/db";
import { garmentConsistencyPrompt } from "../src/lib/ai/prompts/consistency";
import { GARMENT_DETAIL_FIELD_KEYS } from "../src/lib/garment-detail-lock";

const project = {
  assets: { garmentImage: "/api/files/garment.jpg" },
  profile: { attributes: { fabric: "针织", fabricTexture: "罗纹" } },
  targetColors: [
    {
      id: "brown",
      name: "深卡其色",
      outputName: "深卡其色黑色扣子",
      hex: "#8B7355",
      trimColorName: "黑边",
      trimHex: "#101010",
      structureMode: "same_style",
      styleRelation: "same",
    },
  ],
} as Project;
const job = { targetColorId: "brown", colorName: "深卡其色" } as Job;

test("姿势一致性允许动作变化但严格锁定人物身份与服装", () => {
  const prompt = garmentConsistencyPrompt("pose", project, {
    ...job,
    poseReferenceImage: "/api/files/pose-reference.jpg",
    sourceModelImage: "/api/files/model-source.jpg",
  } as Job);
  assert.match(prompt, /结果必须是人物底图中的同一个真人/);
  assert.match(prompt, /姿势改变不等于允许换人/);
  assert.match(prompt, /不得复制姿势参考图中的人物/);
  assert.match(prompt, /checks.person 必须为 false/);
  assert.match(prompt, /第2张是唯一姿势参考图/);
  assert.match(prompt, /逐项比较头部角度、肩线、躯干转向、骨盆/);
  assert.match(prompt, /手掌接触点/);
  assert.match(prompt, /不得左右镜像或交换左右肢体/);
  assert.match(prompt, /checks.composition=false/);
  assert.match(prompt, /全身\/半身范围、裁切边界、人物占画面比例/);
  assert.match(prompt, /相机距离、高度、俯仰角、左右机位和透视/);
  assert.match(prompt, /面料材质/);
  assert.match(prompt, /织法与纹理/);
  assert.doesNotMatch(prompt, /"repairTargets"/);
});

test("换装一致性以原产品服装为基准并忽略模特差异", () => {
  const prompt = garmentConsistencyPrompt("tryon", project, job);
  assert.match(prompt, /这是服装换装候选图/);
  assert.match(
    prompt,
    /服装类型、版型、材质、面料、纹理、颜色、包边和全部设计细节完全一致/,
  );
  assert.match(prompt, /模特、姿势、构图和背景差异不算服装不一致/);
  assert.match(prompt, /结果只能对应其中同一件、同一颜色款/);
  assert.match(prompt, /面料一比一硬门槛/);
  assert.match(prompt, /纱线粗细/);
  assert.match(prompt, /material=false或texture=false/);
  assert.match(prompt, /"singleSourceGarment":boolean/);
  assert.match(prompt, /"repairTargets"/);
});

test("换装验收使用当次保护快照，后来换款不能把历史细节写入旧任务", () => {
  const fields = Object.fromEntries<GarmentDetailLockValue>(GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, {
    value: "无法从图片确认", confidence: 0, visibility: "not_visible", sourceRoles: [],
  }])) as GarmentDetailLock["fields"];
  fields.pocketCount = { value: "新款四个口袋", confidence: 1, visibility: "visible", sourceRoles: ["garment_primary"] };
  const changedProject: Project = {
    ...project,
    profile: { attributes: { fabric: "新款灯芯绒", specialDesign: "新款装饰袋盖" } },
    garmentDetailLock: {
      version: "garment-detail-lock-v2", status: "locked", sourceSignature: "new", productType: "上衣",
      sourceImage: "/api/files/new-product.jpg",
      fields,
      protectedDetails: [], issues: [], lockedAt: "",
      detailReferences: [{ role: "pockets", label: "新款口袋特写", image: "/api/files/new-pocket.jpg", priority: 100 }],
    },
  };
  const oldJob: Job = {
    ...job,
    inputImages: ["/api/files/model.jpg", "/api/files/old-product.jpg"],
    detailReferenceImages: [],
    tryonEditTask: {
      version: "tryon-edit-task-v1", task: "换装",
      sourceOfTruth: { garment: "本次产品图", personAndScene: "模特图", replaceTarget: "原衣" },
      mustPreservePerson: [], mustReplaceGarment: [], forbiddenChanges: [], qualityRequirements: [], reviewWarnings: [],
      garmentProtectedDetails: ["口袋数量：无（产品证据已确认不存在，禁止添加）", "门襟：单头拉链"],
    },
  };
  const prompt = garmentConsistencyPrompt("tryon", changedProject, oldJob);
  assert.match(prompt, /口袋数量：无（产品证据已确认不存在，禁止添加）/);
  assert.match(prompt, /门襟：单头拉链/);
  assert.doesNotMatch(prompt, /新款四个口袋|新款灯芯绒|新款装饰袋盖|新款口袋特写/);
  const legacyJob = { ...oldJob, tryonEditTask: undefined };
  assert.doesNotMatch(garmentConsistencyPrompt("tryon", changedProject, legacyJob), /新款四个口袋|新款灯芯绒|新款装饰袋盖|新款口袋特写/);
});

test("无独立图的简单复色以第一张锁款式并按基本色检查", () => {
  const prompt = garmentConsistencyPrompt("recolor", project, job);
  assert.match(prompt, /深卡其色/);
  assert.match(prompt, /#8B7355/);
  assert.doesNotMatch(prompt, /黑边/);
  assert.match(
    prompt,
    /第1张已确认姿势图是人物、姿势、动作、景别、构图、背景、画面样式、服装版型、结构、面料、纹理、垂感、扣子五金和全部颜色区域布局的唯一底图/,
  );
  assert.match(prompt, /当前没有颜色参考图，仅允许按人工基本色检查简单单色复色/);
  assert.match(prompt, /当前颜色款没有获准改变结构/);
  assert.match(prompt, /扣子\/五金颜色仍以第1张为准/);
  assert.match(prompt, /任何款式变化、颜色错位、历史颜色混入/);
  assert.match(prompt, /\"colorMapping\":boolean/);
  assert.match(prompt, /\"regionIsolation\":boolean/);
  assert.match(prompt, /\"cleanliness\":boolean/);
  assert.match(prompt, /\"toneIntegrity\":boolean/);
  assert.match(prompt, /\"artifactFree\":boolean/);
  assert.match(prompt, /灰雾脏感/);
  assert.match(prompt, /全局色调改变/);
  assert.doesNotMatch(prompt, /"repairTargets"/);
});

test("复色质检只使用当前颜色款唯一生效的独立参考图", () => {
  const independentProject = {
    ...project,
    targetColors: [
      {
        ...project.targetColors![0],
        referenceImages: [
          {
            id: "primary",
            path: "/api/files/brown-main.jpg",
            hash: "1",
            role: "primary",
            isPrimary: true,
            uploadedAt: "2026-09-15T00:00:00.000Z",
          },
          {
            id: "detail",
            path: "/api/files/brown-detail.jpg",
            hash: "2",
            role: "supporting",
            isPrimary: false,
            uploadedAt: "2026-09-15T00:00:00.000Z",
          },
        ],
      },
    ],
  } as Project;
  const prompt = garmentConsistencyPrompt("recolor", independentProject, job);
  assert.match(prompt, /第2张是当前颜色款参考图/);
  assert.match(prompt, /第3张是复色结果图/);
  assert.match(prompt, /历史独立图、SKU 级多色图/);
});
