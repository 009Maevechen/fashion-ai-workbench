import { NextResponse } from "next/server";
import { getBatchExternalRepairTask } from "@/lib/db";
import { buildBatchExternalRepairZip } from "@/lib/batch-external-repair-server";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getBatchExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "批量外部修图任务不存在" }, { status: 404 });
    }
    const { zipBuffer, fileName } = await buildBatchExternalRepairZip(task);
    const encoded = encodeURIComponent(fileName);
    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="external-repair-batch.zip"; filename*=UTF-8''${encoded}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "导出修图素材 ZIP 失败" },
      { status: 500 },
    );
  }
}
