import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updateProjectWith, type PartColorOverride } from "@/lib/db";
import type { RecolorVariantPlan } from "@/lib/recolor-region-plan";
import { recolorColorName } from "@/lib/color-sets";
import { detectPartColorDifferences } from "@/lib/part-recolor-detect";
import { resolvePartComparisonTarget } from "@/lib/part-recolor-source";

const batchSchema = z
  .object({
    colorIds: z.array(z.string().min(1)).optional(),
    mode: z.enum(["detect_and_enable", "disable"]).optional(),
  })
  .optional();

type Params = { params: Promise<{ id: string }> };

const MAX_DETECTION_CONCURRENCY = 3;

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runWorker()),
  );
  return results;
}

/**
 * 批量识别当前项目各色款与确认底图之间的「局部差异色部位」，并自动开启局部复色。
 * 也支持一次性关闭多款的局部差异色模式。
 */
export async function POST(req: Request, { params }: Params) {
  try {
    const { id } = await params;
    const rawBody = await req.json().catch(() => undefined);
    const parsed = batchSchema.safeParse(rawBody);
    const mode = parsed.success ? parsed.data?.mode ?? "detect_and_enable" : "detect_and_enable";
    const requestedIds = parsed.success && parsed.data?.colorIds?.length
      ? new Set(parsed.data.colorIds)
      : null;

    const project = await getProject(id);
    if (!project) throw new Error("项目不存在");
    const targetColors = (project.targetColors || []).filter((color) =>
      requestedIds ? requestedIds.has(color.id) : true,
    );
    if (targetColors.length === 0) {
      throw new Error("当前没有可识别的颜色款，请先添加或识别色款");
    }

    if (mode === "disable") {
      const saved = await updateProjectWith(id, (current) => ({
        targetColors: (current.targetColors || []).map((item) =>
          !requestedIds || requestedIds.has(item.id)
            ? {
                ...item,
                partRecolor: {
                  enabled: false,
                  parts: item.partRecolor?.parts || [],
                  detectedAt: item.partRecolor?.detectedAt,
                },
              }
            : item,
        ),
      }));
      return NextResponse.json({
        updatedCount: targetColors.length,
        enabledCount: 0,
        unchangedCount: 0,
        skippedErrors: [],
        targetColors: saved.targetColors,
        summaryMessage: `已关闭 ${targetColors.length} 个色款的仅改局部差异色模式`,
      });
    }

    type DetectionItem =
      | {
          ok: true;
          colorId: string;
          colorName: string;
          parts: PartColorOverride[];
          regionPlan: RecolorVariantPlan;
          unchanged: string[];
        }
      | {
          ok: false;
          colorId: string;
          colorName: string;
          error: string;
        };

    const outcomes = await mapWithConcurrency(
      targetColors,
      MAX_DETECTION_CONCURRENCY,
      async (color): Promise<DetectionItem> => {
        const colorName = recolorColorName(color);
        try {
          const target = resolvePartComparisonTarget(project, color);
          const adjacentVariantHexes = targetColors
            .filter((other) => other.id !== color.id)
            .map((other) => other.userConfirmedHex || other.hex || other.baseHex)
            .filter((hex): hex is string => Boolean(hex && /^#[0-9a-f]{6}$/i.test(hex)));
          const detected = await detectPartColorDifferences({
            baseImage: target.baseImage,
            colorReferenceImage: target.colorReferenceImage,
            cropRegion: target.cropRegion,
            sourceKind: target.sourceKind,
            existingColor: color,
            adjacentVariantHexes,
          });
          return {
            ok: true,
            colorId: color.id,
            colorName,
            parts: detected.parts,
            regionPlan: detected.regionPlan,
            unchanged: detected.unchanged,
          };
        } catch (err) {
          return {
            ok: false,
            colorId: color.id,
            colorName,
            error: err instanceof Error ? err.message : "识别局部差异色失败",
          };
        }
      },
    );

    const detectedMap = new Map(
      outcomes
        .filter((item): item is Extract<DetectionItem, { ok: true }> => item.ok)
        .map((item) => [item.colorId, item]),
    );
    const detectedAt = new Date().toISOString();

    const saved = await updateProjectWith(id, (current) => ({
      targetColors: (current.targetColors || []).map((item) => {
        const hit = detectedMap.get(item.id);
        if (!hit) return item;
        return {
          ...item,
          regionPlan: hit.regionPlan,
          partRecolor: {
            enabled: hit.parts.length > 0,
            parts: hit.parts,
            detectedAt,
          },
        };
      }),
    }));

    const succeeded = outcomes.filter(
      (item): item is Extract<DetectionItem, { ok: true }> => item.ok,
    );
    const skippedErrors = outcomes
      .filter((item): item is Extract<DetectionItem, { ok: false }> => !item.ok)
      .map((item) => ({
        colorId: item.colorId,
        colorName: item.colorName,
        error: item.error,
      }));

    if (succeeded.length === 0 && skippedErrors.length > 0) {
      throw new Error(skippedErrors[0].error);
    }

    const enabledCount = succeeded.filter((item) => item.parts.length > 0).length;
    const unchangedCount = succeeded.filter((item) => item.parts.length === 0).length;
    const summaryParts = [
      `已识别 ${succeeded.length} 个色款的局部差异`,
      enabledCount > 0
        ? `其中 ${enabledCount} 款已自动开启「只改局部差异色，锁定衣身与花纹」`
        : "未检出仅局部不同的款，可手动添加部位或走整件复色",
    ];
    if (unchangedCount > 0) {
      summaryParts.push(`${unchangedCount} 款与底图同色（未开启局部改色）`);
    }
    if (skippedErrors.length > 0) {
      summaryParts.push(`${skippedErrors.length} 款跳过：${skippedErrors[0].colorName}（${skippedErrors[0].error}）`);
    }

    return NextResponse.json({
      updatedCount: succeeded.length,
      enabledCount,
      unchangedCount,
      skippedErrors,
      targetColors: saved.targetColors,
      summaryMessage: summaryParts.join("；"),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "批量识别局部差异色失败" },
      { status: 400 },
    );
  }
}
