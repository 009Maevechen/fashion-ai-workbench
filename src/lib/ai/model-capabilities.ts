import "server-only";
import type {
  ApiProviderType,
  ModelCapability,
  ModelWorkflowType,
} from "./provider-settings-types";

import { genericImageWorkflowRequirement } from "../model-capability-utils";

export {
  CAPABILITY_LABELS,
  capabilitiesMatch,
  genericImageWorkflowRequirement,
  inferCapabilities,
  missingCapabilities,
} from "../model-capability-utils";

/**
 * 每个工作流所需的模型能力。分配模型时据此校验，能力不匹配则拒绝保存。
 */
export const WORKFLOW_REQUIRED_CAPABILITIES: Record<
  ModelWorkflowType,
  ModelCapability[]
> = {
  product: ["vision"],
  // 严格换装不能只依赖通用多图编辑。通用生图模型会把模特原衣与
  // 产品服装进行语义融合；只有明确提供 Virtual Try-On 能力的模型
  // 才能作为正式换装模型。
  tryon: ["image-editing", "multi-image", "virtual-tryon"],
  pose: ["image-editing", "multi-image"],
  recolor: ["image-editing"],
  qc: ["vision"],
  research: ["text", "reasoning"],
  assistant: ["text"],
  correction: ["text"],
  "prompt-optimize": ["prompt-optimization"],
};

/**
 * 各工作流在指定服务商和模型上的能力要求。
 *
 * 通用图片服务商（SYC、OpenAI 兼容、自定义、火山、FLUX）上，换装、三姿势、复色不再按
 * 模型名放行或拦截：名字没见过的图片模型可以直接选用，只有明确是纯文字/识别模型才拦截。
 * FASHN、BFL 这类专用试衣服务仍沿用工作流默认要求（换装必须有 Virtual Try-On 能力）。
 */
export function requiredCapabilitiesForModel(
  workflow: ModelWorkflowType,
  providerType: ApiProviderType,
  model: string,
): ModelCapability[] {
  if (workflow === "tryon" || workflow === "pose" || workflow === "recolor") {
    const generic = genericImageWorkflowRequirement(providerType, model);
    if (generic) return generic;
  }
  return WORKFLOW_REQUIRED_CAPABILITIES[workflow];
}

export const WORKFLOW_LABELS: Record<ModelWorkflowType, string> = {
  product: "商品视觉识别",
  tryon: "服装换装",
  pose: "三种姿势",
  recolor: "服装复色",
  qc: "QC质量检查",
  research: "爆款研究 / 文本分析",
  assistant: "工作台AI助手",
  correction: "咒语矫正",
  "prompt-optimize": "Prompt优化模型",
};

export const WORKFLOW_DESCRIPTIONS: Record<ModelWorkflowType, string> = {
  product: "产品类型识别、商品属性识别、细节提取、自动标签",
  tryon: "产品图 + 模特图换装",
  pose: "商品模特图 + 姿势参考图",
  recolor: "三姿势 + 颜色参考",
  qc: "商品结构比对、模特一致性、面料、手部异常、露脸检测",
  research: "爆款共同点总结、趋势研究、设计Brief、卖点总结",
  assistant: "工作台内的通用文本问答助手",
  correction: "把用户口语化的修改要求改写成精确、严格按方向的修改指令",
  "prompt-optimize": "把简单中文咒语整理成结构化高质量 Prompt，再交给图片模型执行",
};
