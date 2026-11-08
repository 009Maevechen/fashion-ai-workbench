/**
 * 咒语矫正：把口语化的“没有口袋”“只有两个扣子”变成明确、可逐处核对的动作，
 * 并找出提示词里与这条咒语冲突的锁定条款，保证咒语说的每一处都真的落到画面上。
 * 纯函数、不依赖服务端模块，客户端和服务端都可以使用。
 */
import type { GarmentDetailLock, GarmentDetailLockFieldKey } from "./db";

export type CorrectionTopicKey =
  | "pocket" | "button" | "zipper" | "belt" | "stripe" | "trim" | "print" | "drawstring";

type Topic = {
  label: string;
  words: RegExp;
  unit: string;
  /** 左右成对的部位：必须左右都处理，不能只改一边。 */
  paired: boolean;
  countField?: GarmentDetailLockFieldKey;
  /** 这些细节锁字段在“去掉/改数量”后不再成立。 */
  fields: GarmentDetailLockFieldKey[];
  /** 去掉后作为“已确认不存在”写回细节锁的字段（这个提示词约定里不存在就是禁止新增）。 */
  absentFields: GarmentDetailLockFieldKey[];
};

export const CORRECTION_TOPICS: Record<CorrectionTopicKey, Topic> = {
  pocket: { label: "口袋", words: /口袋|袋盖|贴袋|插袋|暗袋|裤袋/, unit: "个", paired: true, countField: "pocketCount", fields: ["pocketCount", "pocketPosition", "pocketShape"], absentFields: ["pocketCount", "pocketPosition", "pocketShape"] },
  button: { label: "纽扣", words: /纽扣|钮扣|扣子|扣位|按扣|排扣|扣(?!合|住|上|好|紧)/, unit: "颗", paired: false, countField: "buttonCount", fields: ["buttonCount", "buttonPosition", "buttonShape", "buttonColor"], absentFields: ["buttonCount", "buttonPosition", "buttonShape", "buttonColor"] },
  zipper: { label: "拉链", words: /拉链|拉头/, unit: "条", paired: false, fields: [], absentFields: [] },
  belt: { label: "腰带", words: /腰带|系带|腰绳/, unit: "条", paired: false, fields: ["waistband"], absentFields: [] },
  stripe: { label: "条纹", words: /条纹|条子|横条|竖条/, unit: "条", paired: false, countField: "stripeCount", fields: ["stripeCount", "stripePosition", "stripes"], absentFields: ["stripeCount", "stripePosition", "stripes"] },
  trim: { label: "包边", words: /包边|滚边|镶边|嵌条/, unit: "条", paired: false, fields: ["trim"], absentFields: ["trim"] },
  print: { label: "印花图案", words: /印花|图案|刺绣|绣花|logo|Logo|LOGO/, unit: "处", paired: false, fields: ["print", "embroidery"], absentFields: ["print", "embroidery"] },
  drawstring: { label: "抽绳", words: /抽绳|绳带/, unit: "条", paired: false, fields: ["drawstring"], absentFields: ["drawstring"] },
};

export type CorrectionAction = {
  topic: CorrectionTopicKey;
  kind: "remove" | "count";
  count?: number;
  /** 命令里提到的原话，用于提示词和验收。 */
  source: string;
};

const NEGATORS = "不要|不能|不得|不许|禁止|别|勿|切勿|无需|不用|不必";
const REMOVE_VERB_CORE = "去掉|去除|拿掉|移除|删除|删掉|取消|消除|抹掉|抹去|拿走|去了";
const EXCESS = /多余|多出|额外|多的|多了|多生成|多加|多一/;
const WORD_NUMBER: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

export function parseChineseCount(value: string): number | undefined {
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  if (text === "十") return 10;
  const tens = text.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (tens) return (tens[1] ? WORD_NUMBER[tens[1]] : 1) * 10 + (tens[2] ? WORD_NUMBER[tens[2]] : 0);
  return text.length === 1 && text in WORD_NUMBER ? WORD_NUMBER[text] : undefined;
}

const clauses = (request: string) =>
  request.split(/[；;。！？!?，,\n]+/).map((item) => item.trim()).filter(Boolean);

/** 保持类的句子（“保持口袋不变”）不是修改动作。 */
const KEEP_CLAUSE = /保持|保留|维持|锁定|原样|不变|不改变|不能改变|不得改变|不要改变|禁止改变|一致|一样/;

const topicEntries = Object.entries(CORRECTION_TOPICS) as [CorrectionTopicKey, Topic][];

export function correctionActionsFromRequest(request: string): CorrectionAction[] {
  const actions: CorrectionAction[] = [];
  const seen = new Set<string>();
  const push = (action: CorrectionAction) => {
    const key = `${action.topic}|${action.kind}|${action.count ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      actions.push(action);
    }
  };
  const parts = clauses(request);
  for (const [clauseIndex, clause] of parts.entries()) {
    // “不要有多余的扣子，只要两个”：数量写在下一句里，数量识别时把下一句接上。
    const withNext = `${clause}${parts[clauseIndex + 1] || ""}`;
    for (const [topic, info] of topicEntries) {
      const word = info.words.exec(clause);
      if (!word) continue;
      const w = word[0];
      const wIndex = word.index;
      // 数量：只有两个扣子 / 扣子改成2颗 / 上衣只有2个扣子
      const number = "[0-9一二两三四五六七八九十]{1,3}";
      const unit = "[个颗粒枚条道处只对排]";
      const countBefore = new RegExp(`(?:只有|仅有|只要|仅|只|一共|总共|共|恰好|刚好|保留|留下|减少到|减到|增加到|增至|改成|改为|变成|换成|调整为|调整成)\\s*(${number})\\s*${unit}?\\s*[^，。；;]{0,6}?(?:${info.words.source})`);
      const countAfter = new RegExp(`(?:${info.words.source})[^，。；;]{0,6}?(?:只有|仅有|只要|只|一共|共|恰好|刚好|改成|改为|变成|换成|减少到|减到|增加到|增至|调整为|调整成)\\s*(${number})\\s*${unit}?`);
      const count = countBefore.exec(clause) || countAfter.exec(clause) || (EXCESS.test(clause) ? countAfter.exec(withNext) : null);
      if (count) {
        const value = parseChineseCount(count[1]);
        if (value !== undefined && !KEEP_CLAUSE.test(clause.replace(count[0], ""))) {
          push(value === 0
            ? { topic, kind: "remove", source: clause }
            : { topic, kind: "count", count: value, source: clause });
          continue;
        }
      }
      // 去掉。先判断这一句是不是“保留”或“不要去掉”：这类句子绝不能当成去掉。
      const wordSource = info.words.source;
      const negatedRemove = new RegExp(`(?:${NEGATORS})\\s*(?:${REMOVE_VERB_CORE})`).test(clause);
      const keepsIt = KEEP_CLAUSE.test(clause) || negatedRemove;
      // 明确的“没有/无/不带”：服装没有口袋、无口袋
      const none = new RegExp(`(?:没有|没|无|不带|不要带|不需要有?|不要有)\\s*[^，。；;]{0,6}?(?:${wordSource})`).test(clause);
      // 去掉类动词在前或在后：去掉口袋 / 口袋去掉
      const removeBefore = new RegExp(`(?:${REMOVE_VERB_CORE})[^，。；;]{0,6}?(?:${wordSource})`).test(clause);
      const removeAfter = new RegExp(`(?:${wordSource})[^，。；;]{0,4}?(?:${REMOVE_VERB_CORE})`).test(clause);
      // “多余的/额外的”只是去掉多出来的，不是整体去掉；数量写在别处时由数量识别负责。
      if (EXCESS.test(clause)) continue;
      if (negatedRemove || (KEEP_CLAUSE.test(clause) && !none)) continue;
      if (none || removeBefore || removeAfter) push({ topic, kind: "remove", source: clause });
      void keepsIt;
      void wIndex;
      void w;
    }
  }
  return actions;
}

const sides = (info: Topic) => (info.paired ? "，左右两侧各自检查并处理，不能只处理一边" : "");

export function correctionActionInstruction(action: CorrectionAction) {
  const info = CORRECTION_TOPICS[action.topic];
  if (action.kind === "remove")
    return `把服装上所有${info.label}彻底去掉${sides(info)}：被去掉的位置用周围面料自然补平，不留任何轮廓线、缝线、袋口线、压线、阴影、凹凸或颜色差，看起来就像这件衣服从来没有做过${info.label}；去掉后画面里不得再出现任何${info.label}`;
  const unit = info.unit;
  return `让服装上的${info.label}恰好是${action.count}${unit}：多出来的要彻底去掉并用周围面料自然补平，不留轮廓和痕迹；数量不够就按现有款式补齐；保留下来的${info.label}位置、大小、间距、颜色和形状保持原样；生成前后各数一遍，最终可见${info.label}必须正好${action.count}${unit}`;
}

export function correctionActionAcceptance(action: CorrectionAction) {
  const info = CORRECTION_TOPICS[action.topic];
  if (action.kind === "remove")
    return `逐处检查（${info.paired ? "左、右两侧，" : ""}正面、侧面和所有位置）：画面里不得残留任何${info.label}或它的轮廓线、缝线、袋口线、阴影；有任何一处残留即不通过，并写明残留位置`;
  return `数一遍最终画面里可见的${info.label}，必须恰好${action.count}${info.unit}，多一${info.unit}或少一${info.unit}都不通过，并写明实际数量与位置`;
}

export function correctionActionsInstructions(actions: CorrectionAction[]) {
  return {
    mustChange: actions.map(correctionActionInstruction),
    acceptance: actions.map(correctionActionAcceptance),
  };
}

/** 提示词最前面的覆盖声明：咒语压过所有与它冲突的锁定条款，并且每一处都要真的改到画面上。 */
export function correctionOverridePreface(actions: CorrectionAction[]) {
  const topics = [...new Set(actions.map((action) => CORRECTION_TOPICS[action.topic].label))];
  const scope = topics.length
    ? `其中涉及的部位（${topics.join("、")}）：提示词后面凡是写着这些部位的数量、位置、形状、“保持不变”“禁止删除/新增”“必须与产品图一致”的条款，在本次一律作废，以咒语为准。`
    : "提示词后面凡是与咒语冲突的锁定条款、保持条款、与产品图一致的条款，在咒语涉及的部位上一律作废，以咒语为准。";
  return `【咒语优先 · 必须在画面中真实改到】本次是用户的修改咒语，优先级高于下面所有锁定细节、产品图一致性和保持不变条款。${scope}咒语里说的每一处都必须肉眼可见地改到画面上，成对的部位（左右、两侧）要逐个处理，不得只改一处，也不得以“保持原样”为由不改；咒语没提到的区域保持不变。`;
}


/**
 * 返回一份为本次咒语调整过的细节锁副本，只用于生成提示词，绝不写回项目。
 * 去掉的部位：对应字段改成“已确认不存在”；改数量的部位：数量改成咒语里的数字，位置类字段不再沿用。
 */
export function lockForCorrection(lock: GarmentDetailLock, actions: CorrectionAction[]): GarmentDetailLock {
  if (!actions.length) return lock;
  const fields = { ...lock.fields } as GarmentDetailLock["fields"];
  let protectedDetails = [...lock.protectedDetails];
  for (const action of actions) {
    const info = CORRECTION_TOPICS[action.topic];
    for (const key of info.fields) {
      const current = fields[key];
      if (!current) continue;
      if (action.kind === "remove") {
        fields[key] = info.absentFields.includes(key)
          ? { ...current, value: "无", confidence: 1, visibility: "not_applicable", sourceRoles: current.sourceRoles }
          : { ...current, visibility: "not_visible" };
      } else if (key === info.countField) {
        fields[key] = { ...current, value: `${action.count}${info.unit}（用户咒语指定）`, confidence: 1, visibility: "visible" };
      } else if (/Position|stripes/.test(key)) {
        fields[key] = { ...current, visibility: "not_visible" };
      }
    }
    protectedDetails = protectedDetails.filter((line) => !lineConflicts(line, action));
  }
  return { ...lock, fields, protectedDetails };
}

const COUNTY = /[0-9一二两三四五六七八九十]|数量|位置|排列|间距|对称|保持|保留|禁止|不得|必须/;

/** 一行文字是否在说被咒语改掉的东西（去掉：提到就作废；改数量：提到数量/位置的才作废）。 */
export function lineConflicts(line: string, action: CorrectionAction) {
  const info = CORRECTION_TOPICS[action.topic];
  if (!info.words.test(line)) return false;
  return action.kind === "remove" ? true : COUNTY.test(line);
}

/** 去掉文字列表里与咒语冲突的条目。 */
export function dropCorrectionConflicts(lines: string[], actions: CorrectionAction[]) {
  if (!actions.length) return lines;
  return lines.filter((line) => !actions.some((action) => lineConflicts(line, action)));
}

/** 把一段由“；”或句号连接的长文本里冲突的句子去掉。 */
export function dropCorrectionConflictSentences(text: string | undefined, actions: CorrectionAction[]) {
  if (!text || !actions.length) return text;
  return text
    .split(/(?<=[。；;])/)
    .filter((sentence) => !actions.some((action) => lineConflicts(sentence, action)))
    .join("");
}
