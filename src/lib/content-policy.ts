import type { ApiProviderType } from "./ai/provider-settings-types";

export type CommerceContentCategory =
  | "ordinary_fashion"
  | "lace_fashion"
  | "swimwear"
  | "lingerie"
  | "bodywear"
  | "needs_manual_review";

export type LocalContentReviewStatus =
  | "approved"
  | "needs_review"
  | "rejected";

export type ContentReviewRecord = {
  category: CommerceContentCategory;
  localStatus: LocalContentReviewStatus;
  source: "automatic" | "manual";
  reason: string;
  notes?: string;
  reviewedAt: string;
  providerPolicyAcknowledgements?: Partial<
    Record<ApiProviderType, { confirmedAt: string; note?: string }>
  >;
};

export type ContentAuditEvent = {
  id: string;
  at: string;
  source: "local" | "provider";
  status: "approved" | "needs_review" | "rejected";
  category: CommerceContentCategory;
  workflow?: string;
  providerType?: ApiProviderType | string;
  providerId?: string;
  model?: string;
  errorCode?: string;
  requestId?: string;
  message: string;
};

export type ProviderModerationRecord = {
  source: "local" | "provider";
  status: "blocked";
  errorCode:
    | "local_review_required"
    | "provider_policy_confirmation_required"
    | "provider_content_policy_rejected";
  category: CommerceContentCategory;
  requestId?: string;
  providerMessage: string;
  occurredAt: string;
  retryProhibited: true;
};

export const CONTENT_CATEGORY_LABELS: Record<CommerceContentCategory, string> = {
  ordinary_fashion: "普通女装",
  lace_fashion: "蕾丝服饰",
  swimwear: "泳装",
  lingerie: "内衣",
  bodywear: "吊带 / 紧身衣",
  needs_manual_review: "需要人工复核",
};

export const PROVIDER_CONTENT_POLICIES: Array<{
  providerType: ApiProviderType;
  label: string;
  standardCategories: CommerceContentCategory[];
  confirmationCategories: CommerceContentCategory[];
  rejectionRetry: "never";
  policyUrl?: string;
  supportUrl?: string;
}> = [
  {
    providerType: "volcengine",
    label: "火山方舟",
    standardCategories: ["ordinary_fashion", "lace_fashion"],
    confirmationCategories: ["swimwear", "lingerie", "bodywear"],
    rejectionRetry: "never",
    policyUrl: "https://docs.volcengine.com/docs/ark/model-service-agreements?lang=zh",
    supportUrl: "https://www.volcengine.com/service/home",
  },
  {
    providerType: "openai-compatible",
    label: "OpenAI 兼容服务",
    standardCategories: ["ordinary_fashion", "lace_fashion"],
    confirmationCategories: ["swimwear", "lingerie", "bodywear"],
    rejectionRetry: "never",
  },
  {
    providerType: "syc-openai-compatible",
    label: "SYC 兼容服务",
    standardCategories: ["ordinary_fashion", "lace_fashion"],
    confirmationCategories: ["swimwear", "lingerie", "bodywear"],
    rejectionRetry: "never",
  },
  ...(["fashn", "bfl", "flux", "custom"] as ApiProviderType[]).map(
    (providerType) => ({
      providerType,
      label: providerType.toUpperCase(),
      standardCategories: ["ordinary_fashion", "lace_fashion"] as CommerceContentCategory[],
      confirmationCategories: ["swimwear", "lingerie", "bodywear"] as CommerceContentCategory[],
      rejectionRetry: "never" as const,
    }),
  ),
];

const SPECIALIZED = /泳装|比基尼|内衣|文胸|胸衣|蕾丝内衣|紧身衣|连体衣|bralette|lingerie|swim|bikini|bodysuit/i;
const LACE = /蕾丝|lace/i;

export function inferContentReview(input: {
  productName?: string;
  productType?: string;
  garmentType?: string;
  primaryCategory?: string;
  secondaryCategory?: string;
}): ContentReviewRecord {
  const text = Object.values(input).filter(Boolean).join(" ");
  const at = new Date().toISOString();
  if (/泳装|比基尼|swim|bikini/i.test(text))
    return { category: "swimwear", localStatus: "needs_review", source: "automatic", reason: "识别为泳装商品；不是违规结论，需要人工确认商品分类与素材", reviewedAt: at };
  if (/内衣|文胸|胸衣|bralette|lingerie/i.test(text))
    return { category: "lingerie", localStatus: "needs_review", source: "automatic", reason: "识别为内衣商品；不是违规结论，需要人工确认商品分类与素材", reviewedAt: at };
  if (/紧身衣|连体衣|bodysuit/i.test(text))
    return { category: "bodywear", localStatus: "needs_review", source: "automatic", reason: "识别为紧身连体服饰；不是违规结论，需要人工确认商品分类与素材", reviewedAt: at };
  if (LACE.test(text))
    return { category: "lace_fashion", localStatus: "approved", source: "automatic", reason: "识别为合法蕾丝服饰；蕾丝、贴身或正常露肤本身不作为违规依据", reviewedAt: at };
  if (!text.trim() || SPECIALIZED.test(text))
    return { category: "needs_manual_review", localStatus: "needs_review", source: "automatic", reason: "商品分类信息不足，需要人工选择真实商品类别", reviewedAt: at };
  return { category: "ordinary_fashion", localStatus: "approved", source: "automatic", reason: "识别为普通服装商品；正常露肤、贴身版型不作为违规依据", reviewedAt: at };
}

export function resolveCurrentContentReview(
  existing: ContentReviewRecord | undefined,
  input: Parameters<typeof inferContentReview>[0],
) {
  if (existing?.source === "manual") return existing;
  const inferred = inferContentReview(input);
  if (
    existing &&
    existing.category === inferred.category &&
    existing.localStatus === inferred.localStatus &&
    existing.reason === inferred.reason
  )
    return existing;
  return inferred;
}

export function evaluateProviderPolicy(
  review: ContentReviewRecord,
  providerType: ApiProviderType | string,
) {
  if (review.localStatus !== "approved")
    return { allowed: false, code: "local_review_required" as const, reason: `商品“${CONTENT_CATEGORY_LABELS[review.category]}”${review.localStatus === "rejected" ? "已被标记为本地不通过" : "尚待本地人工复核"}：${review.reason}。请到商品资料页的“商品内容审核与模型政策”，核对分类和素材后点击“人工审核通过并保存”；确认服装资料不会自动确认本项审核` };
  const policy = PROVIDER_CONTENT_POLICIES.find((item) => item.providerType === providerType);
  if (!policy)
    return { allowed: false, code: "provider_policy_confirmation_required" as const, reason: "尚未配置该服务商的内容政策，请人工核对后再调用" };
  if (policy.standardCategories.includes(review.category)) return { allowed: true as const, policy };
  if (policy.confirmationCategories.includes(review.category)) {
    const acknowledged = review.providerPolicyAcknowledgements?.[policy.providerType];
    return acknowledged
      ? { allowed: true as const, policy }
      : { allowed: false, code: "provider_policy_confirmation_required" as const, reason: `本地审核已通过；${policy.label} 的“${CONTENT_CATEGORY_LABELS[review.category]}”类别尚未完成人工政策确认。请到商品资料页的“商品内容审核与模型政策”，核对后勾选该服务商的确认项` };
  }
  return { allowed: false, code: "local_review_required" as const, reason: "商品类别仍不明确，请人工复核" };
}

export function requestIdFromError(message: string) {
  return message.match(/(?:Request\s*id|Request\s*ID|request_id)\s*[:：]\s*([\w-]+)/i)?.[1];
}

export function providerModerationFromError(
  message: string,
  category: CommerceContentCategory,
): ProviderModerationRecord | undefined {
  if (!/(sensitive information|content safety|内容安全|敏感信息|moderation)/i.test(message)) return;
  return {
    source: "provider",
    status: "blocked",
    errorCode: "provider_content_policy_rejected",
    category,
    requestId: requestIdFromError(message),
    providerMessage: message,
    occurredAt: new Date().toISOString(),
    retryProhibited: true,
  };
}
