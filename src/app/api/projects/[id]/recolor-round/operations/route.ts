import { NextResponse } from "next/server";
import { getProject, listOperations } from "@/lib/db";
import { classifyRecolorBatchOperation } from "@/lib/recolor-operation-state";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const id = (await params).id;
  const project = await getProject(id);
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const roundId = project.recolorRound?.id;
  const operations = await listOperations(id);
  const byColor: Record<
    string,
    {
      state: "none" | "active" | "pre_submission_failed" | "submitted_or_completed";
      operationId?: string;
      status?: string;
      reason?: string;
      uncertainSubmission?: boolean;
      jobCount?: number;
      runtimeVersion?: string;
      updatedAt?: string;
    }
  > = {};

  for (const color of project.targetColors || []) {
    const hasResults = Boolean(
      (color.poseResults || []).some(Boolean) ||
        (color.confirmedPoseResults || []).some(Boolean),
    );
    const classified = classifyRecolorBatchOperation(operations, roundId, color.id, hasResults);
    if (classified.state === "none") {
      byColor[color.id] = { state: "none" };
    } else {
      const payload = (classified.operation.payload || {}) as Record<string, unknown>;
      byColor[color.id] = {
        state: classified.state,
        operationId: classified.operation.id,
        status: classified.operation.status,
        reason: "reason" in classified ? classified.reason : undefined,
        uncertainSubmission:
          "uncertainSubmission" in classified ? classified.uncertainSubmission : undefined,
        jobCount: classified.operation.jobIds?.length || 0,
        runtimeVersion:
          typeof payload.workflowRuntimeVersion === "string"
            ? payload.workflowRuntimeVersion
            : undefined,
        updatedAt: classified.operation.updatedAt || classified.operation.createdAt,
      };
    }
  }

  return NextResponse.json({ roundId, byColor });
}
