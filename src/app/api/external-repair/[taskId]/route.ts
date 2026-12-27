import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteExternalRepairTask,
  getExternalRepairTask,
  patchExternalRepairTask,
} from "@/lib/db";
import { buildTaskMaterials } from "@/lib/external-repair-server";

const patchSchema = z.object({
  issueDescription: z.string().max(600).optional(),
  targetChange: z.string().max(600).optional(),
  instruction: z.string().max(3000).optional(),
  notes: z.string().max(1000).optional(),
  externalSource: z.enum(["chatgpt", "gemini", "other"]).optional(),
});

export async function GET(
  _: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const materials = await buildTaskMaterials(task);
    return NextResponse.json({ task, materials });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取返修任务失败" },
      { status: 400 },
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const input = patchSchema.parse(await request.json());
    const updated = await patchExternalRepairTask(taskId, {
      ...(input.issueDescription !== undefined
        ? { issueDescription: input.issueDescription.trim() }
        : {}),
      ...(input.targetChange !== undefined
        ? { targetChange: input.targetChange.trim() }
        : {}),
      ...(input.instruction !== undefined
        ? { instruction: input.instruction.trim() }
        : {}),
      ...(input.notes !== undefined
        ? { notes: input.notes.trim() || undefined }
        : {}),
      ...(input.externalSource !== undefined
        ? { externalSource: input.externalSource }
        : {}),
    });
    if (!updated) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const materials = await buildTaskMaterials(updated);
    return NextResponse.json({ task: updated, materials });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "更新返修任务失败" },
      { status: 400 },
    );
  }
}

export async function DELETE(
  _: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const removed = await deleteExternalRepairTask(taskId);
    if (!removed) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "删除返修任务失败" },
      { status: 400 },
    );
  }
}
