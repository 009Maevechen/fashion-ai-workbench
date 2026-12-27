import path from "node:path";
import JSZip from "jszip";
import { NextResponse } from "next/server";
import { getExternalRepairTask, getProject } from "@/lib/db";
import { localImage } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { buildTaskMaterials } from "@/lib/external-repair-server";

export async function GET(
  _: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const project = await getProject(task.projectId);
    const materials = await buildTaskMaterials(task, project);
    const zip = new JSZip();

    zip.file(
      "00_返修指令.txt",
      [
        `SKU: ${task.sku}`,
        `底图尺寸: ${task.baseWidth}x${task.baseHeight}`,
        task.notes ? `备注: ${task.notes}` : "",
        "",
        "=== 复制以下指令到 ChatGPT / Gemini ===",
        task.instruction,
      ]
        .filter(Boolean)
        .join("\n"),
    );

    let index = 1;
    for (const item of materials) {
      if (item.kind === "mask") continue; // 外部工具主要上传干净原图、标注预览和商品特写
      try {
        const buffer = await localImage(item.url);
        const ext = path.extname(item.url.split("?")[0]) || ".png";
        const prefix = String(index).padStart(2, "0");
        const name =
          item.kind === "clean_base"
            ? `${prefix}_干净原图${ext}`
            : item.kind === "annotated_preview"
              ? `${prefix}_标注预览图${ext}`
              : `${prefix}_${safeSegment(item.key)}_${item.label.replace(/[\\/:*?"<>|]/g, "")}${ext}`;
        zip.file(name, buffer);
        index++;
      } catch {
        // 单个可选特写缺失不阻断主素材打包
      }
    }

    const archive = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
    const filename = `${safeSegment(task.sku)}_external_repair_materials.zip`;
    return new NextResponse(new Uint8Array(archive), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(archive.byteLength),
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "打包返修素材失败" },
      { status: 400 },
    );
  }
}
