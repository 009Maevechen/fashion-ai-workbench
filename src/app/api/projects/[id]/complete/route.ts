import { NextResponse } from "next/server";
import { getProject, listJobs, updateProject } from "@/lib/db";
import { finalPackageIssues, finalPackagePhotoCount } from "@/lib/final-package";
import { archiveFinalDeliverables, collectFinalEntries } from "@/lib/final-archive";
import { localImage } from "@/lib/ai/storage";
import { hasExplicitFinalDir, runtimeFinalDir } from "@/lib/runtime-paths";

export async function POST(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const project = await getProject(id);
    if (!project) throw new Error("项目不存在");
    if (project.status === "已完成") throw new Error("项目已完成，无需重复归档");
    if (finalPackagePhotoCount(project) === 0) throw new Error("当前货号还没有可导出的结果照片");
    const issues = finalPackageIssues(project);
    if (issues.length) throw new Error(`完成前请处理：${issues.join("；")}`);
    const jobs = await listJobs({ projectId: id });
    const entries = collectFinalEntries(project, jobs);
    for (const url of [...new Set([project.confirmedTryonImage, ...entries.map(entry => entry.url)].filter(Boolean) as string[])]) {
      try {
        await localImage(url);
      } catch (error) {
        throw new Error(`交付图片不可读取：${error instanceof Error ? error.message : "文件读取失败"}`);
      }
    }
    const { archived } = await archiveFinalDeliverables(project, jobs);
    if (archived.length !== entries.length) throw new Error("交付图片未全部归档，请检查保存文件后重试");
    const updated = await updateProject(id, {
      status: "已完成",
      dependencyStatus: "current",
      stepStatuses: { ...project.stepStatuses, "5": "completed" },
    });
    return NextResponse.json({
      ...updated,
      archivedCount: archived.length,
      finalDir: runtimeFinalDir(),
      finalDirExplicit: hasExplicitFinalDir(),
      tempCleanedBytes: 0,
      processFilesPreserved: true,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "无法完成项目" }, { status: 400 });
  }
}
