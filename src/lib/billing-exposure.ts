/**
 * “可能已扣费”记录：生图请求一旦提交，工作台就无法确认服务商是否已受理或计费。
 * 这里只做归类和展示，不判断真实金额；是否扣费以服务商调用记录和账单为准。
 */
export type BillingExposure = "not_billed" | "possibly_billed" | "likely_billed";

export type BillingFailureStage = "not_submitted" | "submitted" | "result_received";

/** 请求还没发出：一定没扣费；已发出但没拿到结果：可能扣费；拿到结果后失败：很可能已扣费。 */
export function billingExposureForStage(stage: BillingFailureStage): BillingExposure {
  if (stage === "not_submitted") return "not_billed";
  if (stage === "result_received") return "likely_billed";
  return "possibly_billed";
}

export const BILLING_EXPOSURE_LABEL: Record<BillingExposure, string> = {
  not_billed: "未提交，不会扣费",
  possibly_billed: "已提交但没拿到结果，服务商可能已扣费",
  likely_billed: "服务商已返回结果，很可能已扣费",
};

/**
 * 网关在约 75 秒时断开连接，而服务商那边可能要跑两三分钟才结束（实测过 168 秒）。
 * 这段时间内再次提交，可能让同一张图重复扣费。
 */
export const IN_FLIGHT_WARNING_WINDOW_MS = 5 * 60 * 1000;

export type ExposureRecordLike = {
  startedAt: string;
  completedAt?: string;
  success: boolean;
  billing?: BillingExposure;
  providerId: string;
  modelId: string;
};

/** 同一服务商、同一模型在窗口内是否有“可能仍在服务商处生成”的失败记录。 */
export function recentInFlightExposure<T extends ExposureRecordLike>(
  records: T[],
  input: { providerId: string; modelId: string; now?: number },
): T | undefined {
  const now = input.now ?? Date.now();
  return [...records]
    .filter(
      (record) =>
        !record.success &&
        record.billing &&
        record.billing !== "not_billed" &&
        record.providerId === input.providerId &&
        record.modelId === input.modelId,
    )
    .sort((a, b) => (b.completedAt || b.startedAt).localeCompare(a.completedAt || a.startedAt))
    .find((record) => {
      const ended = new Date(record.completedAt || record.startedAt).getTime();
      return Number.isFinite(ended) && now - ended >= 0 && now - ended <= IN_FLIGHT_WARNING_WINDOW_MS;
    });
}

export function inFlightWarningText(record: Pick<ExposureRecordLike, "completedAt" | "startedAt" | "modelId">, now = Date.now()) {
  const ended = new Date(record.completedAt || record.startedAt).getTime();
  const seconds = Math.max(0, Math.round((now - ended) / 1000));
  return `上一次 ${record.modelId} 的请求在 ${seconds} 秒前断开，服务商那边可能仍在生成并计费。现在再次提交，可能让同一张图重复扣费。`;
}

export type LedgerRow = {
  id: string;
  startedAt: string;
  completedAt?: string;
  durationSeconds?: number;
  workflowLabel: string;
  step?: string;
  modelId: string;
  providerName: string;
  exposure: BillingExposure;
  note: string;
};

const WORKFLOW_LABEL: Record<string, string> = {
  tryon: "服装换装",
  pose: "三种姿势",
  recolor: "服装复色",
  inpaint: "局部重绘",
};

export type LedgerSource = ExposureRecordLike & {
  id: string;
  providerName: string;
  workflowType: string;
  durationMs?: number;
  errorMessage?: string;
  parameters?: Record<string, unknown>;
};

/** 只列出失败且可能扣费的调用，按时间倒序，便于和服务商日志逐条核对。 */
export function buildBillingLedger(records: LedgerSource[], limit = 100): LedgerRow[] {
  return records
    .filter((record) => !record.success && record.billing && record.billing !== "not_billed")
    .sort((a, b) => (b.completedAt || b.startedAt).localeCompare(a.completedAt || a.startedAt))
    .slice(0, limit)
    .map((record) => ({
      id: record.id,
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      durationSeconds: record.durationMs === undefined ? undefined : Math.round(record.durationMs / 1000),
      workflowLabel: WORKFLOW_LABEL[record.workflowType] || record.workflowType,
      step: typeof record.parameters?.step === "string" ? (record.parameters.step as string) : undefined,
      modelId: record.modelId,
      providerName: record.providerName,
      exposure: record.billing!,
      note: (record.errorMessage || "").replace(/\s+/g, " ").slice(0, 160),
    }));
}

/** 导出成 CSV，字段带引号转义，方便用表格软件和服务商日志核对。 */
export function ledgerToCsv(rows: LedgerRow[]) {
  const header = ["开始时间", "结束时间", "耗时(秒)", "流程", "步骤", "服务商", "模型", "扣费判断", "说明"];
  const cell = (value: string | number | undefined) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = rows.map((row) =>
    [
      row.startedAt,
      row.completedAt,
      row.durationSeconds,
      row.workflowLabel,
      row.step === "garment-erase" ? "抹除模特原服装" : row.step,
      row.providerName,
      row.modelId,
      BILLING_EXPOSURE_LABEL[row.exposure],
      row.note,
    ].map(cell).join(","),
  );
  return `﻿${[header.map(cell).join(","), ...lines].join("\n")}`;
}
