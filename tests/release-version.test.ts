import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import release from "../release.json";
import packageInfo from "../package.json";
import { WORKFLOW_RUNTIME_VERSION } from "../src/lib/workflow-runtime-version";

test("程序、发行版和工作流版本保持一致", () => {
  assert.equal(packageInfo.version, release.appVersion);
  assert.equal(release.releaseLabel, `V${String(release.releaseNumber).padStart(3,"0")}`);
  assert.equal(WORKFLOW_RUNTIME_VERSION, release.workflowRuntimeVersion);
  assert.match(release.workflowRuntimeVersion, new RegExp(release.releaseLabel.toLowerCase()));
});

test("桌面启动前强制校验内置运行文件版本", () => {
  const main=fs.readFileSync(path.join(process.cwd(),"electron","main.cjs"),"utf8");
  assert.match(main,/verifyBundledRelease\(root\)/);
  assert.match(main,/工作台版本混用/);
});
