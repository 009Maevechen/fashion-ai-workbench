import { NextResponse } from "next/server";
import { redownloadPendingJobResult } from "@/lib/workflow";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const result = await redownloadPendingJobResult(id);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "重新下载失败" },
      { status: 400 },
    );
  }
}
