import type { WorkflowModelBindings } from "./provider-settings-types";

/** 保存 SYC 图片模型时，仅更新已经绑定到同一 SYC 配置的图片工作流。 */
export function syncSycImageWorkflowBindings(
  bindings: WorkflowModelBindings,
  providerId: string,
  imageModel: string,
) {
  let updated = 0;
  for (const workflow of ["tryon", "pose", "recolor"] as const) {
    for (const slot of ["primary", "fallback"] as const) {
      const binding = bindings[workflow][slot];
      if (binding?.providerId !== providerId) continue;
      bindings[workflow][slot] = { providerId, model: imageModel };
      updated += 1;
    }
  }
  return updated;
}
