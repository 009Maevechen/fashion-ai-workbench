import { notFound } from "next/navigation";
import { listProjects } from "@/lib/db";
import { PROJECT_SEGMENTS, type ProjectSegment } from "@/lib/project-navigation";
import WorkflowOverview from "@/components/WorkflowOverview";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ segment: string }> }) {
  const { segment } = await params;
  if (!PROJECT_SEGMENTS.includes(segment as ProjectSegment)) notFound();
  return <WorkflowOverview key={segment} segment={segment as ProjectSegment} initial={await listProjects()} />;
}
