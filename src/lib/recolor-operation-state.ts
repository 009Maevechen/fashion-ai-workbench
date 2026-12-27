import type { Operation } from "./db";

export type RecolorBatchOperationClassification =
  | { state: "none" }
  | { state: "active"; operation: Operation }
  | {
      state: "pre_submission_failed";
      operation: Operation;
      reason: string;
    }
  | {
      state: "submitted_or_completed";
      operation: Operation;
      uncertainSubmission: boolean;
      reason: string;
    };

const PRE_SUBMISSION_PATTERNS = [
  /未提交生图/,
  /尚未提交/,
  /图片生成尚未提交/,
  /复色配色识别未完成/,
  /产品图或已选特写已变化/,
  /请先到商品资料确认/,
  /请先确认本轮/,
  /颜色款不存在/,
  /复色轮次已变化/,
  /排队期间确认资料发生变化/,
  /请先上传/,
  /缺少当前颜色款参考图/,
  /任务已被用户取消/,
];

/** 去掉 explainWorkflowFailure 追加的冗长尾部说明，保留最核心的真实报错原因。 */
export function extractCoreOperationError(raw?: string): string {
  if (!raw) return "后台执行失败";
  const idx = raw.indexOf("工作台已停止");
  const core = (idx >= 0 ? raw.slice(0, idx) : raw).trim();
  return core || raw.trim();
}

/**
 * 判断一条整组复色 Operation 是否“明确在提交给生图服务商之前就已失败”。
 * 必须同时满足：
 * 1. 未创建任何单张 Job（jobIds 为空）；
 * 2. 状态为 failed 或 interrupted；
 * 3. 核心报错信息明确属于提交前校验/准备失败（排除服务商已受理、超时或状态不明的情况）。
 */
export function isPreSubmissionRecolorFailure(op: Operation): boolean {
  if (op.workflow !== "recolor") return false;
  if (op.status !== "failed" && op.status !== "interrupted") return false;
  if ((op.jobIds?.length ?? 0) > 0) return false;
  const core = extractCoreOperationError(op.error);
  if (/已受理|已提交|超时|断连|429|5\d\d|服务商返回/.test(core)) return false;
  return PRE_SUBMISSION_PATTERNS.some((pattern) => pattern.test(core));
}

/**
 * 对当前轮次某个色款的整组（!payload.slot）复色操作进行分类：
 * - active: 正在排队或运行中 → 必须防重拦截
 * - submitted_or_completed: 已成功出图、已创建单张任务、或提交状态不明 → 保留防重复保护并提示核对
 * - pre_submission_failed: 明确在提交前失败且 0 张出图 → 允许用户在当前轮次重新提交该失败色款
 * - none: 尚未提交过整组任务
 */
export function classifyRecolorBatchOperation(
  operations: Operation[],
  roundId: string | undefined,
  colorId: string,
  hasGeneratedResults: boolean,
  ignoreIdempotencyKey?: string,
): RecolorBatchOperationClassification {
  const matching = operations
    .filter((op) => {
      if (op.workflow !== "recolor") return false;
      const payload = (op.payload || {}) as Record<string, unknown>;
      if (roundId && payload.recolorRoundId !== roundId) return false;
      if (String(payload.targetColorId || "") !== colorId) return false;
      if (payload.slot) return false;
      if (ignoreIdempotencyKey && payload.idempotencyKey === ignoreIdempotencyKey) return false;
      return true;
    })
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  if (!matching.length) return { state: "none" };

  // 1. 只要有活动中的任务（queued / running），优先拦截防重
  const active = matching.find((op) => op.status === "queued" || op.status === "running");
  if (active) return { state: "active", operation: active };

  // 2. 只要存在已成功且已有出图、或已创建过单张任务（jobIds > 0）、或非明确提交前失败的记录，保留防重保护
  for (const op of matching) {
    if (op.status === "success" && (hasGeneratedResults || (op.jobIds?.length ?? 0) > 0)) {
      return {
        state: "submitted_or_completed",
        operation: op,
        uncertainSubmission: false,
        reason: "本轮该色款已执行整组生成，请对需要调整的单张重试，或开启新一轮复色",
      };
    }
    if ((op.jobIds?.length ?? 0) > 0) {
      return {
        state: "submitted_or_completed",
        operation: op,
        uncertainSubmission: op.status !== "success",
        reason: `本轮该色款已创建 ${op.jobIds.length} 条单张任务（当前状态：${op.status}），请在结果区重试单张或核对任务中心记录`,
      };
    }
    if (!isPreSubmissionRecolorFailure(op)) {
      return {
        state: "submitted_or_completed",
        operation: op,
        uncertainSubmission: true,
        reason: `本轮该色款已有提交状态不明的后台记录（${op.status}：${extractCoreOperationError(op.error)}），为防止重复扣费已暂停整组重提，请先核对任务中心后再开启新一轮`,
      };
    }
  }

  // 3. 所有历史记录均为明确的“提交前失败”（0 张单张任务、未调用生图服务）→ 允许当前轮次重新提交该色款
  const latest = matching[0];
  return {
    state: "pre_submission_failed",
    operation: latest,
    reason: extractCoreOperationError(latest.error),
  };
}
