import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import { getProject } from "@/lib/db";
import { outputPath } from "@/lib/ai/storage";
import { STAGED_ERASE_FOLDER, stagedEraseTimestamp } from "@/lib/staged-erase";

export const dynamic = "force-dynamic";

/**
 * 列出本商品“校验没通过、没有被使用”的暂存抹除图（最新的在前，最多 3 张），
 * 换装页据此让用户对照原模特图自己判断，选择“就用这张”。已经通过校验并缓存的抹除图不在这里。
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const project = await getProject((await params).id);
    if (!project) throw new Error("商品项目不存在");
    const directory = path.dirname(outputPath(project.sku, STAGED_ERASE_FOLDER, "list.jpg"));
    let names: string[] = [];
    try {
      names = await fs.readdir(directory);
    } catch {
      return NextResponse.json({ images: [] });
    }
    const staged = names
      .filter((name) => /^model-erased-staging-[0-9a-f]{24}-\d{10,16}\.jpg$/.test(name))
      .sort((a, b) => stagedEraseTimestamp(b) - stagedEraseTimestamp(a))
      .slice(0, 3)
      .map((name) => ({
        url: `/api/files/${encodeURIComponent(project.sku)}/${STAGED_ERASE_FOLDER}/${encodeURIComponent(name)}`,
        createdAt: new Date(stagedEraseTimestamp(name)).toISOString(),
      }));
    return NextResponse.json({ images: staged });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取暂存抹除图失败" },
      { status: 400 },
    );
  }
}
