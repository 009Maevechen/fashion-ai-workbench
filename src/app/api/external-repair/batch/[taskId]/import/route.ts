import { NextResponse } from "next/server";
import {
  importBatchExternalRepairFiles,
  MAX_BATCH_IMPORT_FILES,
} from "@/lib/batch-external-repair-server";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const form = await request.formData();
    const rawFiles = form.getAll("files");
    const rawPaths = form.getAll("relativePaths").map((v) => String(v || ""));
    const files: Array<{ fileName: string; relativePath: string; buffer: Buffer }> = [];

    for (let i = 0; i < rawFiles.length; i += 1) {
      const entry = rawFiles[i];
      if (!(entry instanceof File)) continue;
      if (files.length >= MAX_BATCH_IMPORT_FILES) {
        return NextResponse.json(
          { error: `单次最多导入 ${MAX_BATCH_IMPORT_FILES} 个文件，请分批导入` },
          { status: 400 },
        );
      }
      const buffer = Buffer.from(await entry.arrayBuffer());
      files.push({
        fileName: entry.name || `image_${i + 1}`,
        relativePath: rawPaths[i] || entry.name || `image_${i + 1}`,
        buffer,
      });
    }

    if (!files.length) {
      return NextResponse.json(
        { error: "未收到任何文件，请选择修图文件夹或图片文件" },
        { status: 400 },
      );
    }

    const task = await importBatchExternalRepairFiles({ taskId, files });
    return NextResponse.json({ task });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "批量导入修图文件失败" },
      { status: 400 },
    );
  }
}
