import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_WORKFLOW_BINDINGS } from "../src/lib/ai/provider-settings-types";
import { patchWorkflowBinding } from "../src/lib/ai/workflow-binding-patch";

test("单页切换换装模型不会把姿势和复色的较新绑定覆盖回旧值", () => {
  const bindings = structuredClone(EMPTY_WORKFLOW_BINDINGS);
  bindings.tryon.primary = { providerId: "syc", model: "gpt-image-2" };
  bindings.pose.primary = { providerId: "volc", model: "seedream-flash" };
  bindings.recolor.primary = { providerId: "volc", model: "seedream-flash" };

  const next = patchWorkflowBinding(bindings, "tryon", "primary", {
    providerId: "volc",
    model: "seedream-flash",
  });

  assert.deepEqual(next.tryon.primary, {
    providerId: "volc",
    model: "seedream-flash",
  });
  assert.deepEqual(next.pose, bindings.pose);
  assert.deepEqual(next.recolor, bindings.recolor);
});

test("清空单个备用模型不会改动其他工作流", () => {
  const bindings = structuredClone(EMPTY_WORKFLOW_BINDINGS);
  bindings.tryon.fallback = { providerId: "syc", model: "gpt-image-2" };
  bindings.pose.primary = { providerId: "volc", model: "seedream-flash" };
  const next = patchWorkflowBinding(bindings, "tryon", "fallback");
  assert.equal(next.tryon.fallback, undefined);
  assert.deepEqual(next.pose, bindings.pose);
});
