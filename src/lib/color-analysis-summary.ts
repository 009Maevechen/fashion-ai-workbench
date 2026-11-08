/**
 * 颜色识别结果的说明文字。只陈述可以核对的事实：谁做的识别、识别到几个色款、
 * 几个已定位到整件服装、几个还需要人工框选或确认。不再显示“置信度 X%”：
 * 那个数字原来是按像素占比或模型自报值算出来的，并不是识别正确的概率。
 */
export type ColorAnalysisSource = "vision" | "local-pixels" | "cache";

export type ColorAnalysisSummaryInput = {
  source: ColorAnalysisSource;
  /** 识别到的色款总数 */
  total: number;
  /** 已经定位到整件服装（有裁图）的色款数 */
  located: number;
  /** 被标记为需要人工确认的色款数 */
  needsReview: number;
  /** 视觉模型失败时的原因，仅 local-pixels 使用 */
  failureReason?: string;
  durationMs?: number;
  /** 其余需要提示的具体原因，例如“识别到了辅色但未确认位置” */
  reviewReason?: string;
  /** 件数核对：模型先数出的图中服装件数、有问题时的说明、是否自动重新识别过 */
  countCheck?: { declared?: number; problem?: string; retried?: boolean };
};

const SOURCE_LABEL: Record<ColorAnalysisSource, string> = {
  vision: "视觉模型识别",
  "local-pixels": "仅本地像素分析（视觉模型本次没有返回结果）",
  cache: "沿用之前的识别结果（未重新识别）",
};

export function colorAnalysisSummary(input: ColorAnalysisSummaryInput) {
  const unlocated = Math.max(0, input.total - input.located);
  const duration =
    input.durationMs !== undefined ? `，用时 ${(input.durationMs / 1000).toFixed(1)} 秒` : "";
  const check = input.countCheck;
  const countText =
    check?.declared !== undefined
      ? `图中数出 ${check.declared} 件不同颜色的服装，识别出 ${input.total} 款${check.problem ? "（件数对不上）" : "（件数一致）"}`
      : `识别到 ${input.total} 个颜色款`;
  const parts = [
    `来源：${SOURCE_LABEL[input.source]}${duration}`,
    `${countText}，已定位整件服装 ${input.located} 个${unlocated ? `，未定位 ${unlocated} 个（请手动框选）` : ""}`,
  ];
  if (check?.problem) parts.push(check.problem);
  if (check?.retried) parts.push(check.problem ? "已自动重新识别一次，问题仍在" : "第一次识别有误，已自动重新识别并纠正");
  if (input.needsReview) parts.push(`需要人工确认 ${input.needsReview} 个`);
  if (input.source === "local-pixels" && input.failureReason)
    parts.push(`视觉模型失败原因：${input.failureReason}`);
  const extra = input.reviewReason?.trim();
  if (extra && !parts.some((part) => part.includes(extra))) parts.push(extra);
  const tail =
    input.source === "local-pixels"
      ? "颜色名称和款式细节没有经过 AI 识别，请逐款核对后再锁定。"
      : unlocated || input.needsReview
        ? "请检查并修改后再锁定。"
        : "请检查后锁定。";
  return `${parts.join("；")}。${tail}`;
}
