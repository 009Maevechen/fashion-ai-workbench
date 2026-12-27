import { NextResponse } from "next/server";
import { applyTableAssetsToProject, type ApplyTableAssetsInput } from "@/lib/table-sku-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as ApplyTableAssetsInput;
    if (!body?.sku?.trim()) {
      return NextResponse.json({ error: "缺少有效货号（SKU）" }, { status: 400 });
    }
    const result = await applyTableAssetsToProject(body);
    return NextResponse.json({
      projectId: result.project.id,
      sku: result.project.sku,
      project: result.project,
      applied: result.applied,
      skippedConfirmedSlots: result.skippedConfirmedSlots,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "保存正式素材失败" },
      { status: 400 },
    );
  }
}
