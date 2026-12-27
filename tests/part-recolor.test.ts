import test from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import type { Project, TargetColor } from "../src/lib/db";
import { colorSetIssue } from "../src/lib/color-sets";
import { buildRecolorTask } from "../src/lib/recolor-task";
import { describePartOverride, usesPartRecolor } from "../src/lib/part-recolor";

// Allow testing server-only helper modules under node --test.
const originalLoad = (
  Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  }
)._load;
(
  Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  }
)._load = function patchedLoad(request, parent, isMain) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};

function makeColor(overrides: Partial<TargetColor> = {}): TargetColor {
  return {
    id: "color-1",
    name: "红色领口款",
    hex: "",
    status: "ready",
    partRecolor: {
      enabled: true,
      parts: [
        {
          part: "collar",
          location: "圆领罗纹",
          colorName: "正红色",
          hex: "#C81D25",
          confidence: 0.95,
          source: "ai",
          confirmed: true,
        },
        {
          part: "cuff",
          location: "左右罗纹袖口",
          colorName: "正红色",
          hex: "#C81D25",
          confidence: 0.92,
          source: "ai",
          confirmed: true,
        },
        {
          part: "button",
          colorName: "金色",
          hex: "#D4AF37",
          confidence: 0.9,
          source: "ai",
          confirmed: true,
        },
      ],
    },
    ...overrides,
  };
}

function makeProject(colorOverrides: Partial<TargetColor> = {}): Project {
  const color = makeColor(colorOverrides);
  return {
    id: "proj-zm11832",
    sku: "ZM11832",
    productName: "ZM11832",
    productType: "上衣",
    currentStep: 4,
    status: "active",
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    settings: {
      recolor: {
        mode: "standard",
        garmentArea: "全件（上衣）",
        protectedAreas: [],
        extraRequirements: "",
        sourceMode: "confirmed",
      },
    },
    assets: {
      colorReferenceImage: "/api/files/shared-ref.jpg",
      colorReferenceCropImage: "/api/files/shared-ref-crop.jpg",
    },
    confirmedPoseImages: [
      "/api/files/pose-1.jpg",
      "/api/files/pose-2.jpg",
      "/api/files/pose-3.jpg",
    ],
    targetColors: [color],
  };
}

test("开启局部差异色模式时，即使未设主体色也不再报错缺少颜色或复杂款参考图", () => {
  const color = makeColor({
    designDetails: ["条纹", "领口罗纹"],
  });
  assert.equal(usesPartRecolor(color), true);
  assert.equal(colorSetIssue(color), "复色结果 0/3");
});

test("buildRecolorTask 在局部差异色模式下保留 partOnly 并过滤纽扣等五金件", () => {
  const color = makeColor();
  const task = buildRecolorTask(color, "全件（上衣）");
  assert.equal(task.partOnly, true);
  assert.equal(task.parts.length, 2);
  assert.deepEqual(
    task.parts.map((item) => item.part),
    ["collar", "cuff"],
  );
  assert.match(describePartOverride(task.parts[0]), /领口/);
});

test("resolvePartComparisonTarget 优先独立参考图，其次已裁图，再其次共享参考图+框选", async () => {
  const { resolvePartComparisonTarget } = await import(
    "../src/lib/part-recolor-source"
  );

  const projectSharedBox = makeProject({
    cropImage: undefined,
    cropRegion: { x: 0.1, y: 0.2, width: 0.3, height: 0.6 },
  });
  const sharedRes = resolvePartComparisonTarget(
    projectSharedBox,
    projectSharedBox.targetColors![0],
  );
  assert.equal(sharedRes.sourceKind, "shared_box");
  assert.equal(sharedRes.colorReferenceImage, "/api/files/shared-ref-crop.jpg");
  assert.deepEqual(sharedRes.cropRegion, { x: 0.1, y: 0.2, width: 0.3, height: 0.6 });

  const projectCrop = makeProject({
    cropImage: "/api/files/cropped-variant.jpg",
    cropRegion: { x: 0.1, y: 0.2, width: 0.3, height: 0.6 },
  });
  const cropRes = resolvePartComparisonTarget(
    projectCrop,
    projectCrop.targetColors![0],
  );
  assert.equal(cropRes.sourceKind, "crop");
  assert.equal(cropRes.colorReferenceImage, "/api/files/cropped-variant.jpg");
  assert.equal(cropRes.cropRegion, undefined);

  const projectIndependent = makeProject({
    cropImage: "/api/files/cropped-variant.jpg",
    referenceImages: [
      {
        id: "ref-ind",
        path: "/api/files/independent.jpg",
        hash: "hash-ind",
        role: "primary",
        isPrimary: true,
        uploadedAt: "2026-12-17T00:00:00.000Z",
      },
    ],
  });
  const indRes = resolvePartComparisonTarget(
    projectIndependent,
    projectIndependent.targetColors![0],
  );
  assert.equal(indRes.sourceKind, "independent");
  assert.equal(indRes.colorReferenceImage, "/api/files/independent.jpg");
});
