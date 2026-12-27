import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { saveUploadedTableSession } from "@/lib/table-sku-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

const ALLOWED_EXTS = new Set([".xlsx", ".xlsm", ".xls", ".csv"]);

function getAllowedScanDirs(): Array<{ label: string; dir: string }> {
  const home = os.homedir();
  return [
    { label: "下载", dir: path.join(home, "Downloads") },
    { label: "桌面", dir: path.join(home, "Desktop") },
  ];
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function scanRecentSpreadsheets() {
  const dirs = getAllowedScanDirs();
  const readyFiles: Array<{
    fileName: string;
    filePath: string;
    folderLabel: string;
    size: number;
    mtimeMs: number;
    updatedAt: string;
  }> = [];
  const downloadingFiles: Array<{
    fileName: string;
    folderLabel: string;
    mtimeMs: number;
  }> = [];

  for (const { label, dir } of dirs) {
    let entries: string[] = [];
    try {
      entries = await fs.readdir(dir);
    } catch {
      continue;
    }

    for (const name of entries) {
      if (name.startsWith(".") || name.startsWith("~$")) continue;
      const lower = name.toLowerCase();
      const fullPath = path.join(dir, name);
      try {
        const stat = await fs.stat(fullPath);
        if (!stat.isFile()) continue;

        if (lower.endsWith(".kdtmp") || lower.endsWith(".crdownload") || lower.endsWith(".download")) {
          if (/\.(xlsx|xlsm|xls|csv)\.(kdtmp|crdownload|download)$/i.test(name)) {
            downloadingFiles.push({
              fileName: name,
              folderLabel: label,
              mtimeMs: stat.mtimeMs,
            });
          }
          continue;
        }

        const ext = path.extname(lower);
        if (!ALLOWED_EXTS.has(ext)) continue;

        readyFiles.push({
          fileName: name,
          filePath: fullPath,
          folderLabel: label,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          updatedAt: stat.mtime.toISOString(),
        });
      } catch {
        // 忽略无权限或已消失的文件
      }
    }
  }

  readyFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  downloadingFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const [hasWpsApp, hasKdocsApp] = await Promise.all([
    pathExists("/Applications/wpsoffice.app"),
    pathExists("/Applications/金山文档.app"),
  ]);

  return {
    readyFiles: readyFiles.slice(0, 10),
    downloadingFiles: downloadingFiles.slice(0, 5),
    hasWpsApp,
    hasKdocsApp,
  };
}

export async function GET() {
  try {
    const data = await scanRecentSpreadsheets();
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "扫描本地下载目录失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      action?: "open_wps" | "open_kdocs" | "open_wps_web" | "import_local_file";
      filePath?: string;
    };

    if (body.action === "open_wps" || body.action === "open_kdocs" || body.action === "open_wps_web") {
      if (process.platform === "darwin") {
        if (body.action === "open_wps" && (await pathExists("/Applications/wpsoffice.app"))) {
          await execFileAsync("open", ["-a", "/Applications/wpsoffice.app"]);
          return NextResponse.json({
            ok: true,
            launched: "WPS Office",
            message: "已跳转到 WPS Office。请在 WPS 中将表格「另存为 / 导出为 .xlsx」到「下载」或「桌面」，返回工作台即可一键导入。",
          });
        }
        if (body.action === "open_kdocs" && (await pathExists("/Applications/金山文档.app"))) {
          await execFileAsync("open", ["-a", "/Applications/金山文档.app"]);
          return NextResponse.json({
            ok: true,
            launched: "金山文档",
            message: "已跳转到金山文档客户端。请在金山文档中下载/导出表格（等待 .kdtmp 变成 .xlsx），返回工作台即可一键导入。",
          });
        }
        // 兜底打开 WPS / 金山文档网页版
        await execFileAsync("open", ["https://www.kdocs.cn/latest"]);
        return NextResponse.json({
          ok: true,
          launched: "WPS 云文档网页版",
          message: "已在浏览器打开 WPS / 金山文档，下载 .xlsx 表格后回到这里即可一键导入。",
        });
      }

      return NextResponse.json({
        ok: true,
        launched: "web",
        openUrl: "https://www.kdocs.cn/latest",
        message: "请在 WPS / 金山文档中导出 .xlsx 后上传。",
      });
    }

    if (body.action === "import_local_file") {
      const rawPath = (body.filePath || "").trim();
      if (!rawPath) {
        return NextResponse.json({ error: "缺少要导入的表格文件路径" }, { status: 400 });
      }
      const resolved = path.resolve(rawPath);
      const allowedDirs = getAllowedScanDirs().map((d) => path.resolve(d.dir));
      const inAllowedDir = allowedDirs.some(
        (dir) => resolved.startsWith(dir + path.sep),
      );
      if (!inAllowedDir) {
        return NextResponse.json(
          { error: "仅允许一键导入「下载」或「桌面」目录中的表格文件" },
          { status: 403 },
        );
      }
      const ext = path.extname(resolved).toLowerCase();
      if (!ALLOWED_EXTS.has(ext)) {
        return NextResponse.json(
          { error: "该文件尚未完成下载或不是受支持的 .xlsx / .xlsm / .xls / .csv 格式" },
          { status: 400 },
        );
      }
      const buffer = await fs.readFile(resolved);
      const result = await saveUploadedTableSession(buffer, path.basename(resolved), {
        sourceFilePath: resolved,
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "不支持的操作类型" }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "WPS 联动操作失败" },
      { status: 400 },
    );
  }
}
