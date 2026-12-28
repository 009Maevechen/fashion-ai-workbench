import type { WorkflowType } from "./ai/types";
import type { ExternalRepairTool } from "./external-repair-types";

export type BatchExternalRepairEditType =
  | "recolor"
  | "local_repair"
  | "background"
  | "pose"
  | "general";

export type BatchExternalRepairItemStatus =
  | "pending"
  | "matched_reliable"
  | "needs_review"
  | "applied"
  | "conflict"
  | "reverted";

export type BatchExternalRepairCandidateTier =
  | "reliable"
  | "needs_review"
  | "unmatched"
  | "duplicate"
  | "invalid";

export type BatchExternalRepairMatchEvidence = {
  layer: "item_id" | "visual" | "manual";
  score: number;
  marginOverSecond: number;
  detectedItemId?: string;
  reasons: string[];
  warnings: string[];
};

export type BatchExternalRepairItem = {
  itemId: string;
  projectId: string;
  sku: string;
  workflow: WorkflowType;
  jobId: string;
  targetColorId?: string;
  colorName?: string;
  colorVersion?: string;
  slot: number;
  displayPosition: string;
  sourceUrl: string;
  sourceHash: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceJobUpdatedAt: string;
  itemInstruction: string;
  qcIssuesSnapshot: string[];
  productRefUrls: string[];
  colorRefUrls: string[];
  maskUrl?: string;
  annotatedPreviewUrl?: string;
  exportFileName: string;
  importStatus: BatchExternalRepairItemStatus;
  appliedJobId?: string;
  appliedOutputUrl?: string;
  previousOutputUrl?: string;
  appliedCandidateId?: string;
  appliedAt?: string;
  matchEvidence?: BatchExternalRepairMatchEvidence;
};

export type BatchExternalRepairCandidate = {
  candidateId: string;
  fileName: string;
  relativePath: string;
  storedUrl?: string;
  fileHash: string;
  width: number;
  height: number;
  format?: string;
  fileSize: number;
  detectedItemId?: string;
  matchedItemId?: string;
  confidenceTier: BatchExternalRepairCandidateTier;
  score: number;
  marginOverSecond: number;
  reasons: string[];
  warnings: string[];
  error?: string;
  duplicateOfCandidateId?: string;
  applied?: boolean;
};

export type BatchExternalRepairImportSummary = {
  importedAt: string;
  scannedCount: number;
  validImageCount: number;
  skippedCount: number;
  failedCount: number;
  reliableCount: number;
  needsReviewCount: number;
  unmatchedOrDuplicateCount: number;
  skippedDetails: Array<{ path: string; reason: string }>;
};

export type BatchExternalRepairTaskStatus =
  | "draft"
  | "exported"
  | "partial_applied"
  | "completed";

export type BatchExternalRepairTask = {
  id: string;
  projectId: string;
  sku: string;
  workflow: WorkflowType;
  editType: BatchExternalRepairEditType;
  commonInstruction: string;
  generatedPrompt: string;
  externalPlatform: ExternalRepairTool;
  items: BatchExternalRepairItem[];
  candidates: BatchExternalRepairCandidate[];
  lastImportSummary?: BatchExternalRepairImportSummary;
  status: BatchExternalRepairTaskStatus;
  createdAt: string;
  updatedAt: string;
  exportedAt?: string;
  lastImportedAt?: string;
};

export function sanitizeFilePart(value: string, fallback = "item"): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return cleaned || fallback;
}

export function buildBatchExportFileName(item: {
  sku: string;
  colorName?: string;
  workflow: WorkflowType;
  slot: number;
  itemId: string;
  ext?: string;
}): string {
  const skuPart = sanitizeFilePart(item.sku, "SKU");
  const colorPart = item.colorName ? sanitizeFilePart(item.colorName, "color") : item.workflow;
  const posePart = item.workflow === "tryon" ? `候选${item.slot}` : `姿势${item.slot}`;
  const ext = (item.ext || "jpg").replace(/^\./, "");
  return `${skuPart}_${colorPart}_${posePart}_${item.itemId}.${ext}`;
}

export function buildBatchExternalRepairPrompt(input: {
  items: Array<{
    itemId: string;
    sku: string;
    colorName?: string;
    displayPosition: string;
    itemInstruction: string;
    qcIssuesSnapshot?: string[];
  }>;
  commonInstruction?: string;
  referenceCount: number;
  hasMultipleColors?: boolean;
}): string {
  const common = (input.commonInstruction || "").trim() || "按逐张修改要求精准修复对应缺陷，保持原图真实服装结构与画质。";
  const itemLines = input.items.map((item) => {
    const label = [item.sku, item.colorName, item.displayPosition].filter(Boolean).join(" / ");
    const detail = item.itemInstruction.trim() || "修复图中明显的配色或局部细节异常，其余区域保持原样。";
    return `[${item.itemId}]（${label}）：${detail}`;
  });
  const refNote =
    input.referenceCount > 0
      ? `本批次有 ${input.items.length} 张待修图，另有 ${input.referenceCount} 张明确标注（REF_ 开头）的参考图。`
      : `本批次有 ${input.items.length} 张待修图。`;
  const colorIsolationNote = input.hasMultipleColors
    ? "\n注意：本批次包含多个色款，配件与衣身的配色必须严格按各自对应的目标色款参考图执行，严禁混用其他色款规则。"
    : "\n配件与衣身的配色按对应目标色款执行，不混用其他色款规则。";

  return [
    refNote,
    "请按编号逐张修改，每张分别输出，不合成拼图，不把多张图片融合成一张。",
    "参考图仅用于服装设计、配色和材质依据，不属于待修图。",
    "",
    "共同修改要求：",
    common,
    "",
    "逐张修改要求：",
    ...itemLines,
    "",
    "只修改指定问题与区域，保持其他服装版型、纹理、缝线、口袋、纽扣数量、人物、背景、姿态和构图。" + colorIsolationNote,
    "保留自然光影、褶皱、光泽和面料层次。",
    "保持原画幅比例，不添加文字或水印。",
    "",
    "输出时注明对应编号。",
    "如无法一次完成全部图片，明确说明已完成哪些编号，不以重复图补齐数量。",
  ].join("\n");
}
