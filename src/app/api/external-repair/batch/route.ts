import { NextResponse } from "next/server";
import { z } from "zod";
import { listBatchExternalRepairTasks } from "@/lib/db";
import { createBatchExternalRepairTask } from "@/lib/batch-external-repair-server";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  projectId: z.string().min(1),
  jobIds: z.array(z.string().min(1)).min(1).max(60),
  commonInstruction: z.string().max(4000).optional(),
  itemInstructions: z.record(z.string(), z.string().max(2000)).optional(),
  editType: z
    .enum(["recolor", "local_repair", "background", "pose", "general"])
    .optional(),
  externalPlatform: z.enum(["chatgpt", "gemini", "other"]).optional(),
});

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const projectId = url.searchParams.get("projectId") || undefined;
    const tasks = await listBatchExternalRepairTasks({ projectId });
    return NextResponse.json({ tasks });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取批量外部修图任务失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = createSchema.parse(await request.json());
    const task = await createBatchExternalRepairTask(body);
    return NextResponse.json({ task }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "创建批量外部修图任务失败" },
      { status: 400 },
    );
  }
}
