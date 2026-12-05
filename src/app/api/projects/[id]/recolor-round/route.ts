import { NextResponse } from "next/server";
import { startRecolorRound } from "@/lib/db";

export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try { return NextResponse.json(await startRecolorRound((await params).id)); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "新轮次创建失败" }, { status: 409 }); }
}
