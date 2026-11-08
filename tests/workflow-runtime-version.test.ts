import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKFLOW_RUNTIME_VERSION,
  usesCurrentWorkflowRuntime,
  withCurrentWorkflowRuntime,
} from "../src/lib/workflow-runtime-version";

test("新建和重试任务始终覆盖为当前工作流版本", () => {
  const payload = withCurrentWorkflowRuntime({
    projectId: "project",
    workflowRuntimeVersion: "old-version",
  });
  assert.equal(payload.workflowRuntimeVersion, WORKFLOW_RUNTIME_VERSION);
  assert.equal(usesCurrentWorkflowRuntime(payload), true);
  assert.equal(
    usesCurrentWorkflowRuntime({ workflowRuntimeVersion: "old-version" }),
    false,
  );
});
