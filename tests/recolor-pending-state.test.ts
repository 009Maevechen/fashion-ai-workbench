import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Operation, Project } from "../src/lib/db";
import { reconcileProjects } from "../src/lib/recovery";
import ResultCard from "../src/components/workbench/ResultCard";

const start = "2026-11-27T07:49:16.000Z";
function project() {
  return { id: "p", status: "等待最终确认", stepStatuses: { "4": "completed" }, targetColors: [
    { id: "olive", name: "橄榄绿", status: "success", poseResults: ["/real/olive.jpg"] },
    { id: "wine", name: "酒红色", status: "generating", generationStartedAt: start },
  ] } as unknown as Project;
}
function operation(id: string, color: string, status: Operation["status"], createdAt = "2026-11-27T07:49:17.000Z") {
  return { id, projectId: "p", workflow: "recolor", status, payload: { targetColorId: color }, createdAt,
    updatedAt: createdAt, jobIds: [], error: status === "failed" ? "配色识别失败：参考图框到了绿色邻款，图片生成尚未提交" : undefined } as Operation;
}

test("其他色款已有结果时，识别前失败仍结束当前色款的等待并保留原因", () => {
  const p = project(), ops = [operation("one", "wine", "failed"), operation("two", "wine", "failed")];
  assert.equal(reconcileProjects([p], ops), 1);
  assert.equal(p.targetColors![1].status, "failed");
  assert.match(p.targetColors![1].generationError!, /绿色邻款/);
  assert.deepEqual(p.targetColors![0].poseResults, ["/real/olive.jpg"]);
  assert.equal(p.stepStatuses!["4"], "partial_success");
  assert.equal(reconcileProjects([p], ops), 0, "重复读取不重复修改失败状态");
});

test("其他色款仍在生成不能让已经失败的色款一直显示等待", () => {
  const p = project(); p.status = "生成中";
  const ops = [operation("failed", "wine", "failed"), operation("active", "olive", "running")];
  reconcileProjects([p], ops);
  assert.equal(p.targetColors![1].status, "failed");
  assert.equal(p.status, "生成中");
  assert.equal(ops[1].status, "running");
});

test("本轮仍有排队或运行任务时保留等待，旧失败不污染新一轮", () => {
  const p = project();
  reconcileProjects([p], [operation("old", "wine", "failed", "2026-11-26T07:49:17.000Z"), operation("new", "wine", "queued")]);
  assert.equal(p.targetColors![1].status, "generating");
  assert.equal(p.targetColors![1].generationError, undefined);
});

test("没有单张任务的生成前失败卡片显示真实错误，实际排队继续显示等待", t => {
  // tsx 的独立测试编译使用经典 JSX；Next 正式构建使用自动 JSX runtime。
  const globals = globalThis as unknown as { React?: typeof React };
  const previous = globals.React; globals.React = React;
  t.after(() => { if (previous === undefined) delete globals.React; else globals.React = previous; });
  const html = renderToStaticMarkup(createElement(ResultCard, { label: "酒红色姿势1", failure: "参考图框到了绿色邻款", pending: false }));
  assert.match(html, /生成失败/);
  assert.match(html, /参考图框到了绿色邻款/);
  assert.doesNotMatch(html, /等待模型|任务仍在后台/);
  const queued = renderToStaticMarkup(createElement(ResultCard, { label: "排队姿势1", pending: true }));
  assert.match(queued, /等待模型/);
});
