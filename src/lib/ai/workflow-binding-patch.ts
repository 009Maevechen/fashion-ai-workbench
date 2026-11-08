import type {
  ModelSlot,
  ModelWorkflowType,
  WorkflowModelBindings,
  WorkflowModelSelection,
} from "./provider-settings-types";

/** 只修改一个工作流槽位，避免旧页面把其他工作流的较新配置一起覆盖。 */
export function patchWorkflowBinding(
  bindings: WorkflowModelBindings,
  workflow: ModelWorkflowType,
  slot: ModelSlot,
  selection?: WorkflowModelSelection,
) {
  const next: WorkflowModelBindings = {
    ...bindings,
    [workflow]: { ...bindings[workflow] },
  };
  if (selection) next[workflow][slot] = { ...selection };
  else delete next[workflow][slot];
  return next;
}
