import type {ApiProviderPublic,ModelWorkflowType} from "./ai/provider-settings-types";
import {isMimo26Model} from "./model-capability-utils";

/** 为每种工作流选择真正对应的模型字段，避免把图片模型分给文本矫正。 */
export function modelForWorkflow(provider:ApiProviderPublic,workflow:ModelWorkflowType){
  const mimo = isMimo26Model(provider.defaultModel) ? provider.defaultModel : undefined;
  if(workflow==="product"||workflow==="qc")return provider.visionModel||provider.chatModel||mimo;
  if(["research","assistant","correction","prompt-optimize"].includes(workflow))return provider.chatModel||mimo;
  if (mimo) return undefined;
  return provider.defaultModel;
}
