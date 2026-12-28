import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteBatchExternalRepairTask,
  getBatchExternalRepairTask,
  patchBatchExternalRepairTask,
} from "@/lib/db";
import { buildBatchExternalRepairPrompt } from "@/lib/batch-external-repair-types";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  commonInstruction: z.string().max(4000).optional(),
  generatedPrompt: z.string().max(20000).optional(),
  editType: z
    .enum(["recolor", "local_repair", "background", "pose", "general"])
    .optional(),
  externalPlatform: z.enum(["chatgpt", "gemini", "other"]).optional(),
  itemInstructions: z.record(z.string(), z.string().max(2000)).optional(),
  regeneratePrompt: z.boolean().optional(),
});

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  const { taskId } = await params;
  const task = await getBatchExternalRepairTask(taskId);
  if (!task) {
    return NextResponse.json({ error: "批量外部修图任务不存在" }, { status: 404 });
  }
  return NextResponse.json({ task });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const existing = await getBatchExternalRepairTask(taskId);
    if (!existing) {
      return NextResponse.json({ error: "批量外部修图任务不存在" }, { status: 404 });
    }
    const body = patchSchema.parse(await request.json());
    const nextItems = body.itemInstructions
      ? existing.items.map((item) =>
          body.itemInstructions![item.itemId] !== undefined
            ? { ...item, itemInstruction: body.itemInstructions![item.itemId] }
            : item,
        )
      : existing.items;
    const nextCommon = body.commonInstruction ?? existing.commonInstruction;
    const uniqueColors = new Set(
      nextItems.map((i) => i.targetColorId || i.colorName || "").filter(Boolean),
    );
    const uniqueRefs = new Set([
      ...nextItems.flatMap((i) => i.productRefUrls),
      ...nextItems.flatMap((i) => i.colorRefUrls),
    ]);
    const nextPrompt = body.regeneratePrompt
      ? buildBatchExternalRepairPrompt({
          items: nextItems,
          commonInstruction: nextCommon,
          referenceCount: uniqueRefs.size,
          hasMultipleColors: uniqueColors.size > 1,
        })
      : (body.generatedPrompt ?? existing.generatedPrompt);

    const updated = await patchBatchExternalRepairTask(taskId, {
      commonInstruction: nextCommon,
      generatedPrompt: nextPrompt,
      editType: body.editType ?? existing.editType,
      externalPlatform: body.externalPlatform ?? existing.externalPlatform,
      items: nextItems,
    });
    return NextResponse.json({ task: updated });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "更新批量外部修图任务失败" },
      { status: 400 },
    );
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  const { taskId } = await params;
  const deleted = await deleteBatchExternalRepairTask(taskId);
  if (!deleted) {
    return NextResponse.json({ error: "批量外部修图任务不存在" }, { status: 404 });
  }
  return new NextResponse(null, { status: 204 });
}
