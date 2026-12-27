import { z } from "zod";
import { parseChineseCount } from "./correction-actions";
import type { Project, ProductDetailAssetKey, ProductType } from "./db";
import { getConfirmedButtonCount, stripButtonCountText } from "./garment-button-count";

export const CONFIRMED_DETAIL_KEYS = ["productFrontImage", "productBackImage", "productSideImage", "buttonCloseupImage", "necklineCloseupImage", "hemCloseupImage", "pocketCloseupImage", "fabricTextureImage", "stitchingCloseupImage", "printCloseupImage", "sleeveCloseupImage", "productDetailImage"] as const satisfies readonly ProductDetailAssetKey[];
export const CONFIRMED_DETAIL_LABELS: Record<(typeof CONFIRMED_DETAIL_KEYS)[number], string> = {
  productFrontImage: "正面图", productBackImage: "背面图", productSideImage: "侧面图", buttonCloseupImage: "纽扣特写",
  necklineCloseupImage: "领口特写", hemCloseupImage: "下摆/裤脚", pocketCloseupImage: "口袋特写", fabricTextureImage: "面料特写",
  stitchingCloseupImage: "车线/拼接", printCloseupImage: "印花/刺绣", sleeveCloseupImage: "袖口特写", productDetailImage: "综合细节",
};
export const CONFIRMED_NECKLINE_STRUCTURE_RULE = "核对领片与下方衣身的连接：按产品图及已选特写保留领下开口的形状、深浅与露出范围，门襟的叠合方向、首颗纽扣位置，以及相连裁片、分割线和缝线的走向。无此结构或被遮挡时，只依据可见证据，不另造开口或线条。";
const text = z.string().trim().max(180).default("");
export const confirmedGarmentInputSchema = z.object({
  productType: z.enum(["上衣", "裤装", "连衣裙", "半身裙", "套装"]),
  mainColor: text, buttonCount: z.number().int().min(0).max(999).optional(),
  neckline: text, sleeve: text, hem: text, pockets: text, construction: text, material: text,
  notes: z.string().trim().max(600).default(""),
  detailKeys: z.array(z.enum(CONFIRMED_DETAIL_KEYS)).max(8).default([]),
});
export type ConfirmedGarmentInput = z.infer<typeof confirmedGarmentInputSchema>;
export type GarmentAiDetails = Partial<Omit<ConfirmedGarmentInput, "detailKeys">>;
export type ConfirmedGarmentAiDraft = {
  revision: number;
  sourceSignature: string;
  detailKeys: ConfirmedGarmentInput["detailKeys"];
  details: GarmentAiDetails;
};
export type ConfirmedGarmentSpec = ConfirmedGarmentInput & {
  version: 1; revision: number; confirmedAt: string; sourceSignature: string;
  origin?: "new_photo";
  primaryView?: "front" | "back" | "side" | "unknown";
  /** 已核对过的素材备注版本；生成仍只读取本份资料，不再叠加原备注。 */
  detailNotesSignature?: string;
};
export const CONFIRMED_GARMENT_FIELDS = [
  ["mainColor", "本次颜色"], ["neckline", "领口"], ["sleeve", "袖型/袖口"], ["hem", "下摆/裤脚"],
  ["pockets", "口袋"], ["construction", "版型与结构"], ["material", "面料与表面工艺"],
] as const;

export function confirmedGarmentSource(project: Pick<Project, "assets">) {
  return project.assets.garmentCropImage || project.assets.garmentEnhancedImage || project.assets.garmentImage;
}
export function confirmedGarmentSourceSignature(project: Pick<Project, "assets">, keys?: readonly string[] | null) {
  const safeKeys = Array.isArray(keys) ? keys : [];
  return JSON.stringify([confirmedGarmentSource(project), ...CONFIRMED_DETAIL_KEYS.filter((key) => safeKeys.includes(key)).map((key) => [key, project.assets[key]])]);
}
export function confirmedGarmentCurrent(project: Pick<Project, "assets" | "confirmedGarmentSpec">) {
  const spec = project.confirmedGarmentSpec;
  return Boolean(spec && spec.sourceSignature === confirmedGarmentSourceSignature(project, spec.detailKeys));
}
export function confirmedGarmentUsesCurrentPhoto(project: Pick<Project, "assets" | "confirmedGarmentSpec">) {
  const source = confirmedGarmentSourceSignature(project, []);
  const previous = project.confirmedGarmentSpec?.sourceSignature;
  return Boolean(previous && (previous === source || previous.startsWith(source.slice(0, -1) + ",")));
}
export function requireConfirmedGarment(project: Pick<Project, "assets" | "confirmedGarmentSpec" | "assetEvidence">): ConfirmedGarmentSpec {
  if (!project.confirmedGarmentSpec) throw new Error("请先到商品资料确认唯一一份服装资料，再开始换装；未提交生图");
  if (!confirmedGarmentCurrent(project)) throw new Error("产品图或已选特写已变化，请重新核对并确认服装资料；未提交生图");
  validateConfirmedGarment(project.confirmedGarmentSpec, project);
  return project.confirmedGarmentSpec;
}

/** 一份事实只输出一次；未知项留空由图片提供证据，不推测尺寸或工艺。 */
export function confirmedGarmentFacts(spec: ConfirmedGarmentInput & Pick<ConfirmedGarmentSpec, "origin">, omitColor = false) {
  const lines = [`服装类型：${spec.productType}`];
  if (spec.buttonCount !== undefined) lines.push(`纽扣总数：${spec.buttonCount}颗（${spec.origin === "new_photo" ? "按新图识别" : "人工确认"}）`);
  for (const [key, label] of CONFIRMED_GARMENT_FIELDS) {
    if (key === "mainColor" && omitColor) continue;
    const value = spec.buttonCount === undefined ? spec[key] : stripButtonCountText(spec[key]);
    if (value) lines.push(`${label}：${value}`);
  }
  const notes = spec.buttonCount === undefined ? spec.notes : stripButtonCountText(spec.notes);
  const alreadyWritten = new Set(CONFIRMED_GARMENT_FIELDS.map(([key]) => spec[key].trim()).filter(Boolean));
  lines.push(...notes.split(/[\n；]+/).map((line) => line.trim()).filter(line => line && !alreadyWritten.has(line)));
  return [...new Set(lines)];
}

export function validateConfirmedGarment(input: unknown, project: Pick<Project, "assets" | "assetEvidence">) {
  const parsed = confirmedGarmentInputSchema.safeParse(input);
  if (!parsed.success) {
    const key = parsed.error.issues[0]?.path[0];
    throw new Error(key === "buttonCount" ? "整件纽扣总数请填0～999之间的整数，看不清可留空" : key === "detailKeys" ? "本次最多选择8张有效特写" : "请检查确认资料：服装类型须有效，每项最多180字，其他说明最多600字");
  }
  const spec = parsed.data;
  if (!confirmedGarmentSource(project)) throw new Error("请先保存服装产品图");
  spec.detailKeys = [...new Set(spec.detailKeys)];
  for (const key of spec.detailKeys) {
    if (!project.assets[key]) throw new Error(`已选${CONFIRMED_DETAIL_LABELS[key]}不存在，请刷新素材`);
    const evidence = project.assetEvidence?.[key];
    if (evidence?.source === "ai_crop" && !evidence.confirmed) throw new Error(`${CONFIRMED_DETAIL_LABELS[key]}尚未人工确认，请先核对图片`);
  }
  const descriptions = CONFIRMED_GARMENT_FIELDS.map(([key]) => spec[key]).concat(spec.notes);
  const numeral = "[0-9零一二两三四五六七八九十]+";
  const countPattern = new RegExp(`(${numeral})\\s*[颗粒枚个]\\s*(?:纽扣|钮扣|扣子)|(?:纽扣|钮扣|扣子|排扣)[^0-9零一二两三四五六七八九十，,；;。\\n]{0,8}(${numeral})\\s*(?:[颗粒枚个]|$)`, "g");
  for (const line of descriptions.flatMap(value => value.split(/[；;。\n，,]/))) {
    const counts = [...line.matchAll(countPattern)].map(match => parseChineseCount(match[1] || match[2]));
    if (!counts.length) continue;
    if (spec.buttonCount === undefined) throw new Error("纽扣数量请只填在“整件纽扣总数”一栏，其他说明不要另写一份数量");
    if (counts.some(count => count !== spec.buttonCount)) throw new Error(`确认资料存在冲突：纽扣总数为${spec.buttonCount}颗，文字说明却出现其他数量；请只保留一个总数`);
  }
  return spec;
}

export function confirmGarmentForProject(project: Project, body: { spec: unknown; revision: number; sourceSignature: string; detailNotesSignature?: string }, now = new Date().toISOString()): ConfirmedGarmentSpec {
  if (body.revision !== (project.confirmedGarmentSpec?.revision || 0)) throw new Error("确认资料已在其他页面更新，请刷新后再保存");
  const input = validateConfirmedGarment(body.spec, project);
  const sourceSignature = confirmedGarmentSourceSignature(project, input.detailKeys);
  if (body.sourceSignature !== sourceSignature) throw new Error("编辑期间产品图或特写已更换，请刷新后重新确认");
  if (body.detailNotesSignature !== undefined && body.detailNotesSignature !== confirmedGarmentNotesSignature(project, input.detailKeys)) throw new Error("编辑期间素材说明已变化，请重新补齐并核对后保存");
  return { ...input, version: 1, revision: (project.confirmedGarmentSpec?.revision || 0) + 1, sourceSignature, confirmedAt: now,
    ...(body.detailNotesSignature === undefined ? {} : { detailNotesSignature: body.detailNotesSignature }) };
}

type GarmentTextField = (typeof CONFIRMED_GARMENT_FIELDS)[number][0] | "notes";
export type GarmentNoteConflict = { field: GarmentTextField | "buttonCount"; source: string; text: string; current: string; reason: string };
export type GarmentNoteMerge = { spec: ConfirmedGarmentInput; signature: string; added: number; conflicts: GarmentNoteConflict[] };
type NoteProject = Pick<Project, "assets" | "assetEvidence" | "confirmedGarmentSpec">;

function selectedConfirmedNotes(project: NoteProject, keys: readonly string[]) {
  return CONFIRMED_DETAIL_KEYS.flatMap(key => {
    const evidence = project.assetEvidence?.[key];
    const human = evidence?.source === "manual" || evidence?.source === "manual_crop";
    const confirmed = evidence && !evidence.needsReview && (human ? evidence.confirmed !== false : evidence.source === "ai_crop" && evidence.confirmed === true);
    const note = typeof evidence?.note === "string" ? evidence.note.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim() : "";
    return keys.includes(key) && project.assets[key] && confirmed && note ? [{ key, image: project.assets[key], note }] : [];
  });
}

export function confirmedGarmentNotesSignature(project: NoteProject, keys: readonly string[]) {
  return JSON.stringify(selectedConfirmedNotes(project, keys));
}

function noteIdentity(text: string) {
  return text.replace(/(?:综合细节|纽扣|扣子)[：:]/g, "").replace(/没有口袋|不设口袋/g, "无口袋")
    .replace(/(?:纽扣|扣子)?间距均匀|等间距排列/g, "扣距均匀").replace(/[\s，,。；;：:、]/g, "");
}

function appendNote(existing: string, incoming: string) {
  const parts = existing.split(/[；;\n]+/).map(part => part.trim()).filter(Boolean);
  const next = noteIdentity(incoming);
  if (parts.some(part => noteIdentity(part).includes(next))) return existing;
  const shorter = parts.findIndex(part => next.includes(noteIdentity(part)));
  if (shorter >= 0) parts[shorter] = incoming;
  else parts.push(incoming);
  return parts.join("；");
}

function oppositeNote(field: GarmentTextField, existing: string, incoming: string) {
  const type = (text: string, choices: RegExp[]) => choices.findIndex(choice => choice.test(text));
  const choices: Partial<Record<GarmentTextField, RegExp[]>> = {
    neckline: [/翻领/, /立领/, /圆领/, /[VvＶ]领/, /方领/, /一字领/],
    sleeve: [/无袖/, /短袖/, /长袖/, /七分袖/, /五分袖/],
    hem: [/尖角|尖下摆/, /平直|平下摆/, /圆弧|弧形下摆/],
    pockets: [/(?:无|没有|不设|不带)(?:任何)?口袋/, /(?:有|带|设|[0-9一二两三四五六七八九十]+个).*(?:口袋|贴袋)|贴袋|插袋|暗袋/],
    material: [/哑光|无光泽/, /(?<!无)光泽|亮面/],
  };
  const options = choices[field];
  if (!options || !existing) return false;
  const before = type(existing, options), after = type(incoming, options);
  return before >= 0 && after >= 0 && before !== after;
}

/** 仅把人工核对过、已选中的图片备注整理进同一份待确认资料，不使用旧AI锁/长描述。 */
export function mergeConfirmedGarmentNotes(project: NoteProject, input: ConfirmedGarmentInput, force = false): GarmentNoteMerge {
  const spec = confirmedGarmentInputSchema.parse(input);
  const signature = confirmedGarmentNotesSignature(project, spec.detailKeys);
  const result: GarmentNoteMerge = { spec, signature, added: 0, conflicts: [] };
  if (!force && project.confirmedGarmentSpec?.detailNotesSignature === signature) return result;
  const add = (field: GarmentTextField, text: string, source: string) => {
    if (!text.trim()) return;
    const current = spec[field];
    const merged = appendNote(current, text);
    if (merged === current) return;
    const reason = /疑似|可能|不确定|无法确认|无法判断|估算|猜测/.test(text) ? "说明包含不确定内容，请先核对"
      : oppositeNote(field, current, text) ? "与当前填写内容存在矛盾"
      : merged.length > (field === "notes" ? 600 : 180) ? "合并后超出字数限制，请精简后手动填写" : "";
    if (reason) result.conflicts.push({ field, source, text, current, reason });
    else { spec[field] = merged; result.added++; }
  };
  for (const { key, note } of selectedConfirmedNotes(project, spec.detailKeys)) {
    const source = CONFIRMED_DETAIL_LABELS[key];
    for (let clause of note.split(/[；;。\n，,]+/).map(part => part.trim()).filter(Boolean)) {
      const number = "[0-9零一二两三四五六七八九十]+";
      const counts = [...clause.matchAll(new RegExp(`(${number})\\s*[颗粒枚个][^0-9零一二两三四五六七八九十，,；。]{0,6}(?:纽扣|钮扣|扣子|花形扣|圆扣)|(?:纽扣|钮扣|扣子|排扣)[^0-9零一二两三四五六七八九十，,；。]{0,8}(${number})\\s*[颗粒枚个]`, "g"))];
      if (counts.length) {
        if (spec.buttonCount === undefined || counts.some(match => parseChineseCount(match[1] || match[2]) !== spec.buttonCount) || /局部|框内|裁图|可见/.test(clause)) {
          result.conflicts.push({ field: "buttonCount", source, text: clause, current: spec.buttonCount === undefined ? "未填写" : `${spec.buttonCount}颗`, reason: "备注中的数量需核对整件/局部范围；总数只使用总数栏" });
          continue;
        }
        for (const match of counts) clause = clause.replace(match[0], match[0].replace(new RegExp(`${number}\\s*[颗粒枚个]`), ""));
        if (/^(?:(?:纽扣|钮扣|扣子|总数|数量|一共|总共|共|为|有|是)|[：:，,\s])*$/.test(clause)) continue;
      }
      const garmentWithSleeve = clause.match(/^(无袖|短袖|长袖)(马甲|上衣|衬衫|连衣裙)$/);
      if (garmentWithSleeve) {
        add("sleeve", garmentWithSleeve[1], source); add("construction", garmentWithSleeve[2], source); continue;
      }
      // 纽扣特写的“表面光滑”描述扣面，不能转成衣服面料。
      if (key === "buttonCloseupImage" && (!/门襟|左襟|右襟|前襟/.test(clause) || /纽扣|钮扣|扣子|扣面|扣距/.test(clause))) { add("notes", `纽扣：${clause}`, source); continue; }
      const field: GarmentTextField = /分割|裁片|拼接|结构线|前片|后片|门襟|左襟|右襟|前襟|廓形|版型/.test(clause) ? "construction"
        : /领口|领型|翻领|立领|领尖|领片|圆领|[Vv]领/.test(clause) ? "neckline"
        : /下摆|裤脚|脚口/.test(clause) ? "hem"
        : /口袋|贴袋|插袋|暗袋|袋盖/.test(clause) ? "pockets"
        : /袖型|袖口|无袖|长袖|短袖/.test(clause) ? "sleeve"
        : /面料|纹理|织法|光泽|哑光|亮面|垂感|材质/.test(clause) ? "material" : "notes";
      const text = field === "pockets" ? clause.replace(/没有口袋|不设口袋/g, "无口袋")
        : field === "notes" && key === "productDetailImage" ? `综合细节：${clause}` : clause;
      add(field, text, source);
    }
  }
  return result;
}

export function normalizeGarmentAiDetails(details: GarmentAiDetails): GarmentAiDetails {
  const normalized = { ...details };
  for (const key of [...CONFIRMED_GARMENT_FIELDS.map(([field]) => field), "notes"] as const) {
    const text = details[key];
    if (!text) continue;
    normalized[key] = text.split(/[；;，,\n]/).map(part => part
      .replace(/(?:大约|约为|大概|估计|约)?\s*\d+(?:\.\d+)?(?:\s*[-–—~～至]\s*\d+(?:\.\d+)?)?\s*(?:厘米|毫米|英寸|cm|mm|inches?)(?![a-z])/gi, "")
      .trim()).filter(part => part && !/^(左右对称|基本对称|领高|袖长|衣长|裤长|长度|宽度|宽|厚度)(为|约|大约)?[。]?$/u.test(part)).join("；");
    if (key === "material") normalized[key] = normalized[key].replace(/(?:高|微|中等)?弹力|(?:高|微)弹性/g, "");
    if (key === "notes") normalized[key] = normalized[key].replace(/水平色块/g, "横向色块");
  }
  return normalized;
}

export function mergeGarmentAiDetails(draft: ConfirmedGarmentInput, raw: GarmentAiDetails, allowType: boolean) {
  const details = normalizeGarmentAiDetails(raw);
  const patch: GarmentAiDetails = {};
  for (const key of [...CONFIRMED_GARMENT_FIELDS.map(([field]) => field), "notes"] as const) {
    const value = details[key];
    if (!draft[key].trim() && value?.trim()) patch[key] = value;
  }
  if (draft.buttonCount === undefined && details.buttonCount !== undefined) patch.buttonCount = details.buttonCount;
  if (allowType && details.productType && details.productType !== draft.productType) patch.productType = details.productType;
  return patch;
}

export function currentConfirmedGarmentAiDraft(project: Project) {
  const record = project.confirmedGarmentAiDraft;
  return record && record.revision === (project.confirmedGarmentSpec?.revision || 0) &&
    record.sourceSignature === confirmedGarmentSourceSignature(project, record.detailKeys) ? record : undefined;
}

function baseConfirmedGarment(project: Project): ConfirmedGarmentInput {
  if (project.confirmedGarmentSpec) {
    if (confirmedGarmentUsesCurrentPhoto(project)) {
      return confirmedGarmentInputSchema.parse(project.confirmedGarmentSpec);
    }
    return confirmedGarmentInputSchema.parse({ productType: project.productType });
  }
  const attributes = project.profile?.attributes || {};
  const aiType = project.garmentProfile?.primaryCategory;
  const productType = ["上衣", "裤装", "连衣裙", "半身裙", "套装"].includes(aiType || "") ? aiType as ProductType : project.productType;
  const known = (value?: string) => value && !/无法|未知|不确定/.test(value) ? value : "";
  return confirmedGarmentInputSchema.parse({ productType, mainColor: known(attributes.mainColor), buttonCount: getConfirmedButtonCount(project.profile),
    neckline: known(attributes.neckline), sleeve: known(attributes.sleeveType), pockets: known(attributes.pocketDetails),
    detailKeys: CONFIRMED_DETAIL_KEYS.filter((key) => project.assets[key] && (project.assetEvidence?.[key]?.source !== "ai_crop" || project.assetEvidence[key]?.confirmed)).slice(0, 8),
  });
}

export function suggestedConfirmedGarment(project: Project): ConfirmedGarmentInput {
  const base = baseConfirmedGarment(project);
  const recognized = currentConfirmedGarmentAiDraft(project);
  if (!recognized) return base;
  return {
    ...base,
    ...mergeGarmentAiDetails(base, recognized.details,
      !confirmedGarmentUsesCurrentPhoto(project) && !project.garmentProfile?.classificationConfirmed),
    detailKeys: recognized.detailKeys,
  };
}
