import type { GenerationWorkflow } from "./types";
export type ModelWorkflowType =
  | GenerationWorkflow
  | "product"
  | "qc"
  | "research"
  | "assistant"
  | "correction"
  | "prompt-optimize";

export type ApiProviderType =
  | "openai-compatible"
  | "syc-openai-compatible"
  | "fashn"
  | "bfl"
  | "volcengine"
  | "gemini"
  | "dashscope"
  | "flux"
  | "custom"
  | "deepseek";

/** 模型能力标签：模型中心据此判断“这个模型能做什么、不能做什么”。 */
export type ModelCapability =
  | "text"
  | "reasoning"
  | "vision"
  | "image-generation"
  | "image-editing"
  | "multi-image"
  | "virtual-tryon"
  | "qc"
  | "embedding"
  | "ocr"
  | "upscale"
  | "prompt-optimization"
  | "prompt-rewrite"
  | "product-rule"
  | "negative-constraint"
  | "qc-report"
  | "research";

/** 模型库存条目：从已配置 Provider 推导出的可调度模型。 */
export type ModelInventoryEntry = {
  providerId: string;
  providerName: string;
  modelId: string;
  displayName: string;
  enabled: boolean;
  configured: boolean;
  lastTestStatus: ProviderTestStatus;
  lastTestAt?: string;
  averageLatencyMs?: number;
  notes?: string;
  capabilities: ModelCapability[];
};

/** 模型任务记录：为模型实验室 / 成本统计预留。 */
export type ModelRunRecord = {
  id: string;
  workflowType: ModelWorkflowType | "inpaint";
  providerId: string;
  providerName: string;
  modelId: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  success: boolean;
  retryCount: number;
  qcResult?: "passed" | "needs_review" | "failed" | "skipped";
  errorMessage?: string;
  promptTemplateId?: string;
  promptVersion?: string;
  generationMode?: string;
  /** 这次调用是否可能已被服务商计费；只用于对账提示，真实费用以服务商账单为准。 */
  billing?: "not_billed" | "possibly_billed" | "likely_billed";
  parameters?: Record<string, unknown>;
};
export type ProviderTestStatus =
  | "untested"
  | "success"
  | "failed"
  | "auth_failed"
  | "rate_limited"
  | "model_not_found";
export type ProviderModelAccess = {
  status: ProviderTestStatus;
  checkedAt: string;
  error?: string;
  source: "generation" | "image_test" | "history";
};
export type SycTestStatus =
  | "untested"
  | "incomplete"
  | "success"
  | "failed"
  | "auth_failed"
  | "rate_limited"
  | "model_not_found";
export type ModelSlot = "primary" | "fallback";

export type ApiProviderPublic = {
  id: string;
  name: string;
  type: ApiProviderType;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  defaultModel: string;
  enabled: boolean;
  notes?: string;
  lastTestStatus: ProviderTestStatus;
  lastTestAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  imageModel?: string;
  visionModel?: string;
  chatModel?: string;
  stream?: boolean;
  partialImages?: number;
  returnBase64?: boolean;
  codexCliCompatible?: boolean;
  timeoutSeconds?: number;
  lastImageTestStatus?: SycTestStatus;
  lastImageTestAt?: string;
  lastImageTestError?: string;
  lastVisionTestStatus?: SycTestStatus;
  lastVisionTestAt?: string;
  lastVisionTestError?: string;
  lastVisionTestLatencyMs?: number;
  lastTestLatencyMs?: number;
  /** 每个图片模型的真实调用状态；基础连接成功不能代替这项结果。 */
  modelStatuses?: Record<string, ProviderModelAccess>;
};

export type ApiProviderSecretRecord = Omit<
  ApiProviderPublic,
  "apiKeyMasked" | "hasApiKey"
> & {
  encryptedApiKey: string;
  apiKeyMasked: string;
};

export type SycConfigPublic = {
  id: string;
  name: string;
  providerType: "syc-openai-compatible";
  baseUrl: string;
  apiKeyConfigured: boolean;
  apiKeyUnreadable: boolean;
  apiKeyMask: string;
  imageModel: string;
  visionModel: string;
  chatModel: string;
  stream: boolean;
  partialImages: number;
  returnBase64: boolean;
  codexCliCompatible: boolean;
  timeoutSeconds: number;
  enabled: boolean;
  lastTestStatus: SycTestStatus;
  lastTestAt?: string;
  lastError?: string;
  lastImageTestStatus: SycTestStatus;
  lastImageTestAt?: string;
  lastImageTestError?: string;
  lastVisionTestStatus: SycTestStatus;
  lastVisionTestAt?: string;
  lastVisionTestError?: string;
  lastVisionTestLatencyMs?: number;
  lastTestLatencyMs?: number;
};

export type SycConfigInput = {
  name: string;
  baseUrl: string;
  apiKey?: string;
  imageModel: string;
  visionModel?: string;
  chatModel?: string;
  stream: boolean;
  partialImages: number;
  returnBase64: boolean;
  codexCliCompatible: boolean;
  timeoutSeconds: number;
  enabled: boolean;
};

export type WorkflowModelSelection = { providerId: string; model: string };
export type WorkflowModelBinding = {
  primary?: WorkflowModelSelection;
  fallback?: WorkflowModelSelection;
};
export type WorkflowModelBindings = Record<
  ModelWorkflowType,
  WorkflowModelBinding
>;

export type ProviderRuntimeConfig = {
  id: string;
  name: string;
  type: ApiProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  source: "stored" | "environment";
  syc?: {
    stream: boolean;
    partialImages: number;
    returnBase64: boolean;
    codexCliCompatible: boolean;
    timeoutSeconds: number;
  };
};

export type WorkflowRuntimeModel = {
  slot: ModelSlot;
  configured: boolean;
  providerId?: string;
  providerName: string;
  providerType: string;
  model: string;
  source: "stored" | "environment" | "none";
  error?: string;
  accessStatus: ProviderTestStatus;
  accessCheckedAt?: string;
  accessError?: string;
  usable: boolean;
};

export type WorkflowRuntimeSummary = Record<
  ModelWorkflowType,
  { primary: WorkflowRuntimeModel; fallback: WorkflowRuntimeModel }
>;

export const EMPTY_WORKFLOW_BINDINGS: WorkflowModelBindings = {
  product: {},
  tryon: {},
  pose: {},
  recolor: {},
  qc: {},
  research: {},
  assistant: {},
  correction: {},
  "prompt-optimize": {},
};
