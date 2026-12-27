import type { WorkflowType } from "./ai/types";

export type ExternalRepairTool = "chatgpt" | "gemini" | "other";

export type ExternalRepairDimensionStatus =
  | "exact"
  | "same_aspect_scaled"
  | "aspect_mismatch";

export type ExternalRepairPixelVerification = {
  passed: boolean;
  width: number;
  height: number;
  insidePixelCount: number;
  outsidePixelCount: number;
  insideChangedPixels: number;
  outsideDiffPixels: number;
  outsideMaxDelta: number;
  verifiedAt: string;
  reason?: string;
};

export type ExternalRepairAlignmentReport = {
  baseWidth: number;
  baseHeight: number;
  externalWidth: number;
  externalHeight: number;
  externalFormat: "png" | "jpeg" | "webp";
  baseAspectRatio: number;
  externalAspectRatio: number;
  aspectRatioDiff: number;
  dimensionStatus: ExternalRepairDimensionStatus;
  requiresResizeConfirm: boolean;
  canComposite: boolean;
  outsideMeanDelta: number;
  outsideChangedRatio: number;
  outsideEdgeCorrelation: number;
  bestShiftX: number;
  bestShiftY: number;
  cropShiftDetected: boolean;
  warnings: string[];
  blockingReason?: string;
};

export type ExternalRepairTaskStatus = "draft" | "saved";

export type ExternalRepairTask = {
  id: string;
  projectId: string;
  sku: string;
  sourceImageId: string;
  sourceStep: WorkflowType;
  sourceUrl: string;
  cleanBaseUrl: string;
  maskUrl: string;
  annotatedPreviewUrl: string;
  baseWidth: number;
  baseHeight: number;
  editedPixelCount: number;
  issueDescription: string;
  targetChange: string;
  instruction: string;
  notes?: string;
  externalSource: ExternalRepairTool;
  status: ExternalRepairTaskStatus;
  savedJobId?: string;
  savedOutputUrl?: string;
  importedExternalUrl?: string;
  pixelVerification?: ExternalRepairPixelVerification;
  createdAt: string;
  updatedAt: string;
};

export type ExternalRepairMaterialAsset = {
  key: string;
  label: string;
  url: string;
  kind: "clean_base" | "annotated_preview" | "mask" | "product_closeup";
};

export const EXTERNAL_REPAIR_TOOLS: Record<
  Exclude<ExternalRepairTool, "other">,
  { label: string; url: string }
> = {
  chatgpt: { label: "ChatGPT", url: "https://chatgpt.com/" },
  gemini: { label: "Gemini", url: "https://gemini.google.com/" },
};

export function buildExternalRepairInstruction(input: {
  issueDescription?: string;
  targetChange?: string;
  hasProductCloseups?: boolean;
}) {
  const issue = (input.issueDescription || "").trim();
  const target = (input.targetChange || "").trim();
  const lead = issue
    ? `只修改标注区域内：${issue}。`
    : "只修改标注区域内需要返修的局部细节。";
  const action = target
    ? `${target}${/[。！？.!?]$/.test(target) ? "" : "。"}`
    : input.hasProductCloseups
      ? "参照附带的商品特写恢复该局部的真实形状、颜色、比例和工艺细节，保持中心位置及周围缝线自然衔接。"
      : "修复该局部的形状、颜色和细节瑕疵，保持原位置及周围缝线自然衔接。";

  const protectionLines = [
    "通用服装保护要求：",
    "1. 仅允许修改红色标注区域内的内容，标注区域外的服装版型、面料纹理、印花图案、其他纽扣与缝线、人物五官姿态、光影及背景必须完全保持原样。",
    input.hasProductCloseups
      ? "2. 严格参照附带的参考图（颜色参考图、原姿势底图、产品图/商品特写）还原款式结构、条纹间距与配色细节，不得额外增删装饰、改变领口/袖口/下摆轮廓或引入其他颜色。"
      : "2. 保持原服装材质、走线与色彩一致，不得额外增删装饰或改变边缘轮廓。",
    "3. 维持原图完整构图、机位视角和原始画幅尺寸，不要裁切、缩放偏移或改变宽高比。",
  ];

  return `${lead}${action}\n\n${protectionLines.join("\n")}`;
}

const PRODUCT_CLOSEUP_FIELDS: Array<{ key: string; label: string }> = [
  { key: "productDetailImage", label: "商品细节特写" },
  { key: "buttonCloseupImage", label: "纽扣特写" },
  { key: "printCloseupImage", label: "印花特写" },
  { key: "stitchingCloseupImage", label: "缝线特写" },
  { key: "pocketCloseupImage", label: "口袋特写" },
  { key: "necklineCloseupImage", label: "领口特写" },
  { key: "sleeveCloseupImage", label: "袖口特写" },
  { key: "hemCloseupImage", label: "下摆特写" },
  { key: "fabricTextureImage", label: "面料纹理" },
  { key: "productFrontImage", label: "商品正面图" },
  { key: "productBackImage", label: "商品背面图" },
  { key: "productSideImage", label: "商品侧面图" },
  { key: "garmentImage", label: "商品原图" },
];

export function collectProjectProductCloseups(
  assets?: Record<string, unknown>,
): ExternalRepairMaterialAsset[] {
  if (!assets) return [];
  const seen = new Set<string>();
  const list: ExternalRepairMaterialAsset[] = [];
  for (const field of PRODUCT_CLOSEUP_FIELDS) {
    const value = assets[field.key];
    if (typeof value !== "string" || !value.startsWith("/api/files/")) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    list.push({
      key: field.key,
      label: field.label,
      url: value,
      kind: "product_closeup",
    });
  }
  return list;
}
