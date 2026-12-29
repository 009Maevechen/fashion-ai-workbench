import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const args = new Set(process.argv.slice(2));
const skipChecks = args.has("--skip-checks");
const runMake = args.has("--make");
const installApp = args.has("--install");
const cleanBuild = args.has("--clean");
const syncOut = args.has("--sync-out");

const repoRoot = process.cwd();
const buildRoot = path.join(os.homedir(), "Library", "Caches", "cbvs-desktop-build");
const appName = "跨境视觉服务系统.app";
const builtAppDir = path.join(buildRoot, "out", "跨境视觉服务系统-darwin-arm64", appName);
const installedAppDir = path.join("/Applications", appName);

const SOURCE_EXCLUDES = [
  "/.git",
  "/.backups",
  "/.deps-hash",
  "/.next*",
  "/node_modules",
  "/desktop-runtime",
  "/out",
  "/release",
  "/data",
  "/logs",
  "/temp",
  "/uploads",
  "/outputs",
  "/.venv",
];

function runStep(label, command, commandArgs, options = {}) {
  const start = Date.now();
  const result = spawnSync(command, commandArgs, {
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status ?? "unknown"}`);
  }
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[fast-pack] ${label}: ${seconds}s`);
  return Number(seconds);
}

async function computeDepsHash() {
  const hash = crypto.createHash("sha256");
  for (const file of ["package.json", "pnpm-lock.yaml", ".npmrc"]) {
    try {
      hash.update(await fs.readFile(path.join(repoRoot, file)));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return hash.digest("hex");
}

async function main() {
  const totalStart = Date.now();
  await fs.mkdir(buildRoot, { recursive: true });

  if (cleanBuild) {
    await fs.rm(path.join(buildRoot, ".next"), { recursive: true, force: true });
    await fs.rm(path.join(buildRoot, "desktop-runtime"), { recursive: true, force: true });
    await fs.rm(path.join(buildRoot, "out"), { recursive: true, force: true });
  }

  runStep(
    "sync source",
    "rsync",
    ["-a", "--delete", ...SOURCE_EXCLUDES.map((item) => `--exclude=${item}`), `${repoRoot}/`, `${buildRoot}/`],
  );

  const depsHash = await computeDepsHash();
  const depsHashFile = path.join(buildRoot, ".deps-hash");
  const buildNodeModules = path.join(buildRoot, "node_modules");
  let previousHash = "";
  try {
    previousHash = (await fs.readFile(depsHashFile, "utf8")).trim();
  } catch {
    previousHash = "";
  }
  let hasNodeModules = false;
  try {
    await fs.access(buildNodeModules);
    hasNodeModules = true;
  } catch {
    hasNodeModules = false;
  }

  if (!hasNodeModules || previousHash !== depsHash) {
    runStep(
      "sync node_modules",
      "rsync",
      ["-a", "--delete", `${path.join(repoRoot, "node_modules")}/`, `${buildNodeModules}/`],
    );
    await fs.writeFile(depsHashFile, `${depsHash}\n`, "utf8");
  } else {
    console.log("[fast-pack] sync node_modules: skipped (unchanged)");
  }

  const pathEntries = [
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".hermes", "node", "bin"),
    process.env.PATH || "",
  ].filter(Boolean);

  const buildEnv = {
    ...process.env,
    PATH: pathEntries.join(path.delimiter),
    NEXT_DIST_DIR: ".next",
    NEXT_IGNORE_INCORRECT_LOCKFILE: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_SKIP_BUILD_CHECKS: skipChecks ? "1" : "0",
    TARGET_PLATFORM: "darwin",
    TARGET_ARCH: "arm64",
  };

  runStep(
    "next build",
    path.join(buildRoot, "node_modules", ".bin", "next"),
    ["build"],
    { cwd: buildRoot, env: buildEnv },
  );

  runStep(
    "prepare-desktop",
    process.execPath,
    [path.join(buildRoot, "scripts", "prepare-desktop.mjs")],
    { cwd: buildRoot, env: buildEnv },
  );

  runStep(
    runMake ? "electron-forge make" : "electron-forge package",
    path.join(buildRoot, "node_modules", ".bin", "electron-forge"),
    [runMake ? "make" : "package", "--platform=darwin", "--arch=arm64"],
    { cwd: buildRoot, env: buildEnv },
  );

  if (syncOut) {
    const repoOutTarget = path.join(repoRoot, "out", "跨境视觉服务系统-darwin-arm64");
    await fs.mkdir(repoOutTarget, { recursive: true });
    runStep(
      "sync out/.app",
      "ditto",
      [builtAppDir, path.join(repoOutTarget, appName)],
    );
  }

  if (installApp) {
    spawnSync("pkill", ["-f", installedAppDir], { stdio: "ignore" });
    await fs.rm(installedAppDir, { recursive: true, force: true });
    runStep("install /Applications", "ditto", [builtAppDir, installedAppDir]);
  }

  const totalSeconds = ((Date.now() - totalStart) / 1000).toFixed(1);
  console.log(`[fast-pack] done in ${totalSeconds}s -> ${installApp ? installedAppDir : builtAppDir}`);
}

main().catch((error) => {
  console.error("[fast-pack] failed:", error);
  process.exit(1);
});
