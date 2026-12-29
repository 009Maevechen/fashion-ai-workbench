import { z } from "zod";
import { POSE_INSTRUCTION_MAX_LENGTH } from "../pose-analysis-version";

const LIMB_LABELS: Record<string, string> = {
  legrelation: "双腿关系", legrelationship: "双腿关系", 双腿关系: "双腿关系",
  screenleftleg: "画面左起腿", screenrightleg: "画面右起腿", 画面左起腿: "画面左起腿", 画面右起腿: "画面右起腿",
  screenleftarm: "画面左起臂", screenrightarm: "画面右起臂", 画面左起臂: "画面左起臂", 画面右起臂: "画面右起臂",
  leftarm: "左臂", rightarm: "右臂", leftleg: "左腿", rightleg: "右腿",
  lefthand: "左手", righthand: "右手", leftfoot: "左脚", rightfoot: "右脚",
  左臂: "左臂", 左手臂: "左臂", 右臂: "右臂", 右手臂: "右臂",
  左腿: "左腿", 右腿: "右腿", 左手: "左手", 右手: "右手", 左脚: "左脚", 右脚: "右脚",
};
const DETAIL_LABELS: Record<string, string> = {
  position: "位置", placement: "位置", description: "描述", contact: "接触点",
  contactpoint: "接触点", screenside: "画面侧别", imageside: "画面侧别",
  direction: "方向", angle: "角度", height: "高度", action: "动作",
  support: "支撑", supportleg: "支撑腿", supportingleg: "支撑腿",
  notes: "补充说明", visibility: "可见情况",
};
const keyName = (key: string) => key.replace(/[\s_-]/g, "").toLowerCase();
const labelFrom = (labels: Record<string, string>, key: string) => Object.hasOwn(labels, keyName(key)) ? labels[keyName(key)] : undefined;
const screenLimbLabels = ["双腿关系", "画面左起腿", "画面右起腿", "画面左起臂", "画面右起臂"];
const limbOrder = [...screenLimbLabels, "左臂", "右臂", "左腿", "右腿", "左手", "右手", "左脚", "右脚"];
const requiredLimbs = [["左手臂", "左臂", "左手"], ["右手臂", "右臂", "右手"], ["左腿"], ["右腿"]];

function hasLabels(value: string, required: string[][]) {
  const items = value.split(/[；;\n]/).map(item => item.trim());
  return required.every(labels => items.some(item => {
    const label = labels.find(name => item.startsWith(name));
    return label && item.slice(label.length).replace(/^[\s:：.。…]+/, "").length > 0;
  }));
}
const hasScreenLimbDescriptions = (value: string) => hasLabels(value, screenLimbLabels.map(label => [label]));

/** 只整理模型已返回的文字；任一分项无法理解时整项拒绝，不丢弃或猜测姿势。 */
function limbText(value: unknown, depth = 0): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (!value || typeof value !== "object" || depth > 2) return undefined;
  if (Array.isArray(value)) {
    if (!value.length || value.length > 16 || value.some((item) => typeof item !== "string" || !item.trim())) return undefined;
    return value.map((item: string) => item.trim()).join("、");
  }
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 24) return undefined;
  const parts: string[] = [];
  for (const [key, item] of entries) {
    if (!key.trim() || key.length > 80) return undefined;
    const text = limbText(item, depth + 1);
    if (!text) return undefined;
    const label = labelFrom(LIMB_LABELS, key) || labelFrom(DETAIL_LABELS, key) || key.trim();
    // 括号保留嵌套关系，避免接触点或画面左右被误归到另一条肢体。
    parts.push(`${label}：${typeof item === "object" && !Array.isArray(item) ? `（${text}）` : text}`);
  }
  return parts.join("；");
}

export function normalizePoseLimbPlacement(value: unknown): unknown {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entries = Object.entries(value);
  if (!entries.some(([key]) => labelFrom(LIMB_LABELS, key))) return value;
  entries.sort(([a], [b]) => {
    const rank = (key: string) => {
      const index = limbOrder.indexOf(labelFrom(LIMB_LABELS, key) || "");
      return index < 0 ? limbOrder.length : index;
    };
    return rank(a) - rank(b);
  });
  return limbText(Object.fromEntries(entries)) ?? value;
}

const shortText = (maximum: number) => z.string().trim().min(1).transform((value) => value.slice(0, maximum));
const optionalShortText = (maximum: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() ? value.trim().slice(0, maximum) : undefined),
    z.string().optional(),
  );
const optionalStringList = (maxItems: number, maxLen: number) =>
  z.preprocess((value) => {
    if (Array.isArray(value)) {
      return value
        .map((item) => (typeof item === "string" ? item.trim().slice(0, maxLen) : ""))
        .filter(Boolean)
        .slice(0, maxItems);
    }
    if (typeof value === "string" && value.trim()) {
      const normalized = value.trim();
      if (/^(无|没有|none|n\/a)$/i.test(normalized)) return [];
      return normalized
        .split(/[、,，;；\n]+/)
        .map((item) => item.trim().slice(0, maxLen))
        .filter(Boolean)
        .slice(0, maxItems);
    }
    return [];
  }, z.array(z.string()).default([]));

const cameraAngleSchema = z.preprocess((value) => {
  if (typeof value !== "string") return "unknown";
  const raw = value.trim().toLowerCase();
  if (raw === "high_angle" || /俯拍|高机位|高角度|top.?down|overhead/.test(raw)) return "high_angle";
  if (raw === "low_angle" || /仰拍|低机位|低角度|bottom.?up/.test(raw)) return "low_angle";
  if (raw === "eye_level" || /平视|平拍|水平/.test(raw)) return "eye_level";
  return "unknown";
}, z.enum(["high_angle", "eye_level", "low_angle", "unknown"]).default("unknown"));

const foreshorteningSchema = z.preprocess((value) => {
  if (typeof value !== "string") return "unknown";
  const raw = value.trim().toLowerCase();
  if (raw === "strong" || /强|明显|显著|剧烈/.test(raw)) return "strong";
  if (raw === "moderate" || /中|一定|较明显/.test(raw)) return "moderate";
  if (raw === "minimal" || /弱|轻微|无明显|常规|平直/.test(raw)) return "minimal";
  return "unknown";
}, z.enum(["strong", "moderate", "minimal", "unknown"]).default("unknown"));

const armStatesSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  const screenLeft = typeof obj.screenLeft === "string" && obj.screenLeft.trim()
    ? obj.screenLeft.trim().slice(0, 120)
    : typeof obj.screen_left === "string" && obj.screen_left.trim()
      ? obj.screen_left.trim().slice(0, 120)
      : undefined;
  const screenRight = typeof obj.screenRight === "string" && obj.screenRight.trim()
    ? obj.screenRight.trim().slice(0, 120)
    : typeof obj.screen_right === "string" && obj.screen_right.trim()
      ? obj.screen_right.trim().slice(0, 120)
      : undefined;
  if (!screenLeft && !screenRight) return undefined;
  return { ...(screenLeft ? { screenLeft } : {}), ...(screenRight ? { screenRight } : {}) };
}, z.object({ screenLeft: z.string().optional(), screenRight: z.string().optional() }).optional());

const schema = z.object({
  shotType: z.enum(["全身", "上半身", "下半身"]),
  poseDescription: shortText(400),
  framingDescription: shortText(240),
  compositionDescription: shortText(240),
  orientationEvidence: shortText(240),
  // 超长时明确报错，避免裁掉最后一条腿或左右关系后继续生成。
  limbPlacement: z.preprocess(normalizePoseLimbPlacement, z.string().trim().min(1).max(1200).refine(
    value => hasScreenLimbDescriptions(value) || hasLabels(value, requiredLimbs),
    "双腿关系和画面两侧四肢须分项描述；遮挡或画外也要逐项注明",
  )),
  garmentSide: z.enum(["front", "back", "side", "unknown"]).optional().default("unknown"),
  cameraAngle: cameraAngleSchema,
  perspectiveForeshortening: foreshorteningSchema,
  visibleBodyRange: optionalShortText(180),
  outOfFrameParts: optionalStringList(10, 60),
  armStates: armStatesSchema,
  propsAndContacts: optionalStringList(8, 80),
  subjectFrameSummary: optionalShortText(180),
});
const screenSchema = schema.refine(data => hasScreenLimbDescriptions(data.limbPlacement), {
  path: ["limbPlacement"], message: "须按画面起始侧描述双腿关系和各侧肢体",
});

const CAMERA_ANGLE_CN: Record<"high_angle" | "eye_level" | "low_angle" | "unknown", string> = {
  high_angle: "高机位俯拍",
  eye_level: "平视机位",
  low_angle: "低机位仰拍",
  unknown: "机位未知（以图为准）",
};

const FORESHORTENING_CN: Record<"strong" | "moderate" | "minimal" | "unknown", string> = {
  strong: "明显透视缩短",
  moderate: "中等透视缩短",
  minimal: "轻微/常规透视",
  unknown: "透视程度以图为准",
};

export function detectPoseSettingConflicts(
  analysis: {
    shotType?: string;
    cameraAngle?: "high_angle" | "eye_level" | "low_angle" | "unknown";
    perspectiveForeshortening?: "strong" | "moderate" | "minimal" | "unknown";
    visibleBodyRange?: string;
    framingDescription?: string;
    outOfFrameParts?: string[];
  } | undefined,
  settings: { shotType?: string; face?: boolean },
): string[] {
  if (!analysis) return [];
  const conflicts: string[] = [];
  const outText = `${(analysis.outOfFrameParts || []).join("、")} ${analysis.visibleBodyRange || ""} ${analysis.framingDescription || ""}`;
  const headOutOfFrame =
    (analysis.outOfFrameParts || []).some((part) => /头|脸|面部/.test(part)) ||
    /头部在画外|脸部在画外|头顶在画外|裁掉头|未拍到头|锁骨以下|颈部以下|下巴以下/.test(outText);
  const feetOutOfFrame =
    (analysis.outOfFrameParts || []).some((part) => /脚|鞋|踝|小腿下/.test(part)) ||
    /脚在画外|双脚在画外|未拍到脚|膝盖以上|大腿中部|腰部以上/.test(outText);

  if (settings.face && headOutOfFrame) {
    conflicts.push("当前槽位开启了“露脸”，但该参考图头/脸在画外；生成将保留参考图裁切，不擅自补全头脸");
  }
  if (settings.shotType === "全身" && (headOutOfFrame || feetOutOfFrame)) {
    conflicts.push("页面景别为“全身”，但该参考图存在画外裁切（头或脚未完整入画）；将按参考图实际裁切生成，不强行拉远改成全身站姿");
  }
  if (analysis.cameraAngle === "high_angle" && analysis.perspectiveForeshortening === "strong") {
    conflicts.push("该参考图为高机位俯拍且伴随明显透视缩短；建议使用“以姿势参考图为底图直接换装”模式，避免被拉回平视站姿");
  }
  return conflicts;
}

export function parsePoseReferenceResult(value: unknown, options?: { requireScreenPlacement?: boolean }) {
  const result = (options?.requireScreenPlacement ? screenSchema : schema).safeParse(value);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".") || "识别结果"))];
    const hint = fields.includes("limbPlacement")
      ? "limbPlacement（四肢位置）须给出双腿关系、画面左起腿、画面右起腿、画面左起臂、画面右起臂，或逐项标明不可见（整理后不超过1200字）。"
      : "描述字段须为非空文字，景别和朝向须使用约定选项。";
    throw new Error(`姿势识别返回格式不符合要求（${fields.join("、")}）：${result.error.message}。${hint}未自动重试。`);
  }
  const data = result.data;
  const structuredNotes = [
    data.cameraAngle !== "unknown" || data.perspectiveForeshortening !== "unknown"
      ? `机位与透视：${CAMERA_ANGLE_CN[data.cameraAngle]}，${FORESHORTENING_CN[data.perspectiveForeshortening]}`
      : "",
    data.outOfFrameParts.length ? `画外部位：${data.outOfFrameParts.join("、")}` : "",
    data.propsAndContacts.length ? `持物与接触：${data.propsAndContacts.join("、")}` : "",
  ].filter(Boolean);
  const instruction = [
    `四肢与接触点：${data.limbPlacement}`,
    `朝向：${data.garmentSide}；依据：${data.orientationEvidence}`,
    `姿势：${data.poseDescription}`,
    `景别与镜头：${data.framingDescription}`,
    `构图：${data.compositionDescription}`,
    ...structuredNotes,
  ].join("；");
  if (instruction.length > POSE_INSTRUCTION_MAX_LENGTH)
    throw new Error(`姿势识别描述超过${POSE_INSTRUCTION_MAX_LENGTH}字，无法完整保存；未截断姿势信息，未自动重试。`);
  return { ...data, instruction };
}

export const POSE_REFERENCE_JSON_FORMAT = `所有描述字段必须是非空字符串。limbPlacement 先写双腿关系，再写画面左起腿、画面右起腿、画面左起臂、画面右起臂。必须使用这五个标签，分号隔开合并成一段文字，不要返回嵌套对象或数组。每项都要有可见证据或明确的不可见原因。
同时填写结构化机位、透视与画外字段：cameraAngle（仅选 high_angle|eye_level|low_angle|unknown）、perspectiveForeshortening（仅选 strong|moderate|minimal|unknown）、visibleBodyRange（可见身体范围）、outOfFrameParts（画外肢体/部位字符串数组，无则[]）、armStates（{"screenLeft":"...","screenRight":"..."}）、propsAndContacts（持物与接触字符串数组，无则[]）、subjectFrameSummary（人物画面位置与占比）。
JSON 格式示例（仅示范字段和类型，内容必须按当前图片填写，不得照抄）：{"limbPlacement":"双腿关系：按可见交叠、脚位和地面接触填写；画面左起腿：按该侧髋起点追踪至脚；画面右起腿：按该侧髋起点追踪至脚；画面左起臂：按该侧肩上臂追踪至手；画面右起臂：按该侧肩上臂追踪至手","shotType":"全身","poseDescription":"在记录四肢证据后总结姿势","framingDescription":"上边缘在……，下边缘在……；按实际镜头填写","compositionDescription":"按实际构图填写","orientationEvidence":"按可见的躯干与骨盆证据填写","garmentSide":"unknown","cameraAngle":"unknown","perspectiveForeshortening":"unknown","visibleBodyRange":"按实际可见身体范围填写","outOfFrameParts":[],"armStates":{"screenLeft":"按画面左起臂抬举/弯曲/出画状态填写","screenRight":"按画面右起臂抬举/弯曲/出画状态填写"},"propsAndContacts":[],"subjectFrameSummary":"按人物在画面中的位置和占比填写"}`;
