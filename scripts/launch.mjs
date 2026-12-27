import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baseUrl = "http://127.0.0.1:3100";
const workbenchUrl = `${baseUrl}/workbench`;
process.chdir(root);

async function isWorkbenchReady() {
  try {
    const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok || !(await response.json()).ok) return false;
    const page = await fetch(workbenchUrl, { signal: AbortSignal.timeout(15000) });
    return page.ok && (await page.text()).includes("跨境视觉服务系统");
  } catch {
    return false;
  }
}

async function openWorkbench() {
  console.log(`跨境视觉服务系统已就绪：${workbenchUrl}`);
  if (process.platform !== "darwin") return;
  await new Promise((resolve) => {
    const browser = spawn("/usr/bin/open", [workbenchUrl], { stdio: "ignore" });
    browser.once("error", (error) => {
      console.error(`自动打开浏览器失败：${error.message}。请手动访问上方地址。`);
      resolve();
    });
    browser.once("exit", (code) => {
      if (code !== 0) console.error("自动打开浏览器失败，请手动访问上方地址。");
      resolve();
    });
  });
}

if (await isWorkbenchReady()) {
  await openWorkbench();
} else {
  const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
  if (!fs.existsSync(next)) throw new Error("运行依赖缺失，请在系统目录执行 pnpm install 后重试。");
  const built = fs.existsSync(path.join(root, ".next-build", "BUILD_ID"));
  const child = spawn(process.execPath, [next, built ? "start" : "dev", "-H", "127.0.0.1", "-p", "3100"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, NEXT_DIST_DIR: built ? ".next-build" : ".next-dev" },
  });
  let exited = false;
  child.once("error", (error) => {
    exited = true;
    console.error(`启动失败：${error.message}`);
    process.exitCode = 1;
  });
  child.once("exit", (code, signal) => {
    exited = true;
    if (process.exitCode !== 1) process.exitCode = code ?? (signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      exited = true;
      child.kill(signal);
    });
  }
  const deadline = Date.now() + 90000;
  let ready = false;
  while (!exited && Date.now() < deadline) {
    if (await isWorkbenchReady()) {
      ready = true;
      await openWorkbench();
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!ready && !exited) {
    console.error("启动超时，请查看上方服务日志中的具体错误。");
    process.exitCode = 1;
    child.kill("SIGTERM");
  }
}
