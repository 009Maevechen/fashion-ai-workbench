import { NextResponse } from "next/server";
import { z } from "zod";
import {
  applyBatchExternalRepairPairs,
  revertBatchExternalRepairItems,
} from "@/lib/batch-external-repair-server";

export const dynamic = "force-dynamic";

const applySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("apply"),
    pairs: z
      .array(
        z.object({
          itemId: z.string().min(1),
          candidateId: z.string().min(1),
          forceOnConflict: z.boolean().optional(),
        }),
      )
      .min(1),
    externalSource: z.enum(["chatgpt", "gemini", "other"]).optional(),
  }),
  z.object({
    action: z.literal("revert"),
    itemIds: z.array(z.string().min(1)).optional(),
  }),
]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const body = applySchema.parse(await request.json());
    if (body.action === "revert") {
      const outcome = await revertBatchExternalRepairItems({
        taskId,
        itemIds: body.itemIds,
      });
      return NextResponse.json(outcome);
    }
    const outcome = await applyBatchExternalRepairPairs({
      taskId,
      pairs: body.pairs,
      externalSource: body.externalSource,
    });
    return NextResponse.json(outcome);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "批量归位或撤销失败" },
      { status: 400 },
    );
  }
}
