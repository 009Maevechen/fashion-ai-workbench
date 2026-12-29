import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type {
  GenerationMode,
  GenerationStatus,
  WorkflowType,
} from "./ai/types";
import type { ApiProviderType, ModelSlot } from "./ai/provider-settings-types";
import type { ConfirmedGarmentSpec } from "./confirmed-garment";
import type { ColorAdjustment } from "./color-adjustment";
import type { CorrectionCommandPlan } from "./correction-command";
import type { CorrectionQualityCheck } from "./correction-quality";
import type { ImageSourceVersions } from "./image-sources";
import type { PoseDetectionRecord } from "./pose-skeleton";
import type { InpaintBoundaryCheck } from "./inpaint-qc";
import type {
  ExternalRepairPixelVerification,
  ExternalRepairTask,
  ExternalRepairTool,
} from "./external-repair-types";
import type { BatchExternalRepairTask } from "./batch-external-repair-types";
import type { CalibratedVariantPalette } from "./recolor-calibration-types";
import type {
  ColorVariantBinding,
  GarmentProductionProfile,
  ProjectImageRefs,
  SpreadsheetSourceLink,
  SkuProductionTask,
} from "./sku-production";
import type {
  RecolorStructureMode,
  RecolorStyleRelation,
} from "./recolor-structure";
import type {
  ModelReferenceAnalysis,
  TryOnConsistencyReport,
  TryOnEditTask,
  TryOnRepairTarget,
} from "./tryon-edit-pipeline";
import { runtimeDataDir, runtimeProjectProcessDir } from "./runtime-paths";
import { findProjectByRouteKey } from "./project-lookup";
import { safeSegment } from "./ai/validators";
import { resetColorForRecolorRound, type RecolorRound } from "./recolor-round";
import {
  durableWriteJson,
  readJsonWithBackups,
  readValidJson,
} from "./durable-json";
import {
  interruptJobs,
  interruptOperations,
  reconcileProjects,
  repairCompletedStuckJobs,
} from "./recovery";

export type ProductType = "上衣" | "裤装" | "连衣裙" | "半身裙" | "套装";
export type PoseShotType =
  "full_body" | "half_body" | "upper_body" | "lower_body";
export type PoseFaceMode = "visible" | "hidden" | "either";
/**
 * 三姿势生成底图模式（显式区分，绝不静默换人）：
 * - reference_tryon：以每张姿势参考图为第 1 张待编辑底图直接换装（保留参考图人物、姿势、机位、透视缩短、出画肢体、持物与场景）
 * - keep_model_identity：保留已确认换装模特的身份，在换装图人物上复刻姿势参考图的动作与镜头
 */
export type PoseBaseMode = "reference_tryon" | "keep_model_identity";
export type PoseCameraAngle = "high_angle" | "eye_level" | "low_angle" | "unknown";
export type PosePerspectiveForeshortening = "strong" | "moderate" | "minimal" | "unknown";
export type PoseReferenceInput = {
  id: string;
  poseIndex: 1 | 2 | 3;
  imagePath: string;
  thumbnailPath?: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
};
export type PoseTemplateItem = {
  id: string;
  poseIndex: 1 | 2 | 3;
  name: string;
  description?: string;
  referenceImagePath: string;
  thumbnailPath?: string;
  sourceProjectId?: string;
  sourceImagePath?: string;
  imageHash: string;
  perceptualHash: string;
  poseSignature?: string;
};
export type PoseTemplateGroup = {
  id: string;
  name: string;
  description?: string;
  productTypes: ProductType[];
  shotType: PoseShotType;
  faceMode: PoseFaceMode;
  styleTags: string[];
  platformTags: string[];
  displayFocus: string[];
  favorite: boolean;
  archived: boolean;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  sourceProjectId?: string;
  poses: [PoseTemplateItem, PoseTemplateItem, PoseTemplateItem];
};
export type StepStatus =
  | "not_started"
  | "ready"
  | "generating"
  | "partial_success"
  | "awaiting_confirmation"
  | "confirmed"
  | "failed"
  | "needs_redo"
  | "stale"
  | "completed";
export type DependencyStatus = "current" | "stale" | "needs_review";
export type ProjectAssets = {
  garmentImage?: string;
  /** 忠实于产品原图的高清工作副本，只供识别、细节锁定与真实区域裁切使用。 */
  garmentEnhancedImage?: string;
  garmentCropImage?: string;
  garmentCropRegion?: { x: number; y: number; width: number; height: number };
  productFrontImage?: string;
  productBackImage?: string;
  productSideImage?: string;
  productDetailImage?: string;
  printCloseupImage?: string;
  buttonCloseupImage?: string;
  pocketCloseupImage?: string;
  necklineCloseupImage?: string;
  sleeveCloseupImage?: string;
  hemCloseupImage?: string;
  stitchingCloseupImage?: string;
  modelReferenceImage?: string;
  fabricTextureImage?: string;
  otherMaterialImages?: string[];
  modelImage?: string;
  standalonePoseInputImage?: string;
  poseReferenceImages?: string[];
  colorReferenceImage?: string;
  colorReferenceCropImage?: string;
  colorReferenceCropRegion?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  standaloneRecolorPoseImages?: string[];
};
export type ProductImageEnhancement = {
  status: "preserved" | "enhanced" | "needs_review";
  sourceWidth: number;
  sourceHeight: number;
  enhancedWidth: number;
  enhancedHeight: number;
  blurDetected: boolean;
  lowResolution: boolean;
  sourceSharpness: number;
  enhancedSharpness: number;
  methods: string[];
  warning?: string;
  processedAt: string;
};
export type ProductAttributes = {
  mainColor?: string;
  printType?: string;
  neckline?: string;
  sleeveType?: string;
  garmentLength?: string;
  fit?: string;
  fabric?: string;
  fabricTexture?: string;
  weaveStructure?: string;
  gradientDesign?: string;
  colorBlockLayout?: string;
  specialDesign?: string;
  placketType?: string;
  buttonCount?: string;
  pocketDetails?: string;
  trimColor?: string;
  printPosition?: string;
  asymmetry?: string;
  belt?: string;
  drawstring?: string;
  pleats?: string;
  slit?: string;
  transparency?: string;
  lining?: string;
  elasticity?: string;
};
export type ProductDetailAssetKey =
  | "productFrontImage"
  | "productBackImage"
  | "productSideImage"
  | "productDetailImage"
  | "printCloseupImage"
  | "buttonCloseupImage"
  | "pocketCloseupImage"
  | "necklineCloseupImage"
  | "sleeveCloseupImage"
  | "hemCloseupImage"
  | "stitchingCloseupImage"
  | "modelReferenceImage"
  | "fabricTextureImage"
  | "colorReferenceImage";
export type NormalizedCropRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type ProductDetailRegionType =
  | "frontView"
  | "backView"
  | "detail"
  | "print"
  | "buttons"
  | "pockets"
  | "neckline"
  | "sleeve"
  | "hem"
  | "stitching"
  | "fabric"
  | "multiColor"
  | "modelReference";
export type ProductVisualRegion = {
  id: string;
  type: ProductDetailRegionType;
  label: string;
  confidence: number;
  boundingBox: NormalizedCropRegion;
  cropPath: string;
  upscalePath: string;
  assetKey: ProductDetailAssetKey;
  needsReview: boolean;
  reason: string;
  visibleEvidence?: string;
  viewDirection?: "front" | "back" | "side" | "detail" | "unknown";
  targetCoverage?: number;
  scale: number;
};
export type ProductMissingDetail = {
  type: ProductDetailRegionType;
  label: string;
  reason: string;
};
export type ProductAttributeEvidence = {
  value: string;
  confidence: number;
  needsReview: boolean;
  reason: string;
};
export type ProductAssetEvidence = {
  source: "manual" | "manual_crop" | "ai_crop";
  sourceImage?: string;
  confidence?: number;
  boundingBox?: NormalizedCropRegion;
  needsReview?: boolean;
  confirmed?: boolean;
  reason?: string;
  regionId?: string;
  /** 用户对这处细节写的具体要求（形状、数量、材质、不存在的结构），不含颜色。 */
  note?: string;
  createdAt: string;
  reviewedAt?: string;
};
export type ProductVisualAnalysis = {
  version?: string;
  status: "analyzing" | "completed" | "failed";
  sourceImage: string;
  sourceWidth?: number;
  sourceHeight?: number;
  model?: string;
  analyzedAt?: string;
  error?: string;
  regions: ProductVisualRegion[];
  missing: ProductMissingDetail[];
  attributeEvidence?: Partial<
    Record<keyof ProductAttributes, ProductAttributeEvidence>
  >;
  aiFilledAttributeKeys?: Array<keyof ProductAttributes>;
  suggestedProtectionItems?: string[];
};
export type GarmentDetailLockFieldKey =
  | "category"
  | "subcategory"
  | "fit"
  | "silhouette"
  | "length"
  | "neckline"
  | "sleeve"
  | "placket"
  | "buttonCount"
  | "buttonPosition"
  | "buttonShape"
  | "buttonColor"
  | "pocketCount"
  | "pocketPosition"
  | "pocketShape"
  | "stripeCount"
  | "stripePosition"
  | "stripes"
  | "trim"
  | "edgeDetail"
  | "stitching"
  | "print"
  | "embroidery"
  | "paneling"
  | "fabricTexture"
  | "fabricGloss"
  | "drape"
  | "drawstring"
  | "waistband"
  | "trouserShape"
  | "slit"
  | "hem"
  | "symmetry"
  | "otherDetails";
export type GarmentDetailVisibility =
  "visible" | "not_visible" | "not_applicable";
export type GarmentDetailLockValue = {
  value: string;
  confidence: number;
  visibility: GarmentDetailVisibility;
  sourceRoles: string[];
};
export type GarmentDetailReference = {
  role: string;
  label: string;
  image: string;
  priority: number;
  /** 用户为这处细节写的具体要求，原样进入换装提示词与质检依据。 */
  note?: string;
};
export type GarmentDetailLock = {
  version: "garment-detail-lock-v2";
  status: "locked" | "needs_review";
  sourceImage: string;
  sourceSignature: string;
  productType: ProductType;
  fields: Record<GarmentDetailLockFieldKey, GarmentDetailLockValue>;
  protectedDetails: string[];
  /** 产品主图展示的是服装哪一面；主图本身就是背面时可直接作为背面证据。 */
  primaryView?: "front" | "back" | "side" | "unknown";
  /** 主图是否实际包含多件/多色商品，独立于自由文本 issues 记录。 */
  hasMultipleGarments?: boolean;
  freshProduct?: {
    productType?: ProductType | null;
    mainColor?: string;
    usable?: boolean;
    buttonCountFullyVisible?: boolean;
  };
  detailReferences: GarmentDetailReference[];
  issues: string[];
  lockedAt: string;
  model?: string;
};
export type ProductProfile = {
  brand?: string;
  season?: string;
  listingDate?: string;
  owner?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  deliveryDate?: string;
  reviewStatus?: "draft" | "awaiting_review" | "confirmed";
  notes?: string;
  detailDescription?: string;
  tags?: string[];
  protectionItems?: string[];
  attributes?: ProductAttributes;
  manualAttributeKeys?: Array<keyof ProductAttributes>;
  manualProtectionEdited?: boolean;
};
export type PoseReferenceAnalysis = {
  referenceImage: string;
  /** 图片内容 SHA-256，同一张图重新保存为新文件名时直接复用已有识别结果，避免重复调用视觉模型。 */
  referenceImageHash?: string;
  shotType: "全身" | "上半身" | "下半身";
  poseDescription: string;
  framingDescription: string;
  compositionDescription: string;
  instruction: string;
  /** 识别规则版本；缺失或过期的识别结果在生成前会重新识别。 */
  analysisVersion?: string;
  /** 用于中断后恢复，切换识别模型/提供商时不复用上次模型的部分结果。 */
  recognitionModel?: string;
  recognitionProviderId?: string;
  /** 参考图主要展示服装的哪一面；背面时三姿势换装要用产品背面图。 */
  garmentSide?: "front" | "back" | "side" | "unknown";
  orientationEvidence?: string;
  limbPlacement?: string;
  /** 结构化机位俯仰角（俯拍/平视/仰拍/未知） */
  cameraAngle?: PoseCameraAngle;
  /** 结构化透视缩短程度（明显/中等/轻微/未知） */
  perspectiveForeshortening?: PosePerspectiveForeshortening;
  /** 可见身体范围（如“锁骨以下至双脚，头脸在画外”） */
  visibleBodyRange?: string;
  /** 画外肢体或关键点列表（不编造画外部位，不把出画手臂误判为缺肢） */
  outOfFrameParts?: string[];
  /** 画面左/右起臂的抬起、放下、弯曲与出画状态 */
  armStates?: {
    screenLeft?: string;
    screenRight?: string;
  };
  /** 持物、接触与遮挡关系（如“画面左侧手提白色手提包”） */
  propsAndContacts?: string[];
  /** 人物在画面中的位置与占比说明 */
  subjectFrameSummary?: string;
};
export type VariantColorRegion = {
  part: string;
  colorName: string;
  hex?: string;
  confidence: number;
};
export type ColorReferenceImage = {
  id: string;
  /** 高清原图（AI 分析与复色必须使用此图，绝不使用缩略图）。 */
  path: string;
  previewPath?: string;
  thumbnailPath?: string;
  /** 图片内容哈希，用于跳过未变化的重复分析。 */
  hash: string;
  role: "primary" | "supporting";
  isPrimary: boolean;
  fileName?: string;
  uploadedAt: string;
};
export type ColorVariantColorProfile = {
  referenceEvidence?: {
    targetIsolation: "isolated" | "separable" | "ambiguous";
    fabricColors: "uniform" | "mapped" | "uncertain";
    observations?: string[];
  };
  isUniformColor?: boolean;
  primaryColor?: string;
  primaryHex?: string;
  secondaryColors?: Array<{ part: string; colorName: string; hex?: string }>;
  trimColors?: Array<{ part: string; colorName: string; hex?: string }>;
  buttonColors?: Array<{ part: string; colorName: string; hex?: string }>;
  printColors?: Array<{ part: string; colorName: string; hex?: string }>;
  fabricAppearance?: string;
  designDifferences?: string[];
  /** 多张参考图之间出现冲突时的说明，存在即 needsReview。 */
  conflicts?: string[];
  confidence?: number;
};
/** 复色时只改服装的某几个部位，其余部位保持三姿势底图原样。 */
export type PartColorOverride = {
  part:
    | "stripe" | "collar" | "cuff" | "hem" | "placket" | "trim" | "pocket"
    | "panel" | "belt" | "hood" | "button" | "print" | "body" | "other";
  /** 同一部位有多种颜色时的位置说明，例如“第2、4道条纹”。 */
  location?: string;
  colorName: string;
  hex?: string;
  baseColorName?: string;
  baseHex?: string;
  confidence: number;
  source: "ai" | "manual";
  /** AI 识别且置信度偏低的部位，用户确认前不允许生成。 */
  confirmed?: boolean;
};
export type BoundingBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};
export type TargetColor = {
  /** 唯一有效的逐区域配色方案（版本2，与执行、重试、质检快照一致）。 */
  regionPlan?: import("./recolor-region-plan").RecolorVariantPlan;
  /** 分区无损复色校准：锁定的多部位目标色、各姿势蒙版、单姿微调及色差/质感验收记录。 */
  calibratedPalette?: CalibratedVariantPalette;
  recolorRoundId?: string;
  id: string;
  name: string;
  /** 默认不改纽扣；开启后只使用本次人工指定色。 */
  buttonColorChange?: import("./recolor-task").ButtonColorChange;
  /** 局部换色：enabled 时只改 parts 里列出的部位，其余（含衣身主体色）全部锁定为底图。 */
  partRecolor?: { enabled: boolean; parts: PartColorOverride[]; detectedAt?: string };
  /**
   * uniform_override 表示用户已用取色器/色板把当前色款整体改为单一目标色。
   * 此时旧参考图只保存为素材，不再向后续生成注入旧的局部配色。
   */
  colorSelectionMode?: "reference_regions" | "uniform_override";
  /** 用户人工确认后的颜色名称；AI 建议名称为 name，用户改后写入此处并优先使用。 */
  userConfirmedName?: string;
  /** 用户通过 HEX/色差板确认的主体色；优先于参考照片受光线影响的像素颜色。 */
  userConfirmedHex?: string;
  primaryReferenceId?: string;
  /** 该颜色款独立的一组参考图（主参考图 + 补充图），不同颜色款之间绝不混用。 */
  referenceImages?: ColorReferenceImage[];
  /** 识别得到的部位颜色映射，例如 { mainBody, piping, buttons, sideStripe }。 */
  colorMap?: Record<string, string>;
  /** 来自当前颜色参考图真实可见、由用户确认的设计差异。 */
  designOverrides?: string[];
  colorProfile?: ColorVariantColorProfile;
  /** 该颜色款综合置信度。 */
  variantConfidence?: number;
  /** 多图冲突或识别不可靠时置 true，要求人工确认。 */
  referenceNeedsReview?: boolean;
  /** 参考图集合签名（各图 id+hash），未变化时跳过重复分析。 */
  referenceAnalysisSignature?: string;
  /** 生成前只观察当前单一色款参考图的分区配色；独立于人工主体取色。 */
  referenceRegionAnalysis?: {
    version: string;
    image: string;
    signature: string;
    profile: ColorVariantColorProfile;
    analyzedAt: string;
  };
  referenceRegionReview?: { roundId?: string; image: string; model?: string; area?: string; profile: ColorVariantColorProfile; issues: string[]; analyzedAt: string };
  outputName?: string;
  baseHex?: string;
  hex?: string;
  trimColorName?: string;
  trimHex?: string;
  trimPart?: string;
  colorAdjustment?: ColorAdjustment;
  /** 条纹单独取色/微调，不能复用衣身底色的微调参数。 */
  stripeBaseHex?: string;
  stripeColorAdjustment?: ColorAdjustment;
  /** 参考图像素验证后的条纹色及允许修改的原有条纹区域。 */
  sampledStripe?: { name: string; hex: string; regions: string[]; source?: "automatic" };
  designDetails?: string[];
  materialFeatures?: string;
  colorRegions?: VariantColorRegion[];
  isUniformColor?: boolean;
  uniformColorConfidence?: number;
  occlusion?: "none" | "partial" | "heavy";
  occlusionPolicy?: "visible_only" | "extend_uniform";
  /** 同款不同色里，这款的底色已和其他款归并为同一个（只有条纹等小部位不同），不再逐款确认底色。 */
  sharedBase?: { hex: string; originalHex: string; merged: boolean; acceptedByStripe: boolean };
  occlusionReason?: string;
  styleRelation?: RecolorStyleRelation;
  structureMode?: RecolorStructureMode;
  structureDifferenceConfidence?: number;
  structureDifferences?: string[];
  designConfidence?: number;
  designNeedsReview?: boolean;
  /** 当前颜色款为什么需要人工确认，用于在锁定时精确点名提示。 */
  designReviewReason?: string;
  manualReviewConfirmed?: boolean;
  cropImage?: string;
  cropRegion?: { x: number; y: number; width: number; height: number };
  status:
    | "draft"
    | "ready"
    | "generating"
    | "partial_success"
    | "success"
    | "failed"
    | "confirmed"
    | "stale";
  generationStartedAt?: string;
  /** 生成前失败时可能尚无单张任务；保留当前色款操作的真实错误。 */
  generationError?: string;
  poseResults?: string[];
  /** 按姿势槽位保存人工确认结果；空字符串表示该槽位尚未确认。 */
  confirmedPoseResults?: string[];
  sourceCount?: number;
  protectedAreas?: string[];
};
export type TryonRevisionMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
};
export type WorkflowSettings = {
  workflowSkus?: Partial<Record<WorkflowType, string>>;
  tryon?: {
    mode: GenerationMode;
    candidateCount: number;
    productType?: ProductType;
    garmentDescription: string;
    detailRequirements: string;
    extraRequirements?: string;
    protectedItems: string[];
    face?: boolean;
    /** 换装前先把模特原服装抹成中性底衣，避免模型照抄原衣的领口、罗纹和纹理。 */
    eraseOriginalGarment?: boolean;
    /** 每张候选图各自的露脸开关（长度对应候选数量），缺省时回退到 face。 */
    faces?: boolean[];
    selectedCandidateImage?: string;
    activeCandidateSlot?: number;
    revisionRequest?: string;
    revisionMessages?: TryonRevisionMessage[];
  };
  pose?: {
    mode: GenerationMode;
    productType?: ProductType;
    shotType: string;
    face: boolean;
    /** 三张姿势图各自的露脸开关（长度3），缺省时回退到 face。 */
    faces?: boolean[];
    background: boolean;
    sceneSource?: "reference" | "base";
    poseBaseMode?: PoseBaseMode;
    detailRequirements: string;
    poseInstructions: string[];
    referenceAnalyses?: PoseReferenceAnalysis[];
    referenceSkeletons?: Array<PoseDetectionRecord | null>;
    sourceMode: "confirmed" | "standalone";
    referenceMode?: "library" | "upload";
    selectedResultImages?: string[];
    focus?: "" | "upper" | "lower";
  };
  recolor?: {
    mode: GenerationMode;
    garmentArea: string;
    protectedAreas: string[];
    extraRequirements: string;
    activeColorId?: string;
    sourceMode: "confirmed" | "standalone";
    face?: boolean;
    colorsLocked?: boolean;
    selectedBatchColorIds?: string[];
    withModelImage?: boolean;
    /** 在“已确认姿势”里被用户取消选择、不参与复色的图片地址。 */
    excludedPoseImages?: string[];
    recolorMode?: "uniform" | "perVariant";
  };
  [key: string]: unknown;
};
export type Project = {
  recolorRound?: RecolorRound;
  confirmedGarmentSpec?: ConfirmedGarmentSpec;
  confirmedGarmentAiDraft?: import("./confirmed-garment").ConfirmedGarmentAiDraft;
  id: string;
  sku: string;
  productName: string;
  productType: ProductType;
  currentStep: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  confirmedTryonImage?: string;
  confirmedPoseImages?: string[];
  confirmedRecolorImages?: string[];
  assets: ProjectAssets;
  assetImageVersions?: Record<
    string,
    ImageSourceVersions | ImageSourceVersions[]
  >;
  assetEvidence?: Partial<
    Record<ProductDetailAssetKey | "garmentImage", ProductAssetEvidence>
  >;
  productVisualAnalysis?: ProductVisualAnalysis;
  productImageEnhancement?: ProductImageEnhancement;
  garmentDetailLock?: GarmentDetailLock;
  tryonModelReferenceAnalysis?: ModelReferenceAnalysis;
  profile?: ProductProfile;
  settings: WorkflowSettings;
  stepStatuses?: Record<string, StepStatus>;
  dependencyStatus?: DependencyStatus;
  targetColors?: TargetColor[];
  poseReferenceInputs?: PoseReferenceInput[];
  sheinPoseReference?: {
    productUrl: string;
    productTitle: string;
    searchQuery: string;
    salesText: string;
    observedAt: string;
    sourceImageUrls: string[];
    savedImagePaths: string[];
    poseDescriptions: string[];
    /** 旧三姿势模板保持 pose_3；换装页新增的四图生产组使用 production_4。 */
    templateType?: "pose_3" | "production_4";
    groupId?: string;
    version?: number;
    confirmedAt?: string;
    usageRights?: string;
    modelReferencePath?: string;
    modelSourceImageUrl?: string;
    productionImagePaths?: string[];
    productionSourceImageUrls?: string[];
    slotLocks?: boolean[];
    slotSources?: Array<{
      kind: "shein" | "manual";
      sourceUrl?: string;
      productUrl?: string;
      rightsNote: string;
    }>;
  };
  selectedPoseTemplateGroupId?: string;
  poseTemplateSnapshot?: PoseTemplateGroup;
  poseReviewStates?: Record<string, "pending" | "approved" | "redo">;
  /** 项目入口：手工创建继续兼容；表格导入是批量生产主入口。 */
  sourceMode?: "manual" | "spreadsheet";
  spreadsheetSource?: SpreadsheetSourceLink;
  /** 原始图片只保存索引 ID，文件本体仍留在用户指定位置。 */
  sourceImageRefs?: ProjectImageRefs;
  garmentProfile?: GarmentProductionProfile;
  productionTask?: SkuProductionTask;
  colorVariantBindings?: ColorVariantBinding[];
  contentReview?: import("./content-policy").ContentReviewRecord;
  contentAuditLog?: import("./content-policy").ContentAuditEvent[];
};
export type JobPhase =
  | "queued"
  | "uploading"
  | "submitting"
  | "waiting_provider"
  | "downloading"
  | "validating"
  | "optimizing"
  | "saving"
  | "qc_queued"
  | "qc_running"
  | "success"
  | "failed"
  | "interrupted";
export type GarmentConsistencyCheck = {
  regionChecks?: import("./recolor-region-evidence").RecolorRegionCheck[];
  poseAnatomy?: import("./pose-anatomy").PoseAnatomyCheck;
  poseSkeletonCheck?: import("./pose-skeleton-verification").PoseSkeletonVerification;
  /** 本次质检中因超时或上游故障未能完成的分项（如 garment / pose_anatomy），支持单独「复检此项」 */
  timedOutItems?: Array<"garment" | "pose_anatomy" | "pose_skeleton">;
  /** 技术故障原因（与成片不合格原因区分展示） */
  technicalError?: string;
  expectedButtonCount?: number;
  observedButtonCount?: number;
  buttonCountFullyVisible?: boolean;
  status: "passed" | "needs_review" | "needs_redo" | "failed";
  score?: number;
  summary: string;
  issues: string[];
  repairTargets?: TryOnRepairTarget[];
  checkedAt: string;
  model?: string;
  checks?: {
    singleSourceGarment?: boolean;
    silhouette?: boolean;
    material?: boolean;
    texture?: boolean;
    construction?: boolean;
    details?: boolean;
    color?: boolean;
    buttons?: boolean;
    pockets?: boolean;
    stripesTrimStitching?: boolean;
    graphics?: boolean;
    necklineSleeveHem?: boolean;
    symmetry?: boolean;
    extraDesigns?: boolean;
    missingDesigns?: boolean;
    colorMapping?: boolean;
    regionIsolation?: boolean;
    person?: boolean;
    composition?: boolean;
    poseView?: boolean;
    poseLimbs?: boolean;
    poseScene?: boolean;
    garmentFromModel?: boolean;
    occlusion?: boolean;
    cleanliness?: boolean;
    toneIntegrity?: boolean;
    artifactFree?: boolean;
  };
};
export type TryonSubjectFidelityCheck = {
  status: "passed" | "needs_review" | "failed";
  basedOnModel: boolean;
  poseMatch: boolean;
  shotMatch: boolean;
  compositionMatch: boolean;
  cameraAngleMatch: boolean;
  backgroundMatch: boolean;
  lightingMatch: boolean;
  faceVisibilityMatch: boolean;
  closerToProduct: boolean;
  productPersonLeak: boolean;
  originalGarmentLeak: boolean;
  skinQualityMatch: boolean;
  artificialArtifacts: boolean;
  score: number;
  summary: string;
  issues: string[];
  checkedAt: string;
  model?: string;
};
export type CorrectionInstructionCheck = {
  passed: boolean;
  score: number;
  summary: string;
  missed: string[];
  violations: string[];
  checkedAt: string;
  model?: string;
};
export type Job = {
  recolorTask?: import("./recolor-task").RecolorTask;
  /** 连续修改也追溯最初姿势底图，不能把旧结果里染错的纽扣当作原色。 */
  recolorButtonSourceImage?: string;
  recolorButtonRegions?: import("./recolor-button-regions").ButtonRegions;
  recolorButtonProtectionIssue?: string;
  confirmedGarmentSpec?: ConfirmedGarmentSpec;
  id: string;
  projectId: string;
  sku: string;
  workflow: WorkflowType;
  provider: string;
  providerId?: string;
  providerType?: ApiProviderType | string;
  model: string;
  modelSlot?: ModelSlot;
  mode: GenerationMode;
  inputImages: string[];
  outputImages: string[];
  /** 服务商已返回临时生成图 URL 但本地下载/保存失败时保留，供用户不重新计费直接重下。 */
  pendingResultUrl?: string;
  pendingResultTrustedHost?: string;
  pendingResultFolder?: string;
  pendingResultFilename?: string;
  inputImageVersions?: ImageSourceVersions[];
  outputImageVersions?: ImageSourceVersions[];
  promptVersion: string;
  status: GenerationStatus;
  requestStatus?: GenerationStatus;
  phase?: JobPhase;
  dependencyStatus?: DependencyStatus;
  startedAt: string;
  requestStartedAt?: string;
  finishedAt?: string;
  requestFinishedAt?: string;
  error?: string;
  errorMessage?: string;
  moderation?: import("./content-policy").ProviderModerationRecord;
  slot?: number;
  poseIndex?: number;
  poseInstruction?: string;
  poseReferenceImage?: string;
  poseSceneSource?: "reference" | "base";
  poseBaseMode?: PoseBaseMode;
  /** 同组三姿势里与另一槽位保存了完全相同的成片。 */
  poseDuplicateOfSlot?: number;
  /** 本次生成实际使用的参考图识别与服装证据，不随项目后续换图变化。 */
  poseReferenceAnalysis?: PoseReferenceAnalysis;
  poseGarmentModelImage?: string;
  poseGarmentEvidence?: Array<{ image: string; role: "primary" | "product_full" | "detail"; label: string }>;
  sourceModelImage?: string;
  durationMs?: number;
  targetColorId?: string;
  colorName?: string;
  batchId?: string;
  /** 分区无损复色校准：锁定的多部位目标色、各姿势蒙版、单姿微调及色差/质感验收记录。 */
  calibratedPalette?: CalibratedVariantPalette;
  recolorRoundId?: string;
  garmentDetailLockVersion?: GarmentDetailLock["version"];
  detailReferenceImages?: GarmentDetailReference[];
  tryonEditTask?: TryOnEditTask;
  tryonConsistency?: TryOnConsistencyReport;
  detailRepairOfJobId?: string;
  detailRepairAttempt?: number;
  consistencyCheck?: GarmentConsistencyCheck;
  subjectFidelity?: TryonSubjectFidelityCheck;
  correctionPlan?: CorrectionCommandPlan;
  correctionCheck?: CorrectionInstructionCheck;
  correctionQualityBaseline?: string;
  correctionQualityCheck?: CorrectionQualityCheck;
  recolorColorCheck?: import("./recolor-color-check").RecolorColorCheck;
  poseColorCheck?: {
    passed: boolean;
    referenceHex?: string;
    outputHex?: string;
    distance: number;
    issues: string[];
  };
  /** 返回图尺寸/宽高比验收结果。 */
  dimensionCheck?: {
    decision: "accept" | "normalize" | "pad" | "fail";
    actualWidth: number;
    actualHeight: number;
    targetWidth: number;
    targetHeight: number;
    ratioError: number;
    reason?: string;
  };
  qualityIssues?: string[];
  qcStatus?: "PASS" | "NEEDS_REVIEW" | "FAIL";
  errorCode?: "repair_fail" | "quality_fail";
  sharpnessScore?: number;
  inpaint?: InpaintMeta;
  inpaintBoundaryCheck?: InpaintBoundaryCheck;
  timing?: JobTiming;
};
export type JobTiming = {
  queuedMs?: number;
  prepareMs?: number;
  providerWaitMs?: number;
  preprocessMs?: number;
  apiMs?: number;
  downloadMs?: number;
  localMs?: number;
  persistMs?: number;
  qcMs?: number;
  totalMs?: number;
};
export type OperationTiming = {
  queuedMs?: number;
  firstVisibleMs?: number;
  batchTotalMs?: number;
  completedCount?: number;
};
export type InpaintMeta = {
  sourceImageId: string;
  sourceStep: WorkflowType;
  sourceUrl: string;
  maskUrl: string;
  editPrompt: string;
  requiredChanges?: string[];
  editableRegion?: string;
  protectedRegion?: string;
  protectedDetails?: string[];
  forbiddenChanges?: string[];
  acceptanceCriteria?: string[];
  decision?: "pending" | "accepted" | "kept_source";
  mode?: "internal_legacy" | "external_repair";
  externalRepairTaskId?: string;
  externalSource?: ExternalRepairTool;
  annotatedPreviewUrl?: string;
  importedExternalUrl?: string;
  pixelVerification?: ExternalRepairPixelVerification;
};
export type { ExternalRepairTask, ExternalRepairTool, ExternalRepairPixelVerification };
export type { BatchExternalRepairTask };
export type OperationStatus =
  "queued" | "running" | "success" | "failed" | "interrupted";
export type Operation = {
  id: string;
  projectId: string;
  workflow: WorkflowType;
  status: OperationStatus;
  payload: unknown;
  jobIds: string[];
  createdAt: string;
  updatedAt: string;
  error?: string;
  timing?: OperationTiming;
};
export type Store = {
  schemaVersion: number;
  projects: Project[];
  jobs: Job[];
  operations: Operation[];
  poseTemplateGroups: PoseTemplateGroup[];
  externalRepairTasks: ExternalRepairTask[];
  batchExternalRepairTasks?: BatchExternalRepairTask[];
};

const dataDir = runtimeDataDir(),
  file = path.join(dataDir, "store.json"),
  legacyBackup = path.join(dataDir, "store.backup.json"),
  backups = [1, 2, 3].map((index) =>
    path.join(dataDir, `store.backup-${index}.json`),
  );
let queue = Promise.resolve();
const SCHEMA_VERSION = 2;
const normalizeStore = (parsed: Partial<Store>): Store => ({
  schemaVersion: SCHEMA_VERSION,
  projects: parsed.projects || [],
  jobs: parsed.jobs || [],
  operations: parsed.operations || [],
  poseTemplateGroups: parsed.poseTemplateGroups || [],
  externalRepairTasks: parsed.externalRepairTasks || [],
  batchExternalRepairTasks: parsed.batchExternalRepairTasks || [],
});
const defaults = (): Store => ({
  schemaVersion: SCHEMA_VERSION,
  projects: [],
  jobs: [],
  operations: [],
  poseTemplateGroups: [],
  externalRepairTasks: [],
});
const isStore = (value: unknown): value is Store => {
  const item = value as Partial<Store> | null;
  return Boolean(
    item &&
    Array.isArray(item.projects) &&
    Array.isArray(item.jobs) &&
    Array.isArray(item.operations) &&
    Array.isArray(item.poseTemplateGroups),
  );
};
type PersistenceRuntime = typeof globalThis & {
  __workbenchRecoveredBackup?: string;
  __workbenchPersistenceError?: string;
};
const persistenceRuntime = globalThis as PersistenceRuntime;
async function load(): Promise<Store> {
  try {
    const loaded = await readJsonWithBackups(
      file,
      [...backups, legacyBackup],
      isStore,
    );
    if (!loaded) return defaults();
    if (loaded.source !== file) {
      persistenceRuntime.__workbenchRecoveredBackup = path.basename(
        loaded.source,
      );
      await durableWriteJson(file, loaded.value);
    }
    return normalizeStore(loaded.value);
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知数据错误";
    persistenceRuntime.__workbenchPersistenceError = message;
    throw new Error(`项目数据损坏且所有备份均不可用：${message}`);
  }
}
const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
function isTransientWindowsFileLock(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}
async function replaceStoreFile(tmp: string, target: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rename(tmp, target);
      return;
    } catch (error) {
      lastError = error;
      if (!isTransientWindowsFileLock(error) || attempt === 5) throw error;
      // Windows Defender、OneDrive 和文件索引器可能会短暂占用刚写入的 JSON。
      await wait(40 * 2 ** attempt);
    }
  }
  throw lastError;
}
async function persistProjectProcessFiles(store: Store, projectIds?: string[]) {
  const root = runtimeProjectProcessDir();
  const selected = projectIds
    ? store.projects.filter((project) => projectIds.includes(project.id))
    : store.projects;
  for (const project of selected) {
    const directory = path.resolve(root, safeSegment(project.sku));
    if (!directory.startsWith(root + path.sep))
      throw new Error("非法商品流程目录");
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, "project-process.json"),
      temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const snapshot = {
      schemaVersion: SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      project,
      jobs: store.jobs.filter((job) => job.projectId === project.id),
      operations: store.operations.filter(
        (operation) => operation.projectId === project.id,
      ),
      externalRepairTasks: (store.externalRepairTasks || []).filter(
        (task) => task.projectId === project.id,
      ),
    };
    try {
      await durableWriteJson(temporary, snapshot);
      await replaceStoreFile(temporary, target);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
  }
}
async function rotateBackups() {
  await fs.copyFile(backups[1], backups[2]).catch(() => {});
  await fs.copyFile(backups[0], backups[1]).catch(() => {});
  try {
    const current = await readValidJson(file, isStore);
    await durableWriteJson(backups[0], current);
  } catch {}
}
async function mutate<T>(
  fn: (s: Store) => T | Promise<T>,
  affectedProjectIds?: string[] | (() => string[]),
) {
  let result!: T;
  // 每次写入各自排队：这一次抛错只让调用它的人看到错误，不能让共享队列永久处于失败状态，
  // 否则之后所有保存（上传、导入、生成回写）都会直接拿到同一个旧错误而不执行。
  // fn 抛错发生在写盘之前，失败的修改不会落盘。
  const run = queue.then(async () => {
    const s = await load();
    result = await fn(s);
    await fs.mkdir(dataDir, { recursive: true });
    await rotateBackups();
    await durableWriteJson(file, s);
    const affected =
      typeof affectedProjectIds === "function"
        ? affectedProjectIds()
        : affectedProjectIds;
    await persistProjectProcessFiles(s, affected);
  });
  queue = run.catch(() => {});
  await run;
  return result;
}
export function persistenceStatus() {
  return {
    recovered: Boolean(
      persistenceRuntime.__workbenchRecoveredBackup ||
      process.env.AI_STUDIO_RECOVERED === "1",
    ),
    backup: persistenceRuntime.__workbenchRecoveredBackup,
    error: persistenceRuntime.__workbenchPersistenceError,
  };
}
const normalize = (p: Project): Project => ({
  ...p,
  assets: p.assets || {},
  profile: p.profile || { reviewStatus: "draft", tags: [], attributes: {} },
  settings: p.settings || {},
  stepStatuses: p.stepStatuses || {
    "1": "ready",
    "2": "not_started",
    "3": "not_started",
    "4": "not_started",
    "5": "not_started",
  },
  dependencyStatus: p.dependencyStatus || "current",
  targetColors: p.targetColors || [],
  poseReferenceInputs: p.poseReferenceInputs || [],
  poseReviewStates: p.poseReviewStates || {},
});
export const listProjects = async () => {
  const s = await load();
  return s.projects
    .map(normalize)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};
// 项目页面地址既接受内部 ID，也接受用户可见的 SKU；这样复制地址或刷新 SKU 路径不会 404。
export const getProject = async (idOrSku: string) => {
  const p = findProjectByRouteKey((await load()).projects, idOrSku);
  return p ? normalize(p) : undefined;
};
export const createProject = (
  v: Pick<Project, "sku" | "productName" | "productType">,
) =>
  mutate((s) => {
    const sku = v.sku.trim();
    if (!sku) throw new Error("SKU 不能为空");
    const normalized = sku.toLocaleLowerCase();
    const duplicate = s.projects.find(
      (x) => x.sku.trim().toLocaleLowerCase() === normalized,
    );
    if (duplicate)
      throw new Error(
        `SKU「${duplicate.sku}」已存在（商品名称：${duplicate.productName || "未命名"}），请换一个货号`,
      );
    const now = new Date().toISOString();
    const p: Project = {
      ...v,
      sku,
      id: crypto.randomUUID(),
      currentStep: 1,
      status: "未开始",
      createdAt: now,
      updatedAt: now,
      assets: {},
      settings: {},
      stepStatuses: {
        "1": "ready",
        "2": "not_started",
        "3": "not_started",
        "4": "not_started",
        "5": "not_started",
      },
      dependencyStatus: "current",
      targetColors: [],
    };
    s.projects.push(p);
    return p;
  });
export const updateProject = (id: string, patch: Partial<Project>) =>
  mutate(
    (s) => {
      const p = s.projects.find((x) => x.id === id);
      if (!p) throw new Error("商品项目不存在");
      Object.assign(p, patch, {
        id: p.id,
        updatedAt: new Date().toISOString(),
      });
      return normalize(p);
    },
    [id],
  );
export const updateProjectWith = (
  id: string,
  updater: (project: Project) => Partial<Project>,
) =>
  mutate(
    (s) => {
      const p = s.projects.find((x) => x.id === id);
      if (!p) throw new Error("商品项目不存在");
      const patch = updater(normalize(p));
      Object.assign(p, patch, {
        id: p.id,
        updatedAt: new Date().toISOString(),
      });
      return normalize(p);
    },
    [id],
  );
/** 替换单张姿势参考，保留已确认图与历史文件，只让该槽位未确认的结果过期。 */
export const updatePoseReferenceSlotWith = (id: string, slot: 1 | 2 | 3, updater: (project: Project) => Partial<Project>) =>
  mutate((store) => {
    const project = store.projects.find(item => item.id === id);
    if (!project) throw new Error("商品项目不存在");
    if (store.operations.some(operation => operation.projectId === id && operation.workflow === "pose" &&
      (operation.status === "queued" || operation.status === "running")))
      throw new Error("当前还有姿势任务在运行或排队，请等任务结束后再替换参考图");
    const patch = updater(normalize(project));
    const confirmed = new Set(project.confirmedPoseImages || []);
    for (const job of store.jobs) {
      if (job.projectId !== id || job.slot !== slot || (job.workflow !== "pose" && job.inpaint?.sourceStep !== "pose")) continue;
      if (["confirmed", "failed", "stale", "interrupted"].includes(job.status) || !job.outputImages.length ||
        job.outputImages.some(image => confirmed.has(image))) continue;
      job.status = "stale";
      job.dependencyStatus = "stale";
    }
    Object.assign(project, patch, { id, updatedAt: new Date().toISOString() });
    return normalize(project);
  }, [id]);
/** 原子开启新轮次：不删除历史任务/图片，旧标签页和活动任务不能跨轮写入。 */
export const startRecolorRound = (id: string) => mutate((store) => {
  const p = store.projects.find(item => item.id === id);
  if (!p) throw new Error("商品项目不存在");
  if (store.operations.some(o => o.projectId === id && o.workflow === "recolor" && ["queued", "running"].includes(o.status)))
    throw new Error("当前还有复色任务在运行或排队，请等本轮结束后再开启新一轮");
  const round: RecolorRound = { id: crypto.randomUUID(), number: (p.recolorRound?.number || 0) + 1, startedAt: new Date().toISOString() };
  p.recolorRound = round;
  p.targetColors = (p.targetColors || []).map(color => resetColorForRecolorRound(color, round));
  p.confirmedRecolorImages = [];
  p.currentStep = 4;
  p.settings = { ...p.settings, recolor: p.settings.recolor ? { ...p.settings.recolor, mode: "fast", colorsLocked: false } : undefined };
  p.stepStatuses = { ...p.stepStatuses, "4": "ready", "5": "not_started" };
  p.status = "新一轮复色待确认";
  p.updatedAt = round.startedAt;
  return normalize(p);
}, [id]);
export const clearWorkflowResultRecords = (
  id:string,
  workflow:WorkflowType,
  patch:Partial<Project>,
) => mutate((s)=>{
  const project=s.projects.find(item=>item.id===id);
  if(!project)throw new Error("商品项目不存在");
  Object.assign(project,patch,{id:project.id,updatedAt:new Date().toISOString()});
  s.jobs=s.jobs.filter(job=>!(job.projectId===id&&job.workflow===workflow));
  s.operations=s.operations.filter(operation=>!(operation.projectId===id&&operation.workflow===workflow));
  return normalize(project);
},[id]);
export const deleteProject = (id: string) =>
  mutate((s) => {
    s.projects = s.projects.filter((x) => x.id !== id);
    s.jobs = s.jobs.filter((x) => x.projectId !== id);
    s.operations = s.operations.filter((x) => x.projectId !== id);
    s.externalRepairTasks = (s.externalRepairTasks || []).filter(
      (x) => x.projectId !== id,
    );
  });
export const listJobs = async (filters?: {
  sku?: string;
  workflow?: string;
  projectId?: string;
}) => {
  let j = (await load()).jobs;
  if (filters?.sku) j = j.filter((x) => x.sku.includes(filters.sku!));
  if (filters?.workflow) j = j.filter((x) => x.workflow === filters.workflow);
  if (filters?.projectId)
    j = j.filter((x) => x.projectId === filters.projectId);
  return j.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
};
export const addJob = (job: Job) =>
  mutate(
    (s) => {
      s.jobs.push(job);
      return job;
    },
    [job.projectId],
  );
/**
 * 生成过程中不断更新任务进度。用户在这期间暂停并清空了错误内容时，任务记录已经不存在，
 * 这类进度更新直接忽略（返回 undefined），不再抛错，也不会再产生未处理的异常。
 */
export const patchJob = (id: string, patch: Partial<Job>) => {
  let projectId = "";
  return mutate(
    (s) => {
      const j = s.jobs.find((x) => x.id === id);
      if (!j) return undefined;
      projectId = j.projectId;
      Object.assign(j, patch, { id: j.id });
      return j;
    },
    () => (projectId ? [projectId] : []),
  );
};
export const getJob = async (id: string) =>
  (await load()).jobs.find((x) => x.id === id);
export const deleteWorkflowRecords = (
  projectId: string,
  workflow: WorkflowType,
) =>
  mutate((s) => {
    const jobIds = new Set(
      s.jobs
        .filter(
          (job) => job.projectId === projectId && job.workflow === workflow,
        )
        .map((job) => job.id),
    );
    s.jobs = s.jobs.filter((job) => !jobIds.has(job.id));
    s.operations = s.operations.filter(
      (operation) =>
        !(operation.projectId === projectId && operation.workflow === workflow),
    );
    return jobIds.size;
  });
export const markInterruptedJobs = () =>
  mutate((s) => {
    repairCompletedStuckJobs(s.jobs);
    const count = interruptJobs(s.jobs);
    if (count)
      persistenceRuntime.__workbenchRecoveredBackup =
        persistenceRuntime.__workbenchRecoveredBackup || "unfinished-tasks";
    return count;
  });
export const addOperation = (operation: Operation) =>
  mutate(
    (s) => {
      if (operation.workflow === "recolor") {
        const round = s.projects.find(p => p.id === operation.projectId)?.recolorRound;
        if (round && (operation.payload as Record<string,unknown>)?.recolorRoundId !== round.id) throw new Error("复色轮次已变化，旧请求未提交，请刷新后重试");
      }
      s.operations.push(operation);
      return operation;
    },
    [operation.projectId],
  );
/** 生成任务一创建就挂到原始请求上（去重追加），整组结束时的写入只做合并。 */
export const linkJobToOperation = (operationId: string, jobId: string) => {
  let projectId = "";
  return mutate(
    (s) => {
      const operation = s.operations.find((x) => x.id === operationId);
      if (!operation) return false;
      projectId = operation.projectId;
      if (operation.jobIds.includes(jobId)) return false;
      operation.jobIds = [...operation.jobIds, jobId];
      operation.updatedAt = new Date().toISOString();
      return true;
    },
    () => (projectId ? [projectId] : []),
  );
};
export const getOperation = async (id: string) =>
  (await load()).operations.find((x) => x.id === id);
export const patchOperation = (id: string, patch: Partial<Operation>) => {
  let projectId = "";
  return mutate(
    (s) => {
      const operation = s.operations.find((x) => x.id === id);
      if (!operation) return undefined;
      projectId = operation.projectId;
      Object.assign(operation, patch, {
        id: operation.id,
        updatedAt: new Date().toISOString(),
      });
      return operation;
    },
    () => (projectId ? [projectId] : []),
  );
};
export const listOperations = async (projectId?: string) => {
  const operations = (await load()).operations;
  return (
    projectId ? operations.filter((x) => x.projectId === projectId) : operations
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
};
export const markInterruptedOperations = () =>
  mutate((s) => {
    const count = interruptOperations(s.operations);
    if (count)
      persistenceRuntime.__workbenchRecoveredBackup =
        persistenceRuntime.__workbenchRecoveredBackup || "unfinished-tasks";
    return count;
  });
export const reconcileGeneratingProjects = () =>
  mutate((s) => reconcileProjects(s.projects, s.operations));
// 暂停某个项目工作流的生图：把排队中/运行中的操作与未完成任务标记为中断，并对账项目状态。
export const cancelWorkflowGeneration = (
  projectId: string,
  workflow: WorkflowType,
) =>
  mutate((s) => {
    const now = new Date().toISOString();
    let jobs = 0,
      operations = 0;
    for (const op of s.operations)
      if (
        op.projectId === projectId &&
        op.workflow === workflow &&
        (op.status === "queued" || op.status === "running")
      ) {
        op.status = "interrupted";
        op.error = "任务已被用户取消";
        op.updatedAt = now;
        operations++;
      }
    for (const job of s.jobs)
      if (
        job.projectId === projectId &&
        job.workflow === workflow &&
        job.phase &&
        !["success", "failed", "interrupted"].includes(job.phase)
      ) {
        job.phase = "interrupted";
        job.status = "interrupted";
        job.requestStatus = "interrupted";
        job.error = "任务已被用户取消";
        job.errorMessage = "任务已被用户取消";
        job.finishedAt = now;
        jobs++;
      }
    reconcileProjects(s.projects, s.operations, now);
    return { jobs, operations };
  });
// 清空某个项目工作流的错误生图内容：只删除失败/中断的任务，保留成功结果与上传素材。
export const clearWorkflowErrors = (
  projectId: string,
  workflow: WorkflowType,
) =>
  mutate((s) => {
    const ids = s.jobs
      .filter(
        (job) =>
          job.projectId === projectId &&
          job.workflow === workflow &&
          (job.status === "failed" || job.status === "interrupted"),
      )
      .map((job) => job.id);
    s.jobs = s.jobs.filter((job) => !ids.includes(job.id));
    return ids.length;
  });
export const listPoseTemplateGroups = async () =>
  [...(await load()).poseTemplateGroups].sort((a, b) =>
    (b.lastUsedAt || b.updatedAt).localeCompare(a.lastUsedAt || a.updatedAt),
  );
export const getPoseTemplateGroup = async (id: string) =>
  (await load()).poseTemplateGroups.find((group) => group.id === id);
export const addPoseTemplateGroup = (group: PoseTemplateGroup) =>
  mutate((s) => {
    if (s.poseTemplateGroups.some((item) => item.id === group.id))
      throw new Error("姿势模板组已存在");
    s.poseTemplateGroups.push(group);
    return group;
  });
export const patchPoseTemplateGroup = (
  id: string,
  patch: Partial<PoseTemplateGroup>,
) =>
  mutate((s) => {
    const group = s.poseTemplateGroups.find((item) => item.id === id);
    if (!group) throw new Error("姿势模板组不存在");
    Object.assign(group, patch, {
      id: group.id,
      updatedAt: new Date().toISOString(),
    });
    return group;
  });
export const removePoseTemplateGroup = (id: string) =>
  mutate((s) => {
    const group = s.poseTemplateGroups.find((item) => item.id === id);
    if (!group) throw new Error("姿势模板组不存在");
    s.poseTemplateGroups = s.poseTemplateGroups.filter(
      (item) => item.id !== id,
    );
    return group;
  });

export const listExternalRepairTasks = async (filters?: {
  projectId?: string;
  sourceImageId?: string;
  sourceUrl?: string;
  status?: ExternalRepairTask["status"];
}) => {
  let tasks = (await load()).externalRepairTasks || [];
  if (filters?.projectId) {
    tasks = tasks.filter((item) => item.projectId === filters.projectId);
  }
  if (filters?.sourceImageId) {
    tasks = tasks.filter((item) => item.sourceImageId === filters.sourceImageId);
  }
  if (filters?.sourceUrl) {
    tasks = tasks.filter((item) => item.sourceUrl === filters.sourceUrl);
  }
  if (filters?.status) {
    tasks = tasks.filter((item) => item.status === filters.status);
  }
  return [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

export const getExternalRepairTask = async (id: string) =>
  ((await load()).externalRepairTasks || []).find((item) => item.id === id);

export const upsertExternalRepairTask = (task: ExternalRepairTask) =>
  mutate(
    (s) => {
      s.externalRepairTasks = s.externalRepairTasks || [];
      const index = s.externalRepairTasks.findIndex(
        (item) => item.id === task.id,
      );
      if (index >= 0) {
        s.externalRepairTasks[index] = task;
      } else {
        s.externalRepairTasks.push(task);
      }
      return task;
    },
    [task.projectId],
  );

export const patchExternalRepairTask = (
  id: string,
  patch: Partial<ExternalRepairTask>,
) => {
  let projectId = "";
  return mutate(
    (s) => {
      const task = (s.externalRepairTasks || []).find((item) => item.id === id);
      if (!task) return undefined;
      projectId = task.projectId;
      Object.assign(task, patch, {
        id: task.id,
        updatedAt: new Date().toISOString(),
      });
      return task;
    },
    () => (projectId ? [projectId] : []),
  );
};

export const deleteExternalRepairTask = (id: string) => {
  let projectId = "";
  return mutate(
    (s) => {
      const task = (s.externalRepairTasks || []).find((item) => item.id === id);
      if (!task) return false;
      projectId = task.projectId;
      s.externalRepairTasks = (s.externalRepairTasks || []).filter(
        (item) => item.id !== id,
      );
      return true;
    },
    () => (projectId ? [projectId] : []),
  );
};

export const listBatchExternalRepairTasks = async (filter?: {
  projectId?: string;
}) => {
  let tasks = (await load()).batchExternalRepairTasks || [];
  if (filter?.projectId) {
    tasks = tasks.filter((item) => item.projectId === filter.projectId);
  }
  return [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

export const getBatchExternalRepairTask = async (id: string) =>
  ((await load()).batchExternalRepairTasks || []).find((item) => item.id === id);

export const saveBatchExternalRepairTask = (task: BatchExternalRepairTask) =>
  mutate(
    (s) => {
      s.batchExternalRepairTasks = s.batchExternalRepairTasks || [];
      const index = s.batchExternalRepairTasks.findIndex(
        (item) => item.id === task.id,
      );
      if (index >= 0) {
        s.batchExternalRepairTasks[index] = task;
      } else {
        s.batchExternalRepairTasks.push(task);
      }
      return task;
    },
    [task.projectId],
  );

export const patchBatchExternalRepairTask = (
  id: string,
  patch: Partial<BatchExternalRepairTask>,
) => {
  let projectId = "";
  return mutate(
    (s) => {
      const task = (s.batchExternalRepairTasks || []).find((item) => item.id === id);
      if (!task) return undefined;
      projectId = task.projectId;
      Object.assign(task, patch, {
        id: task.id,
        updatedAt: new Date().toISOString(),
      });
      return task;
    },
    () => (projectId ? [projectId] : []),
  );
};

export const deleteBatchExternalRepairTask = (id: string) => {
  let projectId = "";
  return mutate(
    (s) => {
      const task = (s.batchExternalRepairTasks || []).find((item) => item.id === id);
      if (!task) return false;
      projectId = task.projectId;
      s.batchExternalRepairTasks = (s.batchExternalRepairTasks || []).filter(
        (item) => item.id !== id,
      );
      return true;
    },
    () => (projectId ? [projectId] : []),
  );
};
