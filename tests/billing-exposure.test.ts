import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  buildBillingLedger,
  billingExposureForStage,
  IN_FLIGHT_WARNING_WINDOW_MS,
  inFlightWarningText,
  ledgerToCsv,
  recentInFlightExposure,
  type LedgerSource,
} from "../src/lib/billing-exposure";
import { explainWorkflowFailure } from "../src/lib/generation-retry";

const NOW = new Date("2026-11-05T01:32:00.000Z").getTime();
const base: LedgerSource = {
  id: "r1",
  providerId: "syc",
  providerName: "默认",
  modelId: "gpt-image-2.5-sunburst",
  workflowType: "tryon",
  startedAt: "2026-11-05T01:27:11.000Z",
  completedAt: "2026-11-05T01:28:29.000Z",
  durationMs: 77231,
  success: false,
  billing: "possibly_billed",
  errorMessage: "SYC 图片网关在返回结果前中断了请求（HTTP 499）",
};

test("按失败阶段判断是否可能扣费", () => {
  assert.equal(billingExposureForStage("not_submitted"), "not_billed");
  assert.equal(billingExposureForStage("submitted"), "possibly_billed");
  assert.equal(billingExposureForStage("result_received"), "likely_billed");
});

test("清单只列失败且可能扣费的调用，按时间倒序，成功和未提交的不列", () => {
  const rows = buildBillingLedger([
    base,
    { ...base, id: "r2", startedAt: "2026-11-05T01:28:48.000Z", completedAt: "2026-11-05T01:30:05.000Z" },
    { ...base, id: "ok", success: true, billing: undefined },
    { ...base, id: "early", billing: "not_billed" },
    { ...base, id: "legacy", billing: undefined },
  ]);
  assert.deepEqual(rows.map((row) => row.id), ["r2", "r1"]);
  assert.equal(rows[0].durationSeconds, 77);
  assert.equal(rows[0].workflowLabel, "服装换装");
});

test("抹除调用在清单里带步骤标记，CSV 正确转义并带 BOM", () => {
  const rows = buildBillingLedger([
    { ...base, id: "erase", parameters: { step: "garment-erase" }, errorMessage: '校验失败，含"引号"和,逗号' },
  ]);
  assert.equal(rows[0].step, "garment-erase");
  const csv = ledgerToCsv(rows);
  assert.ok(csv.startsWith("﻿"));
  assert.match(csv, /抹除模特原服装/);
  assert.match(csv, /""引号""/);
  assert.match(csv, /服务商可能已扣费/);
});

test("窗口内同一服务商同一模型有断开的请求才提醒，其他情况不拦", () => {
  const input = { providerId: "syc", modelId: "gpt-image-2.5-sunburst", now: NOW };
  const hit = recentInFlightExposure([base], input);
  assert.equal(hit?.id, "r1");
  // 超过窗口
  assert.equal(recentInFlightExposure([base], { ...input, now: NOW + IN_FLIGHT_WARNING_WINDOW_MS }), undefined);
  // 换了模型或服务商
  assert.equal(recentInFlightExposure([base], { ...input, modelId: "doubao-seedream" }), undefined);
  assert.equal(recentInFlightExposure([base], { ...input, providerId: "volc" }), undefined);
  // 成功的和未提交的不提醒
  assert.equal(recentInFlightExposure([{ ...base, success: true }], input), undefined);
  assert.equal(recentInFlightExposure([{ ...base, billing: "not_billed" }], input), undefined);
  assert.equal(recentInFlightExposure([{ ...base, billing: undefined }], input), undefined);
  const text = inFlightWarningText(base, NOW);
  assert.match(text, /211 秒前断开/);
  assert.match(text, /重复扣费/);
});

test("失败提示不再说“任务中心没有任务就是没调用”，而是指向可能已扣费清单", () => {
  const text = explainWorkflowFailure("SYC 499");
  assert.doesNotMatch(text, /说明尚未调用生图服务/);
  assert.match(text, /不代表没有调用过生图服务/);
  assert.match(text, /可能已扣费的调用/);
});

test("生图失败和抹除失败都写入 billing 字段，只读接口不触发生图", () => {
  const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  assert.match(read("lib/workflow.ts"), /billing: billingExposureForStage\(failureStage\)/);
  const erase = read("lib/ai/garment-erase-run.ts");
  assert.match(erase, /parameters: \{ step: "garment-erase"/);
  assert.match(erase, /tracker\.stage = "submitted";\s*const generated = await generateImage/);
  assert.match(erase, /if \(!result\.cached\) await record\(true\)/);
  assert.match(erase, /if \(tracker\.stage !== "not_submitted"\)/);
  const route = read("app/api/billing-exposure/route.ts");
  assert.doesNotMatch(route, /generateImage|enqueueWorkflow/);
  assert.match(read("components/workbench/ResultCard.tsx"), /\/api\/billing-exposure\?\$\{query\}/);
  assert.match(read("components/TaskCenter.tsx"), /window\.confirm\(`\$\{info\.inFlight\.warning\}/);
});
