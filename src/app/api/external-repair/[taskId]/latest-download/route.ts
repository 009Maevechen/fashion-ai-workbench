import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getExternalRepairTask } from "@/lib/db";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_DOWNLOAD_SCAN_BYTES = 30 * 1024 * 1024;

function downloadsDir() {
  return path.join(os.homedir(), "Downloads");
}

function mimeForExt(ext: string) {
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const query = new URL(request.url).searchParams;
    const sinceParam = Number(query.get("sinceMs") || 0);
    const taskCreatedMs = Date.parse(task.createdAt) || 0;
    // 默认查找任务创建后（或最近 20 分钟内）下载的最新图片
    const cutoffMs =
      sinceParam > 0
        ? sinceParam
        : Math.max(taskCreatedMs - 60_000, Date.now() - 20 * 60_000);

    const dir = downloadsDir();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return NextResponse.json({ found: false });
    }

    let latest: { name: string; mtimeMs: number; size: number } | null = null;
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!IMAGE_EXTS.has(ext)) continue;
      const fullPath = path.join(dir, entry.name);
      try {
        const stat = await fs.stat(fullPath);
        if (stat.size <= 0 || stat.size > MAX_DOWNLOAD_SCAN_BYTES) continue;
        if (stat.mtimeMs < cutoffMs) continue;
        if (!latest || stat.mtimeMs > latest.mtimeMs) {
          latest = { name: entry.name, mtimeMs: stat.mtimeMs, size: stat.size };
        }
      } catch {
        // 忽略读取失败的临时文件
      }
    }

    if (!latest) {
      return NextResponse.json({ found: false });
    }

    return NextResponse.json({
      found: true,
      fileName: latest.name,
      mtimeMs: latest.mtimeMs,
      size: latest.size,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "检查下载目录失败" },
      { status: 400 },
    );
  }
}

const fetchSchema = z.object({
  fileName: z
    .string()
    .min(1)
    .max(255)
    .refine(
      (name) =>
        !name.includes("/") && !name.includes("\\") && !name.includes(".."),
      "非法文件名",
    ),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const { fileName } = fetchSchema.parse(await request.json());
    const ext = path.extname(fileName).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      return NextResponse.json(
        { error: "仅支持导入 PNG、JPG、WebP 图片" },
        { status: 400 },
      );
    }

    const dir = downloadsDir();
    const fullPath = path.resolve(dir, fileName);
    if (!fullPath.startsWith(dir + path.sep)) {
      return NextResponse.json({ error: "非法文件路径" }, { status: 400 });
    }

    const buffer = await fs.readFile(fullPath);
    if (buffer.length === 0 || buffer.length > MAX_DOWNLOAD_SCAN_BYTES) {
      return NextResponse.json(
        { error: "图片文件大小异常，无法导入" },
        { status: 400 },
      );
    }

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": mimeForExt(ext),
        "Content-Length": String(buffer.byteLength),
        "X-Downloaded-File-Name": encodeURIComponent(fileName),
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取下载图片失败" },
      { status: 400 },
    );
  }
}
