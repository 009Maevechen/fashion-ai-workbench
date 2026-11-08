import type {
  ProviderModelAccess,
  ProviderTestStatus,
  WorkflowRuntimeModel,
} from "./provider-settings-types";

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

export function modelAccessLabel(
  runtime: Pick<
    WorkflowRuntimeModel,
    "configured" | "accessStatus" | "usable"
  >,
) {
  if (!runtime.configured) return "未配置";
  if (runtime.accessStatus === "success") return "已验证可用";
  if (runtime.accessStatus === "model_not_found") return "账号未开通此模型";
  if (runtime.accessStatus === "auth_failed") return "密钥或权限失效";
  if (runtime.accessStatus === "rate_limited") return "额度或限流不可用";
  if (runtime.accessStatus === "failed") return "上次调用失败";
  return runtime.usable ? "已配置，未验证" : "当前不可用";
}

export function modelAccessFailureMessage(
  providerName: string,
  model: string,
  access: ProviderModelAccess,
) {
  const prefix = `模型“${providerName} / ${model}”`;
  if (access.status === "model_not_found")
    return `${prefix}最近一次真实调用返回模型不存在或当前账号无权访问。工作台已阻止再次提交，避免重复失败；请先在服务商控制台开通该模型，或改填该账号可用的 Endpoint ID（ep-...），再到“API与模型设置”手动执行可能产生费用的图片能力测试。`;
  if (access.status === "rate_limited")
    return `${prefix}最近一次真实调用返回额度不足或限流。工作台已阻止再次提交，避免重复请求；请先核对服务商余额、图片额度和调用记录，再手动执行可能产生费用的图片能力测试。`;
  return `${prefix}最近一次真实调用显示密钥或账号权限失效。工作台已阻止再次提交；请先修复该提供商配置并重新测试。`;
}
