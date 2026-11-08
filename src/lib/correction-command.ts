import { correctionActionsFromRequest, correctionActionsInstructions, correctionOverridePreface } from "./correction-actions";

export type CorrectionCommandPlan = {
  original: string;
  mustChange: string[];
  mustKeep: string[];
  forbiddenChanges: string[];
  referenceSources: string[];
  acceptanceCriteria: string[];
  /** 让用户知道本次规则是否真的经过已配置的文本模型解析，绝不静默降级。 */
  refinement?: {
    source: "model" | "deterministic";
    model?: string;
    reason?: string;
  };
};

const MACHINE_PLAN_MARKER = "【强制命令JSONv2】";
const unique = (items: string[], limit: number) =>
  [
    ...new Set(items.map((item) => item.trim().slice(0, 300)).filter(Boolean)),
  ].slice(0, limit);

const COLOR_WORD =
  "黑|白|灰|红|橙|黄|绿|蓝|紫|棕|咖|卡其|米|奶|杏|驼|藏青|酒红|玫红|粉|金|银";

/**
 * 拦住没有唯一视觉目标的口语命令。此类命令即使被整理成很长的规则，图片
 * 模型也只能自行猜测，因此不能显示成“可以强制执行”。
 */
export function correctionCommandIssue(request: string): string | undefined {
  const value = request.trim();
  if (!value) return "请先填写需要修改的部位和目标效果";
  const uniformGarment = /服装[^，。；;]{0,18}(?:颜色|配色)[^，。；;]{0,12}(?:统一|一致|相同)|(?:其余|其他)[^，。；;]{0,12}(?:不同颜色|异色)[^，。；;]{0,12}(?:统一|一致|相同)/.test(value);
  const asksColorChange = /颜色|色差|不同色|统一色|改色|换色|变色/.test(value);
  const asksUnify = /统一|一致|相同/.test(value);
  const hasExplicitTarget =
    new RegExp(
      `(?:统一|改|换|变|调整)(?:成|为|到)?[^，。；;]{0,12}(?:${COLOR_WORD})色|(?:与|跟|同)[^，。；;]{1,20}(?:一致|相同)|以[^，。；;]{1,20}为准|#[0-9a-fA-F]{6}`,
    ).test(value);
  if (asksColorChange && asksUnify && !hasExplicitTarget && !uniformGarment)
    return "命令缺少目标颜色：请写明哪些部位需要统一，以及统一成什么颜色。例如：“把领口和袖口统一成衣身的酒红色，其余区域不变”。";
  if (/改色|换色|变色|颜色修改|修改颜色/.test(value) && !hasExplicitTarget)
    return "命令缺少目标颜色：请写明需要修改的部位和准确目标颜色（可填写颜色名称或 #RRGGBB 色值）。";
  return undefined;
}

export function normalizeCorrectionCommandPlan(
  plan: CorrectionCommandPlan,
  original = plan.original,
): CorrectionCommandPlan {
  const raw = original.trim().slice(0, 800);
  const uniformGarment = /服装[^，。；;]{0,18}(?:颜色|配色)[^，。；;]{0,12}(?:统一|一致|相同)|(?:其余|其他)[^，。；;]{0,12}(?:不同颜色|异色)[^，。；;]{0,12}(?:统一|一致|相同)/.test(raw);
  const actionInstructions = correctionActionsInstructions(correctionActionsFromRequest(raw));
  const mustChange = unique([
    ...actionInstructions.mustChange,
    ...plan.mustChange,
    ...(uniformGarment
      ? ["将服装全部可染色面料部位统一为当前衣身主体色，包括衣身、领口、袖口、下摆、门襟、布质口袋及口袋盖、布质包边和装饰车线；不得保留任何异色布料色块"]
      : []),
  ], 12);
  const effectiveMustChange = mustChange.length ? mustChange : [raw];
  return {
    original: raw,
    refinement: plan.refinement,
    mustChange: effectiveMustChange,
    mustKeep: unique(
      [
        ...plan.mustKeep.slice(0, 13),
        "未指定区域保持修正前图片不变",
        "保持原图人物身份、姿势、景别、构图和画质不变",
        "连续多次修改始终保持第一次修正前图片的分辨率、锐度、皮肤和面料质感",
      ],
      16,
    ),
    forbiddenChanges: unique(
      [
        ...plan.forbiddenChanges.slice(0, 13),
        ...(uniformGarment
          ? ["不得把原图中的异色口袋盖、异色布质包边或异色装饰布片误当成必须保留的颜色；仅保留纽扣、拉链和金属件自身材质色"]
          : []),
        "不得修改用户未指定区域",
        "不得降低清晰度、皮肤质感或服装面料细节",
        "不得整张重绘、反复压缩、过度降噪、磨皮或锐化",
      ],
      16,
    ),
    referenceSources: unique(
      [...plan.referenceSources, "修正前图片", "用户原始咒语"],
      8,
    ),
    acceptanceCriteria: unique(
      [
        ...actionInstructions.acceptance,
        ...(plan.acceptanceCriteria.length
          ? plan.acceptanceCriteria.slice(0, 13)
          : effectiveMustChange.slice(0, 13).map(
              (item) => `必须肉眼可见且精确完成：${item}`,
            )),
        "未指定区域必须与修正前图片一致",
        "输出分辨率不得低于第一次修正前图片，清晰度和细节解析力不得明显下降",
        "人物皮肤必须保持细腻、自然、真实，不得出现塑料感、脏感、噪点或涂抹感",
        ...(uniformGarment
          ? ["服装所有可染色面料区域必须肉眼呈现同一主体色；领口、袖口、下摆、门襟、布质口袋盖、布质包边或装饰车线出现对比色即为失败"]
          : []),
      ],
      16,
    ),
  };
}

export function deterministicCorrectionCommandPlan(
  request: string,
): CorrectionCommandPlan {
  const original = request.trim().slice(0, 800);
  const clauses = unique(
    original.split(/[；;。！？!?，,\n]+/).map((item) => item.trim()),
    24,
  );
  const keepPattern =
    /保持|保留|维持|锁定|原样|不变|不能改变|不得改变|不要改变|禁止改变/;
  const forbidPattern =
    /禁止|不得|不能|不要|不允许|切勿|其余|其他|只改|仅修改|除此之外/;
  const changePattern =
    /必须|一定|务必|改成|改为|变成|换成|修改|调整|增加|添加|去掉|移除|删除|减少|恢复|变宽|变窄|变长|变短|替换/;
  const referencePattern = /参考|按照|依照|根据|以.+为准|来自/;
  const mustKeep = clauses.filter((item) => keepPattern.test(item));
  const forbiddenChanges = clauses.filter((item) => forbidPattern.test(item));
  const mustChange = clauses.filter(
    (item) => changePattern.test(item) && !keepPattern.test(item),
  );
  const references = clauses.filter((item) => referencePattern.test(item));
  const effectiveChanges = mustChange.length ? mustChange : [original];
  const acceptanceCriteria = effectiveChanges.flatMap((item) => {
    const criteria = [`必须肉眼可见且精确完成：${item}`];
    if (
      /[0-9一二三四五六七八九十两]+\s*(个|颗|枚|条|道|排|处|只|件)/.test(item)
    )
      criteria.push(`数量必须精确一致，不得多、少、漏或重复：${item}`);
    if (
      /黑|白|灰|红|橙|黄|绿|蓝|紫|棕|咖|卡其|米|奶|杏|驼|藏青|颜色|色/.test(
        item,
      )
    )
      criteria.push(`指定部位的颜色必须准确命中：${item}`);
    return criteria;
  });
  for (const item of mustKeep) {
    acceptanceCriteria.push(`必须保持且不得发生变化：${item}`);
    if (
      /黑|白|灰|红|橙|黄|绿|蓝|紫|棕|咖|卡其|米|奶|杏|驼|藏青|颜色|色/.test(
        item,
      )
    )
      acceptanceCriteria.push(`指定保留部位的颜色必须与修正前一致：${item}`);
  }
  return normalizeCorrectionCommandPlan({
    original,
    mustChange: effectiveChanges,
    mustKeep,
    forbiddenChanges,
    referenceSources: references,
    acceptanceCriteria,
  });
}

export function correctionCommandText(plan: CorrectionCommandPlan) {
  const normalized = normalizeCorrectionCommandPlan(plan);
  const line = (title: string, items: string[]) =>
    `${title}：${items.length ? items.join("；") : "无额外要求"}`;
  return [
    correctionOverridePreface(correctionActionsFromRequest(normalized.original)),
    "【最高优先级：用户强制命令】",
    `用户原始咒语（不得删改或弱化）：${normalized.original}`,
    line("必须修改项", normalized.mustChange),
    line("必须保留项", normalized.mustKeep),
    line("禁止修改项", normalized.forbiddenChanges),
    line("参考来源", normalized.referenceSources),
    line("验收条件", normalized.acceptanceCriteria),
    "执行顺序：先锁定必须保留项和禁止修改区，再逐项执行必须修改项，最后逐条按验收条件自检。不得用近似结果代替明确数量、颜色、部位、形状或增删要求。",
    "执行优先级：用户强制命令 > 用户人工确认规则 > 产品图真实细节 > 系统自动建议 > 默认Prompt。未指定区域默认保持修正前图片不变。必须修改项未真实命中，或必须保留/禁止修改项被破坏，结果即为失败。",
    "【无损画质继承】第一次执行咒语前的图片是整个连续修改链的永久画质基线。每次只编辑指定部位及必要过渡像素，禁止整图重绘或重新编码式劣化；输出分辨率不得降低，锐度、噪点水平、真实皮肤毛孔与光泽、服装面料纹理和边缘细节不得弱于该基线。若不能同时完成修改并保持画质，必须判定失败，不得输出低清结果冒充成功。",
    `${MACHINE_PLAN_MARKER}${JSON.stringify(normalized)}`,
  ].join("\n");
}

export function correctionPlanFromText(
  text: string,
): CorrectionCommandPlan | undefined {
  if (!text.includes("【最高优先级：用户强制命令】")) return undefined;
  const markerIndex = text.lastIndexOf(MACHINE_PLAN_MARKER);
  if (markerIndex >= 0) {
    const encoded = text
      .slice(markerIndex + MACHINE_PLAN_MARKER.length)
      .split("\n", 1)[0]
      ?.trim();
    if (encoded)
      try {
        return normalizeCorrectionCommandPlan(
          JSON.parse(encoded) as CorrectionCommandPlan,
        );
      } catch {
        /* 兼容旧任务中的人类可读格式 */
      }
  }
  const value = (label: string) =>
    text.match(new RegExp(`${label}：([^\\n]+)`))?.[1]?.trim() || "";
  const items = (label: string) => {
    const content = value(label);
    return !content || content === "无额外要求"
      ? []
      : content
          .split("；")
          .map((item) => item.trim())
          .filter(Boolean);
  };
  const original = value("用户原始咒语（不得删改或弱化）");
  if (!original) return undefined;
  return normalizeCorrectionCommandPlan({
    original,
    mustChange: items("必须修改项"),
    mustKeep: items("必须保留项"),
    forbiddenChanges: items("禁止修改项"),
    referenceSources: items("参考来源"),
    acceptanceCriteria: items("验收条件"),
  });
}
