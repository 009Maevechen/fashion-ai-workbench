import release from "../../release.json";

export const WORKFLOW_RUNTIME_VERSION = release.workflowRuntimeVersion;

export function withCurrentWorkflowRuntime<T extends Record<string, unknown>>(
  payload: T,
) {
  return { ...payload, workflowRuntimeVersion: WORKFLOW_RUNTIME_VERSION };
}

export function usesCurrentWorkflowRuntime(payload: unknown) {
  return Boolean(
    payload &&
      typeof payload === "object" &&
      (payload as Record<string, unknown>).workflowRuntimeVersion ===
        WORKFLOW_RUNTIME_VERSION,
  );
}
