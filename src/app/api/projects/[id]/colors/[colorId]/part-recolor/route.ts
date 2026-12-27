import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updateProjectWith } from "@/lib/db";
import { detectPartColorDifferences } from "@/lib/part-recolor-detect";
import { normalizePartOverrides } from "@/lib/part-recolor";
import { resolvePartComparisonTarget } from "@/lib/part-recolor-source";
import {
  deriveRecolorExecutionMode,
  ensureColorVariantPlan,
  planRegionsToPartOverrides,
  type RecolorVariantPlan,
} from "@/lib/recolor-region-plan";

const detectSchema = z
  .object({
    autoEnable: z.boolean().optional(),
  })
  .optional();

const regionPlanSchema = z
  .object({
    version: z.literal(2),
    colorId: z.string(),
    mode: z.enum(["part_only", "body_and_parts", "uniform_body"]),
    detectedAt: z.string().optional(),
    unchangedDescriptions: z.array(z.string()).optional(),
    referenceVersion: z.any().optional(),
    regions: z.array(z.any()).max(24),
  })
  .optional();

const saveSchema = z.object({
  enabled: z.boolean(),
  parts: z.array(z.unknown()).max(12).optional(),
  regionPlan: regionPlanSchema,
  confirmReliableOnly: z.boolean().optional(),
});

type Params = { params: Promise<{ id: string; colorId: string }> };

// 识别：对比三姿势底图和该颜色款的实拍图，结合原图像素精准取样并保留用户已锁定配色。
export async function POST(req: Request, { params }: Params) {
  try {
    const { id, colorId } = await params;
    const rawBody = await req.json().catch(() => undefined);
    const parsedBody = detectSchema.safeParse(rawBody);
    const autoEnable = parsedBody.success ? parsedBody.data?.autoEnable !== false : true;
    const project = await getProject(id);
    if (!project) throw new Error("项目不存在");
    const color = (project.targetColors || []).find((item) => item.id === colorId);
    if (!color) throw new Error("颜色款不存在");
    const target = resolvePartComparisonTarget(project, color);
    const adjacentVariantHexes = (project.targetColors || [])
      .filter((other) => other.id !== colorId)
      .map((other) => other.userConfirmedHex || other.hex || other.baseHex)
      .filter((hex): hex is string => Boolean(hex && /^#[0-9a-f]{6}$/i.test(hex)));

    const result = await detectPartColorDifferences({
      baseImage: target.baseImage,
      colorReferenceImage: target.colorReferenceImage,
      cropRegion: target.cropRegion,
      sourceKind: target.sourceKind,
      existingColor: color,
      adjacentVariantHexes,
    });

    const hasLowConfidence = result.regionPlan.regions.some(
      (region) => region.enabled && !region.confirmed && region.needsReview,
    );
    const nextEnabled =
      result.parts.length > 0
        ? autoEnable
          ? true
          : (color.partRecolor?.enabled ?? false)
        : false;

    const saved = await updateProjectWith(id, (current) => ({
      targetColors: (current.targetColors || []).map((item) =>
        item.id === colorId
          ? {
              ...item,
              regionPlan: result.regionPlan,
              partRecolor: {
                enabled: nextEnabled,
                parts: result.parts,
                detectedAt: new Date().toISOString(),
              },
            }
          : item,
      ),
    }));
    const updated = (saved.targetColors || []).find((item) => item.id === colorId);
    return NextResponse.json({
      partRecolor: updated?.partRecolor,
      regionPlan: updated?.regionPlan,
      referenceVersion: result.referenceVersion,
      unchanged: result.unchanged,
      notes: [
        ...result.notes,
        ...(result.sameGarment ? [] : ["参考图的款式结构与底图可能不同，复色只改颜色不改结构，请核对识别结果"]),
        ...(hasLowConfidence ? ["部分区域像素取样存在相近色歧义或低清证据，请点击黄色待核对部位快速确认"] : []),
        ...(result.parts.length ? [] : ["没有发现颜色不同的部位（与底图同色）；如果你确定有，可以手动添加"]),
      ],
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "识别局部差异色失败" },
      { status: 400 },
    );
  }
}

// 保存：同步更新 `regionPlan` 与兼容的 `partRecolor`（支持一键确认全部可靠部位、锁定与局部取消）。不调用模型。
export async function PUT(request: Request, { params }: Params) {
  try {
    const { id, colorId } = await params;
    const input = saveSchema.parse(await request.json());

    const saved = await updateProjectWith(id, (current) => {
      const existing = (current.targetColors || []).find((item) => item.id === colorId);
      if (!existing) throw new Error("颜色款不存在");

      if (input.confirmReliableOnly) {
        const plan = ensureColorVariantPlan(existing);
        const nextRegions = plan.regions.map((region) =>
          !region.needsReview && region.confidence >= 0.72
            ? { ...region, confirmed: true }
            : region,
        );
        const nextPlan: RecolorVariantPlan = {
          ...plan,
          mode: deriveRecolorExecutionMode(nextRegions),
          regions: nextRegions,
        };
        const syncedParts = planRegionsToPartOverrides(nextRegions);
        return {
          targetColors: (current.targetColors || []).map((item) =>
            item.id === colorId
              ? {
                  ...item,
                  regionPlan: nextPlan,
                  partRecolor: {
                    enabled: syncedParts.length > 0 ? (item.partRecolor?.enabled ?? true) : false,
                    parts: syncedParts,
                    detectedAt: item.partRecolor?.detectedAt,
                  },
                }
              : item,
          ),
        };
      }

      if (input.regionPlan) {
        const regions = input.regionPlan.regions as RecolorVariantPlan["regions"];
        const nextPlan: RecolorVariantPlan = {
          ...input.regionPlan,
          version: 2,
          colorId,
          mode: deriveRecolorExecutionMode(regions),
          regions,
        };
        const syncedParts = planRegionsToPartOverrides(regions);
        if (input.enabled && !syncedParts.length) {
          throw new Error("请至少保留一个开启的服装部位再启用智能复色");
        }
        return {
          targetColors: (current.targetColors || []).map((item) =>
            item.id === colorId
              ? {
                  ...item,
                  regionPlan: nextPlan,
                  partRecolor: {
                    enabled: input.enabled && syncedParts.length > 0,
                    parts: syncedParts,
                    detectedAt: item.partRecolor?.detectedAt || nextPlan.detectedAt,
                  },
                }
              : item,
          ),
        };
      }

      const parts = normalizePartOverrides(input.parts || []);
      if (input.enabled && !parts.length) {
        throw new Error("请至少添加一个要换色的部位，再开启局部换色");
      }
      const nextColor = {
        ...existing,
        regionPlan: undefined,
        partRecolor: { enabled: input.enabled, parts, detectedAt: existing.partRecolor?.detectedAt },
      };
      const nextPlan = ensureColorVariantPlan(nextColor);
      return {
        targetColors: (current.targetColors || []).map((item) =>
          item.id === colorId
            ? {
                ...item,
                regionPlan: nextPlan,
                partRecolor: nextColor.partRecolor,
              }
            : item,
        ),
      };
    });

    const updated = (saved.targetColors || []).find((item) => item.id === colorId);
    return NextResponse.json({
      partRecolor: updated?.partRecolor,
      regionPlan: updated?.regionPlan,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "保存局部换色失败" },
      { status: 400 },
    );
  }
}
