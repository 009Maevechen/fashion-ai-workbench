import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { getExternalRepairTask } from "@/lib/db";
import { MAX_INPUT_PIXELS } from "@/lib/image-limits";

const execFileAsync = promisify(execFile);

async function readClipboardImageBuffer(): Promise<Buffer | null> {
  if (process.platform !== "darwin") return null;
  const tmpFile = path.join(
    os.tmpdir(),
    `ext-repair-clip-${crypto.randomUUID()}.bin`,
  );
  try {
    const script = [
      'ObjC.import("AppKit");',
      'ObjC.import("Foundation");',
      "function run(argv) {",
      "  const outPath = argv[0];",
      "  const pb = $.NSPasteboard.generalPasteboard;",
      "  const types = ['public.png', 'public.jpeg', 'public.tiff', 'public.webp'];",
      "  for (const t of types) {",
      "    const data = pb.dataForType($(t));",
      "    if (data && data.length > 0) {",
      "      data.writeToFileAtomically($(outPath), true);",
      "      return 'raw:' + t;",
      "    }",
      "  }",
      "  const fileUrlStr = pb.stringForType($('public.file-url'));",
      "  if (fileUrlStr) {",
      "    const url = $.NSURL.URLWithString(fileUrlStr);",
      "    if (url && url.path) return 'file:' + ObjC.unwrap(url.path);",
      "  }",
      "  return 'empty';",
      "}",
    ].join("\n");

    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", script, tmpFile],
      { timeout: 8000 },
    );
    const result = stdout.trim();
    if (result.startsWith("raw:")) {
      const raw = await fs.readFile(tmpFile);
      if (result === "raw:public.tiff") {
        return sharp(raw, {
          failOn: "error",
          limitInputPixels: MAX_INPUT_PIXELS,
        })
          .png({ compressionLevel: 6 })
          .toBuffer();
      }
      return raw;
    }
    if (result.startsWith("file:")) {
      const filePath = result.slice("file:".length);
      return fs.readFile(filePath);
    }
    return null;
  } catch {
    return null;
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

export async function POST(
  _: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const buffer = await readClipboardImageBuffer();
    if (!buffer || buffer.length < 32) {
      return NextResponse.json(
        {
          error:
            "系统剪贴板中目前没有图片。请先在 Gemini / ChatGPT 点击图片右上角的「复制」图标，再点此导入。",
        },
        { status: 400 },
      );
    }
    const png = await sharp(buffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .png({ compressionLevel: 6 })
      .toBuffer();

    return new NextResponse(new Uint8Array(png), {
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(png.byteLength),
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "读取系统剪贴板图片失败",
      },
      { status: 400 },
    );
  }
}
