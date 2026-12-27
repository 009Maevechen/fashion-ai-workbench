import { NextResponse } from "next/server";
import { runUnifiedConsistencyCheck } from "@/lib/ai/qc-orchestrator";
import type { QcCheckScope } from "@/lib/ai/garment-consistency";

const ALLOWED_SCOPES = new Set<QcCheckScope>(["full", "garment", "pose_anatomy", "pose_skeleton"]);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const projectId = (await params).id;
    const body = (await request.json()) as { jobId?: string; scope?: string };
    if (!body.jobId) throw new Error("缺少需要检测的生成任务");
    const scope: QcCheckScope =
      body.scope && ALLOWED_SCOPES.has(body.scope as QcCheckScope) ? (body.scope as QcCheckScope) : "full";
    const result = await runUnifiedConsistencyCheck(projectId, body.jobId, {
      scope,
      trigger: "manual",
    });
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "AI服装一致性检测失败" },
      { status: 400 },
    );
  }
}
