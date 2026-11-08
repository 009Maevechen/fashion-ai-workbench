import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  query: z.string().trim().min(3).max(160),
  category: z.enum(["上衣", "裤子", "裤装", "裙子", "半身裙", "连衣裙", "外套", "套装", "运动服", "内搭", "泳装", "礼服"]),
  subcategory: z.string().trim().max(120).optional().default(""),
  garmentType: z.string().trim().max(120).optional().default(""),
  length: z.string().trim().max(80).optional().default(""),
  silhouette: z.string().trim().max(80).optional().default(""),
  material: z.string().trim().max(80).optional().default(""),
  fit: z.string().trim().max(80).optional().default(""),
  minimumReferenceImages: z.union([z.literal(3), z.literal(4)]).optional().default(3),
});

type WorkerMessage = { ok: true; result: unknown } | { ok: false; error: string };

function runFinder(input: z.infer<typeof schema>) {
  return new Promise<unknown>((resolve, reject) => {
    const root = process.cwd();
    const electron = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
    const worker = path.join(root, "electron", "shein-reference-worker.cjs");
    const encoded = Buffer.from(JSON.stringify(input), "utf8").toString("base64url");
    const child = spawn(electron, [worker, encoded], {
      cwd: root,
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
      windowsHide: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("SHEIN 查找等待超时，请重新运行 Skill"));
    }, 7 * 60 * 1000);
    child.stdout.on("data", chunk => {
      stdout += String(chunk);
      if (stdout.length > 2_000_000) stdout = stdout.slice(-2_000_000);
    });
    child.stderr.on("data", chunk => {
      stderr += String(chunk);
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
    });
    child.once("error", error => {
      clearTimeout(timer);
      reject(new Error(`无法启动本机 SHEIN 查找窗口：${error.message}`));
    });
    child.once("exit", () => {
      clearTimeout(timer);
      const line = stdout.split("\n").reverse().find(value => value.startsWith("SHEIN_RESULT:"));
      if (!line) return reject(new Error(stderr.trim() || "SHEIN 查找窗口未返回结果"));
      try {
        const message = JSON.parse(line.slice("SHEIN_RESULT:".length)) as WorkerMessage;
        if (!message.ok) return reject(new Error(message.error));
        resolve(message.result);
      } catch (error) {
        reject(error instanceof Error ? error : new Error("SHEIN 查找结果无法解析"));
      }
    });
  });
}

export async function POST(request: Request) {
  try {
    const input = schema.parse(await request.json());
    return NextResponse.json(await runFinder(input));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "SHEIN 找图失败" }, { status: 400 });
  }
}
