import type {
  ApiProviderType,
  ModelCapability,
} from "./ai/provider-settings-types";

export const CAPABILITY_LABELS: Record<ModelCapability, string> = {
  text: "文本理解",
  reasoning: "推理",
  vision: "视觉理解",
  "image-generation": "图片生成",
  "image-editing": "图片编辑",
  "multi-image": "多图输入",
  "virtual-tryon": "Virtual Try-On",
  qc: "QC质量检查",
  embedding: "Embedding",
  ocr: "OCR",
  upscale: "Upscale",
  "prompt-optimization": "Prompt优化",
  "prompt-rewrite": "咒语改写",
  "product-rule": "商品规则整理",
  "negative-constraint": "负面约束生成",
  "qc-report": "QC报告总结",
  research: "爆款研究",
};

const IMAGE_GEN_PATTERN = /(?:gpt[-_.]?image|seedream|flux|dall[-_.]?e|imagen|nano[-_.]?banana|qwen[-_.]?image|gemini[-_.]?[\d.]+[-_.]?(?:pro|flash)(?:[-_.]?lite)?[-_.]?image|midjourney|stable[-_.]?diffusion|sdxl|doubao[-_.]?image)/i;
// 已知支持多张参考图的图片编辑模型。DALL·E、Midjourney 等只生图模型不应被误标为多图编辑。
const MULTI_IMAGE_EDIT_PATTERN=/(?:gpt[-_.]?image|seedream|flux|nano[-_.]?banana|qwen[-_.]?image|gemini[-_.]?[\d.]+[-_.]?(?:pro|flash)[-_.]?image|doubao[-_.]?image)/i;
// 视觉理解：覆盖 GPT-5 / GPT-4.x（4o、4.1 等新版均为多模态）、4-vision、qwen-vl、gemini、claude、豆包/DeepSeek/月之暗面/GLM 的 VL 系列。
const VISION_PATTERN = /(?:gpt[-_.]?5|gpt[-_.]?4|gpt[-_.]?4[-_.]?(?:vision|o)|gpt[-_.]?4[-_.]?1|vision|vl|qwen[-_.]?vl|gemini|claude|doubao[-_.]?(?:vision|vl)|deepseek[-_.]?vl|moonshot[-_.]?vl|glm[-_.]?4v|omni|multimodal)/i;
const TEXT_PATTERN = /(?:gpt|deepseek|qwen|glm|ernie|moonshot|kimi|claude|gemini|doubao|llama|mistral|mixtral|minimax|abab)/i;
const REASONING_PATTERN = /(?:deepseek[-_.]?r1|o1|o3|reasoner|reasoning|thinking|qwen3)/i;
const VTO_PATTERN = /(?:virtual[-_.]?try[-_.]?on|tryon|vto)/i;
const EMBEDDING_PATTERN = /(?:embedding|bge|text[-_.]?embedding)/i;
const OCR_PATTERN = /(?:ocr|document[-_.]?understanding)/i;
const UPSCALE_PATTERN = /(?:upscale|super[-_.]?resolution|sr|real[-_.]?esrgan)/i;
// Seed 2.1 是多模态理解模型，不能套用火山生图服务的默认能力。
const DOUBAO_SEED_VISION_PATTERN = /^doubao[-_.]seed[-_.]2[-_.]1[-_.](?:pro|lite|turbo)(?:[-_.]\d{6})?$/i;

export function isDoubaoSeed21Model(model: string) {
  return DOUBAO_SEED_VISION_PATTERN.test(model);
}

export function isMimo26Model(model: string) {
  return /^mimo-v2\.6-(?:flash|pro(?:-ultraspeed)?)$/i.test(model);
}

/**
 * 根据 Provider 类型与模型 ID 推断能力标签。
 * 不硬编码具体模型 ID，只做协议级 + 名称模式的保守推断；拿不准的标签不放进去。
 */
export function inferCapabilities(
  type: ApiProviderType,
  model: string,
): ModelCapability[] {
  const capabilities = new Set<ModelCapability>();
  const normalized = model.toLowerCase();
  // DeepSeek：纯文本/推理模型，绝不做图片生成或图片编辑。
  if (type === "deepseek") {
    capabilities.add("text");
    capabilities.add("reasoning");
    capabilities.add("prompt-optimization");
    capabilities.add("prompt-rewrite");
    capabilities.add("product-rule");
    capabilities.add("negative-constraint");
    capabilities.add("qc-report");
    capabilities.add("research");
    return [...capabilities];
  }
  if (isDoubaoSeed21Model(normalized)) {
    return ["text", "reasoning", "vision"];
  }
  if (type === "fashn" || type === "bfl" || VTO_PATTERN.test(normalized)) {
    capabilities.add("image-editing");
    capabilities.add("image-generation");
    capabilities.add("virtual-tryon");
    capabilities.add("multi-image");
    return [...capabilities];
  }
  if (type === "volcengine" || type === "flux" || type === "gemini" || type === "dashscope") {
    capabilities.add("image-generation");
    capabilities.add("image-editing");
    capabilities.add("multi-image");
    if (VISION_PATTERN.test(normalized)) capabilities.add("vision");
    return [...capabilities];
  }
  if (type === "syc-openai-compatible" || type === "openai-compatible" || type === "custom") {
    if (isMimo26Model(normalized)) return ["text", "reasoning", "vision"];
    if (IMAGE_GEN_PATTERN.test(normalized)) {
      capabilities.add("image-generation");
      capabilities.add("image-editing");
      if(MULTI_IMAGE_EDIT_PATTERN.test(normalized))capabilities.add("multi-image");
    }
    if (VISION_PATTERN.test(normalized)) capabilities.add("vision");
    if (REASONING_PATTERN.test(normalized)) capabilities.add("reasoning");
    if (TEXT_PATTERN.test(normalized)) capabilities.add("text");
    if (EMBEDDING_PATTERN.test(normalized)) capabilities.add("embedding");
    if (OCR_PATTERN.test(normalized)) capabilities.add("ocr");
    if (UPSCALE_PATTERN.test(normalized)) capabilities.add("upscale");
    return [...capabilities];
  }
  return [...capabilities];
}

/** 通用图片服务商：模型 ID 没有统一命名，不能靠名字判断它会不会图片编辑。 */
const GENERIC_IMAGE_PROVIDER_TYPES: ApiProviderType[] = [
  "syc-openai-compatible",
  "openai-compatible",
  "custom",
  "volcengine",
  "gemini",
  "dashscope",
  "flux",
];
const NON_IMAGE_CAPABILITIES: ModelCapability[] = [
  "text",
  "reasoning",
  "vision",
  "embedding",
  "ocr",
  "upscale",
  "prompt-optimization",
];

/**
 * 换装、三姿势、复色在通用图片服务商上的能力要求。模型名不再是放行条件：
 * 名字没见过的模型（如 grok-imagine-image、gpt-image-2.5-sunburst）也能被选用；
 * 只有名字明确表明它是纯文字/识别/向量/OCR/放大模型、不会生成或编辑图片时才拦截。
 * 返回 undefined 表示这个服务商不适用本规则，沿用工作流默认要求。
 */
export function genericImageWorkflowRequirement(
  type: ApiProviderType,
  model: string,
): ModelCapability[] | undefined {
  if (!GENERIC_IMAGE_PROVIDER_TYPES.includes(type)) return undefined;
  const known = inferCapabilities(type, model);
  const producesImages =
    known.includes("image-generation") || known.includes("image-editing");
  const knownNonImage =
    !producesImages && known.some((item) => NON_IMAGE_CAPABILITIES.includes(item));
  return knownNonImage ? ["image-editing"] : [];
}

export function capabilitiesMatch(
  modelCapabilities: ModelCapability[],
  required: ModelCapability[],
): boolean {
  return required.every((capability) => modelCapabilities.includes(capability));
}

export function missingCapabilities(
  modelCapabilities: ModelCapability[],
  required: ModelCapability[],
): ModelCapability[] {
  return required.filter((capability) => !modelCapabilities.includes(capability));
}
