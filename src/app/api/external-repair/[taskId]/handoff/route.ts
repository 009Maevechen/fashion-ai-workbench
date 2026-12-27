import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getExternalRepairTask,
  getProject,
  patchExternalRepairTask,
} from "@/lib/db";
import { localImage } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { runtimeOutputsDir } from "@/lib/runtime-paths";
import { buildTaskMaterials } from "@/lib/external-repair-server";

const execFileAsync = promisify(execFile);

const requestSchema = z.object({
  tool: z.enum(["chatgpt", "gemini", "other"]).default("chatgpt"),
  instruction: z.string().max(4000).optional(),
  copyImages: z.boolean().default(true),
  copyInstruction: z.boolean().default(false),
  openFolder: z.boolean().default(true),
  openUrl: z.string().url().optional(),
  chromeProfileName: z.string().max(80).optional(),
});

const ALLOWED_EXTERNAL_ORIGINS = new Set([
  "https://chatgpt.com",
  "https://gemini.google.com",
]);

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (process.platform === "darwin") {
      const script = [
        'ObjC.import("AppKit");',
        "function run(argv) {",
        "  const pb = $.NSPasteboard.generalPasteboard;",
        "  pb.clearContents;",
        "  return pb.setStringForType($(argv[0]), $.NSPasteboardTypeString) ? 'ok' : 'fail';",
        "}",
      ].join("\n");
      const { stdout } = await execFileAsync(
        "osascript",
        ["-l", "JavaScript", "-e", script, text],
        { timeout: 5000 },
      );
      return stdout.trim() === "ok";
    }
    if (process.platform === "win32") {
      await execFileAsync(
        "powershell",
        ["-NoProfile", "-Command", "Set-Clipboard -Value $args[0]", text],
        { timeout: 5000 },
      );
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function findChromeProfileDirectory(
  preferredName: string,
): Promise<string | null> {
  const target = preferredName.trim();
  if (!target) return null;
  const localStatePath =
    process.platform === "darwin"
      ? path.join(
          os.homedir(),
          "Library",
          "Application Support",
          "Google",
          "Chrome",
          "Local State",
        )
      : process.platform === "win32" && process.env.LOCALAPPDATA
        ? path.join(
            process.env.LOCALAPPDATA,
            "Google",
            "Chrome",
            "User Data",
            "Local State",
          )
        : "";
  if (!localStatePath) return null;
  try {
    const raw = await fs.readFile(localStatePath, "utf8");
    const parsed = JSON.parse(raw) as {
      profile?: {
        info_cache?: Record<
          string,
          { name?: string; gaia_name?: string; user_name?: string }
        >;
      };
    };
    const cache = parsed.profile?.info_cache || {};
    for (const [dir, meta] of Object.entries(cache)) {
      const fields = [meta?.name, meta?.gaia_name, meta?.user_name].filter(
        (item): item is string => typeof item === "string",
      );
      if (fields.some((field) => field.includes(target))) {
        return dir;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function reuseExistingBrowserTab(rawUrl: string): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  try {
    const origin = new URL(rawUrl).origin.toLowerCase();
    const script = [
      "function run(argv) {",
      "  const origin = String(argv[0] || '').toLowerCase();",
      "  if (!origin) return 'none';",
      "  const se = Application('System Events');",
      "  if (se.processes.whose({ name: 'Google Chrome' }).length > 0) {",
      "    const chrome = Application('Google Chrome');",
      "    const wins = chrome.windows();",
      "    for (let w = 0; w < wins.length; w++) {",
      "      const win = wins[w];",
      "      try {",
      "        const tabs = win.tabs();",
      "        const activeIdx = Number(win.activeTabIndex()) - 1;",
      "        const activeTab = activeIdx >= 0 && activeIdx < tabs.length ? tabs[activeIdx] : null;",
      "        if (activeTab && String(activeTab.url() || '').toLowerCase().startsWith(origin)) {",
      "          try { if (win.minimized()) win.minimized = false; } catch {}",
      "          win.index = 1;",
      "          chrome.activate();",
      "          return 'reused';",
      "        }",
      "      } catch {}",
      "    }",
      "    for (let w = 0; w < wins.length; w++) {",
      "      const win = wins[w];",
      "      try {",
      "        const tabs = win.tabs();",
      "        for (let t = 0; t < tabs.length; t++) {",
      "          const url = String(tabs[t].url() || '').toLowerCase();",
      "          if (url.startsWith(origin)) {",
      "            try { if (win.minimized()) win.minimized = false; } catch {}",
      "            win.activeTabIndex = t + 1;",
      "            win.index = 1;",
      "            chrome.activate();",
      "            return 'reused';",
      "          }",
      "        }",
      "      } catch {}",
      "    }",
      "  }",
      "  if (se.processes.whose({ name: 'Safari' }).length > 0) {",
      "    const safari = Application('Safari');",
      "    const wins = safari.windows();",
      "    for (let w = 0; w < wins.length; w++) {",
      "      const win = wins[w];",
      "      try {",
      "        const tabs = win.tabs();",
      "        for (let t = 0; t < tabs.length; t++) {",
      "          const url = String(tabs[t].url() || '').toLowerCase();",
      "          if (url.startsWith(origin)) {",
      "            win.currentTab = tabs[t];",
      "            win.index = 1;",
      "            safari.activate();",
      "            return 'reused';",
      "          }",
      "        }",
      "      } catch {}",
      "    }",
      "  }",
      "  return 'none';",
      "}",
    ].join("\n");
    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", script, origin],
      { timeout: 5000 },
    );
    return stdout.trim() === "reused";
  } catch {
    return false;
  }
}

async function openExternalUrlInBrowser(
  rawUrl: string,
  preferredChromeProfile?: string,
): Promise<{ opened: boolean; reusedTab?: boolean; chromeProfileDir?: string }> {
  try {
    const parsed = new URL(rawUrl);
    if (!ALLOWED_EXTERNAL_ORIGINS.has(parsed.origin)) return { opened: false };

    // 若浏览器里已经打开着 Gemini / ChatGPT 页面，直接切回并复用同一个页面继续修图，不重复新开网页。
    if (await reuseExistingBrowserTab(rawUrl)) {
      return { opened: true, reusedTab: true };
    }

    if (preferredChromeProfile) {
      const profileDir = await findChromeProfileDirectory(
        preferredChromeProfile,
      );
      if (profileDir && process.platform === "darwin") {
        const chromeBin =
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
        try {
          await fs.access(chromeBin);
          const child = spawn(
            chromeBin,
            [`--profile-directory=${profileDir}`, rawUrl],
            { detached: true, stdio: "ignore" },
          );
          child.unref();
          return { opened: true, reusedTab: false, chromeProfileDir: profileDir };
        } catch {
          // 回退到默认浏览器打开
        }
      }
    }

    if (process.platform === "darwin") {
      await execFileAsync("open", [rawUrl], { timeout: 5000 });
      return { opened: true, reusedTab: false };
    }
    if (process.platform === "win32") {
      await execFileAsync("cmd", ["/c", "start", "", rawUrl], { timeout: 5000 });
      return { opened: true, reusedTab: false };
    }
  } catch {
    return { opened: false };
  }
  return { opened: false };
}

async function copyImageFilesToClipboard(
  filePaths: string[],
  instructionText?: string,
): Promise<{ copiedImages: boolean; copiedInstruction: boolean }> {
  if (!filePaths.length) {
    return { copiedImages: false, copiedInstruction: false };
  }
  try {
    if (process.platform === "darwin") {
      const script = [
        'ObjC.import("AppKit");',
        "function run(argv) {",
        "  const paths = JSON.parse(argv[0]);",
        "  const text = argv[1] || '';",
        "  const pb = $.NSPasteboard.generalPasteboard;",
        "  pb.clearContents;",
        "  const items = $.NSMutableArray.alloc.init;",
        "  for (let i = 0; i < paths.length; i++) {",
        "    const item = $.NSPasteboardItem.alloc.init;",
        "    const fileUrl = $.NSURL.fileURLWithPath(paths[i]).absoluteString;",
        "    item.setStringForType(fileUrl, $.NSPasteboardTypeFileURL);",
        "    if (i === 0 && text) {",
        "      item.setStringForType($(text), $.NSPasteboardTypeString);",
        "    }",
        "    items.addObject(item);",
        "  }",
        "  const okFiles = Boolean(pb.writeObjects(items));",
        "  const okText = Boolean(okFiles && text);",
        "  return JSON.stringify({ okFiles, okText });",
        "}",
      ].join("\n");
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-l",
          "JavaScript",
          "-e",
          script,
          JSON.stringify(filePaths),
          instructionText || "",
        ],
        { timeout: 8000 },
      );
      const parsed = JSON.parse(stdout.trim() || "{}") as {
        okFiles?: boolean;
        okText?: boolean;
      };
      return {
        copiedImages: Boolean(parsed.okFiles),
        copiedInstruction: Boolean(parsed.okText),
      };
    }
    if (process.platform === "win32") {
      const quoted = filePaths
        .map((p) => `'${p.replace(/'/g, "''")}'`)
        .join(",");
      await execFileAsync(
        "powershell",
        ["-NoProfile", "-Command", `Set-Clipboard -Path @(${quoted})`],
        { timeout: 8000 },
      );
      return { copiedImages: true, copiedInstruction: false };
    }
  } catch {
    return { copiedImages: false, copiedInstruction: false };
  }
  return { copiedImages: false, copiedInstruction: false };
}

async function openDirectoryInSystemFileManager(
  dirPath: string,
): Promise<boolean> {
  try {
    if (process.platform === "darwin") {
      await execFileAsync("open", [dirPath], { timeout: 5000 });
      return true;
    }
    if (process.platform === "win32") {
      await execFileAsync("explorer.exe", [dirPath], { timeout: 5000 });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  try {
    const { taskId } = await params;
    const input = requestSchema.parse(await request.json().catch(() => ({})));
    const task = await getExternalRepairTask(taskId);
    if (!task) {
      return NextResponse.json({ error: "外部返修任务不存在" }, { status: 404 });
    }
    const project = await getProject(task.projectId);
    const materials = await buildTaskMaterials(task, project);

    const instruction = (input.instruction || task.instruction || "").trim();
    if (input.tool !== task.externalSource || instruction !== task.instruction) {
      await patchExternalRepairTask(task.id, {
        externalSource: input.tool,
        ...(instruction ? { instruction } : {}),
      });
    }

    const root = runtimeOutputsDir();
    const handoffDir = path.resolve(
      root,
      safeSegment(task.sku),
      "external-repair",
      "handoff",
      safeSegment(task.id),
    );
    if (!handoffDir.startsWith(root + path.sep)) {
      throw new Error("非法素材整理目录");
    }

    await fs.rm(handoffDir, { recursive: true, force: true });
    await fs.mkdir(handoffDir, { recursive: true });

    const imageFiles: Array<{ name: string; label: string; fullPath: string }> =
      [];
    let index = 1;

    for (const item of materials) {
      if (item.kind === "mask") continue;
      try {
        const buffer = await localImage(item.url);
        const ext = path.extname(item.url.split("?")[0]) || ".png";
        const prefix = String(index).padStart(2, "0");
        const cleanLabel = item.label.replace(/[\\/:*?"<>|（）()]/g, "").slice(0, 24);
        const filename =
          item.kind === "clean_base"
            ? `${prefix}_干净原图${ext}`
            : item.kind === "annotated_preview"
              ? `${prefix}_标注预览图_红色修改区${ext}`
              : `${prefix}_${cleanLabel || safeSegment(item.key)}${ext}`;
        const fullPath = path.join(handoffDir, filename);
        await fs.writeFile(fullPath, buffer);
        imageFiles.push({ name: filename, label: item.label, fullPath });
        index++;
      } catch {
        // 单个可选特写缺失不阻断主素材整理
      }
    }

    await fs.writeFile(
      path.join(handoffDir, "00_返修咒语.txt"),
      `${instruction}\n`,
      "utf8",
    );

    const preferredProfile =
      input.chromeProfileName || (input.tool === "gemini" ? "靖俞" : undefined);
    const browserResult = input.openUrl
      ? await openExternalUrlInBrowser(input.openUrl, preferredProfile)
      : { opened: false, reusedTab: false };
    const shouldCopyInstruction =
      Boolean(input.copyInstruction) || Boolean(browserResult.reusedTab);

    let copiedImages = false;
    let copiedInstruction = false;
    if (input.copyImages) {
      const res = await copyImageFilesToClipboard(
        imageFiles.map((f) => f.fullPath),
        shouldCopyInstruction ? instruction : undefined,
      );
      copiedImages = res.copiedImages;
      copiedInstruction = res.copiedInstruction;
    } else if (shouldCopyInstruction) {
      copiedInstruction = await copyTextToClipboard(instruction);
    }
    const openedFolder = input.openFolder
      ? await openDirectoryInSystemFileManager(handoffDir)
      : false;

    return NextResponse.json({
      ok: true,
      handoffDir,
      imageCount: imageFiles.length,
      files: imageFiles.map((f) => ({ name: f.name, label: f.label })),
      copiedImages,
      copiedInstruction,
      openedFolder,
      openedBrowser: browserResult.opened,
      reusedBrowserTab: Boolean(browserResult.reusedTab),
      chromeProfileDir: browserResult.chromeProfileDir,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "准备外部修图待发素材失败",
      },
      { status: 400 },
    );
  }
}
