import type {
  ApiProviderPublic,
  ProviderModelAccess,
  ProviderTestStatus,
  WorkflowRuntimeModel,
  WorkflowRuntimeSummary,
} from "./provider-settings-types";

export const WORKFLOW_DISPLAY_LABELS: Record<string, string> = {
  product: "商品视觉识别",
  tryon: "服装换装",
  pose: "三种姿势",
  recolor: "服装复色",
  qc: "QC质量检查",
  research: "爆款研究",
  assistant: "AI助手",
  correction: "咒语矫正",
  "prompt-optimize": "Prompt优化",
};

export type OverdueProviderAlert = {
  providerName: string;
  workflows: string[];
  error: string;
};

export function classifyProviderModelError(
  error: Error | string,
): ProviderTestStatus {
  const message = typeof error === "string" ? error : error.message;
  // 本地文件缺失、请求尚未提交给服务商的错误，与模型是否开通无关；
  // 否则“图片文件不存在”里的“不存在”会被当成“模型不存在”，把可用模型误封。
  if (/图片文件不存在|保存位置已失效|生图请求尚未提交|ENOENT/.test(message))
    return "failed";
  if (
    /\b429\b|rate.?limit|限流|额度|配额|quota|credit|billing|overdue balance|past.?due|余额不足|欠费|逾期|过于频繁|no available image quota/i.test(
      message,
    )
  )
    return "rate_limited";
  if (
    /\b404\b|does not exist|model.*not.*found|endpoint.*not.*found|不存在|未开通|无权.*模型|没有.*模型.*权限|ModelNotOpen|ModelIDAccessDisabled/i.test(
      message,
    )
  )
    return "model_not_found";
  if (/\b401\b|\b403\b|invalid.*key|unauthori[sz]ed|forbidden|API Key 无效|认证失败|鉴权失败/i.test(message))
    return "auth_failed";
  return "failed";
}

export function normalizeStoredProviderStatus(
  status:ProviderTestStatus|undefined,
  error?:string,
):ProviderTestStatus{
  const current=status||"untested";
  if(!error||!blocksImageGeneration(current))return current;
  return classifyProviderModelError(error);
}

export function blocksImageGeneration(status?: ProviderTestStatus) {
  return ["auth_failed", "rate_limited", "model_not_found"].includes(
    status || "untested",
  );
}

export function isOverdueBalanceError(error?: string) {
  return /AccountOverdueError|overdue balance|past.?due|余额不足|欠费|逾期/i.test(
    error || "",
  );
}

export function modelAccessLabel(
  runtime: Pick<
    WorkflowRuntimeModel,
    "configured" | "accessStatus" | "usable"
  > & { accessError?: string },
) {
  if (!runtime.configured) return "未配置";
  if (runtime.accessStatus === "success") return "已验证可用";
  if (runtime.accessStatus === "model_not_found") return "账号未开通此模型";
  if (runtime.accessStatus === "auth_failed") return "密钥或权限失效";
  if (runtime.accessStatus === "rate_limited") {
    return isOverdueBalanceError(runtime.accessError)
      ? "账号欠费（余额不足）"
      : "额度或限流不可用";
  }
  if (runtime.accessStatus === "failed") return "上次调用失败";
  return runtime.usable ? "已配置，未验证" : "当前不可用";
}

export function workflowModelBlockReason(
  runtime: Pick<
    WorkflowRuntimeModel,
    "configured" | "usable" | "providerName" | "model" | "accessStatus"
  > & { accessError?: string; error?: string },
  missingLabel: string,
) {
  if (!runtime.configured) return missingLabel;
  if (runtime.usable !== false) return "";
  const detail = runtime.accessError || runtime.error;
  if (isOverdueBalanceError(detail)) {
    return `${runtime.providerName}账号已欠费（余额不足），请先充值并重新测试，或切换其他可用模型`;
  }
  return `${runtime.providerName} / ${runtime.model}：${modelAccessLabel(runtime)}，请到“API与模型设置”检查或切换模型`;
}

export function modelAccessFailureMessage(
  providerName: string,
  model: string,
  access: ProviderModelAccess,
) {
  const prefix = `模型“${providerName} / ${model}”`;
  if (access.status === "model_not_found")
    return `${prefix}最近一次真实调用返回模型不存在或当前账号无权访问。工作台已阻止再次提交，避免重复失败；请先在服务商控制台开通该模型，或改填该账号可用的 Endpoint ID（ep-...），再到“API与模型设置”手动执行可能产生费用的图片能力测试。`;
  if (access.status === "rate_limited") {
    if (isOverdueBalanceError(access.error)) {
      return `${prefix}因服务商账号欠费（余额不足）调用失败，工作台已暂停提交以避免继续报错；请先到服务商控制台充值结清欠费，再到“API与模型设置”手动测试恢复，或切换其他可用模型。`;
    }
    return `${prefix}最近一次真实调用返回额度不足或限流。工作台已阻止再次提交，避免重复请求；请先核对服务商余额、图片额度和调用记录，再手动执行可能产生费用的图片能力测试。`;
  }
  return `${prefix}最近一次真实调用显示密钥或账号权限失效。工作台已阻止再次提交；请先修复该提供商配置并重新测试。`;
}

export function providerEffectiveImageState(
  provider: Pick<
    ApiProviderPublic,
    | "enabled"
    | "lastTestStatus"
    | "lastError"
    | "lastImageTestStatus"
    | "lastImageTestError"
    | "lastVisionTestStatus"
    | "lastVisionTestError"
  >,
): { status: ProviderTestStatus; error?: string; overdue: boolean } {
  const imageStatus = normalizeStoredProviderStatus(
    provider.lastImageTestStatus === "incomplete"
      ? "untested"
      : provider.lastImageTestStatus,
    provider.lastImageTestError,
  );
  if (
    provider.enabled &&
    blocksImageGeneration(imageStatus) &&
    isOverdueBalanceError(provider.lastImageTestError)
  ) {
    return {
      status: imageStatus,
      error: provider.lastImageTestError,
      overdue: true,
    };
  }
  const visionStatus = normalizeStoredProviderStatus(
    provider.lastVisionTestStatus === "incomplete"
      ? "untested"
      : provider.lastVisionTestStatus,
    provider.lastVisionTestError,
  );
  if (
    provider.enabled &&
    blocksImageGeneration(visionStatus) &&
    isOverdueBalanceError(provider.lastVisionTestError)
  ) {
    return {
      status: visionStatus,
      error: provider.lastVisionTestError,
      overdue: true,
    };
  }
  const baseStatus = normalizeStoredProviderStatus(
    provider.lastTestStatus,
    provider.lastError,
  );
  if (
    provider.enabled &&
    blocksImageGeneration(baseStatus) &&
    isOverdueBalanceError(provider.lastError)
  ) {
    return {
      status: baseStatus,
      error: provider.lastError,
      overdue: true,
    };
  }
  const fallbackStatus =
    imageStatus !== "untested" ? imageStatus : baseStatus;
  return {
    status: fallbackStatus,
    error: provider.lastImageTestError || provider.lastError,
    overdue: false,
  };
}

export function collectOverdueAlerts(
  providers: Array<
    Pick<
      ApiProviderPublic,
      | "name"
      | "enabled"
      | "lastTestStatus"
      | "lastError"
      | "lastImageTestStatus"
      | "lastImageTestError"
      | "lastVisionTestStatus"
      | "lastVisionTestError"
    >
  >,
  runtime: Partial<WorkflowRuntimeSummary>,
): OverdueProviderAlert[] {
  const byProvider = new Map<string, { workflows: Set<string>; error: string }>();
  for (const [key, entry] of Object.entries(runtime)) {
    const primary = entry?.primary;
    if (
      !primary?.configured ||
      primary.usable !== false ||
      !isOverdueBalanceError(primary.accessError || primary.error)
    ) {
      continue;
    }
    const existing = byProvider.get(primary.providerName) || {
      workflows: new Set<string>(),
      error: primary.accessError || primary.error || "",
    };
    existing.workflows.add(WORKFLOW_DISPLAY_LABELS[key] || key);
    if (!existing.error && (primary.accessError || primary.error)) {
      existing.error = primary.accessError || primary.error || "";
    }
    byProvider.set(primary.providerName, existing);
  }
  for (const provider of providers) {
    const effective = providerEffectiveImageState(provider);
    if (!effective.overdue || !effective.error) continue;
    const existing = byProvider.get(provider.name) || {
      workflows: new Set<string>(),
      error: effective.error,
    };
    byProvider.set(provider.name, existing);
  }
  return [...byProvider.entries()].map(([providerName, value]) => ({
    providerName,
    workflows: [...value.workflows],
    error: value.error,
  }));
}
