import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getWorkflowModelBindings,
  getWorkflowRuntimeSummary,
  patchWorkflowModelBinding,
  saveWorkflowModelBindings,
} from "@/lib/ai/provider-settings";

const selection = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1).max(200),
});
const binding = z.object({
  primary: selection.optional(),
  fallback: selection.optional(),
});
const schema = z.object({
  product: binding,
  tryon: binding,
  pose: binding,
  recolor: binding,
  qc: binding,
  research: binding,
  assistant: binding,
  correction: binding,
  "prompt-optimize": binding,
});
const patchSchema = z.object({
  workflow: z.enum([
    "product",
    "tryon",
    "pose",
    "recolor",
    "qc",
    "research",
    "assistant",
    "correction",
    "prompt-optimize",
  ]),
  slot: z.enum(["primary", "fallback"]),
  selection: selection.optional(),
});
export const dynamic = "force-dynamic";
export async function GET() {
  return NextResponse.json({
    bindings: await getWorkflowModelBindings(),
    runtime: await getWorkflowRuntimeSummary(),
  });
}
export async function PUT(request: Request) {
  try {
    const bindings = await saveWorkflowModelBindings(
      schema.parse(await request.json()),
    );
    return NextResponse.json({
      bindings,
      runtime: await getWorkflowRuntimeSummary(),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "工作流模型绑定保存失败",
      },
      { status: 400 },
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const input = patchSchema.parse(await request.json());
    const bindings = await patchWorkflowModelBinding(
      input.workflow,
      input.slot,
      input.selection,
    );
    return NextResponse.json({
      bindings,
      runtime: await getWorkflowRuntimeSummary(),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "工作流模型切换失败",
      },
      { status: 400 },
    );
  }
}
