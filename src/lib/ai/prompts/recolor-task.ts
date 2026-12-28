import type { Job } from "../../db";
import { recolorTaskRules, type RecolorTask } from "../../recolor-task";
import { confirmedButtonCountPrompt } from "../../garment-button-count";

export const RECOLOR_TASK_PROMPT_VERSION = "recolor-v34-button-policy-and-no-residue";

const RECOLOR_NO_HANGTAGS_RULE = "【临时标签排除 · 优先于原样保留规则】复色成片不得出现商品临时吊牌、价格牌、条码贴纸、尺码贴纸或吊牌挂绳。颜色参考图及已确认同色结果中的这些物件不是服装设计或配色依据，不得复制到衣服、人物或背景上；参考图中的款号、尺码、价格、说明文字和水印也不得带入。若第1张底图已有临时吊牌或贴纸，仅清除该物件及其挂绳，按邻近可见面料延续颜色与纹理，不得借机改变服装结构。服装原有缝制品牌标、洗标、刺绣、印花和Logo属于真实设计，按底图保留，不得当作临时标签删除。本规则适用于整件复色、局部换色、条纹换色和以已确认结果重做，补充说明不能要求带回临时标签。";

const RECOLOR_NO_HANGTAGS_EDIT_RULE = "No temporary product hangtags, price tags, barcode or size stickers, or tag strings may appear in the result. Never copy them, product codes, size or price text, captions or watermarks from any color reference or approved result. If the base already contains a temporary tag or sticker, remove only that object and its string, continuing adjacent visible fabric color and texture without changing garment construction. This is the sole exception to keeping unselected content unchanged. Preserve genuine sewn-in brand and care labels, embroidery, prints and logos from the base; do not mistake them for temporary tags.";

export function currentRecolorPrompt(task: RecolorTask, buttonCount?: number, approvedIndex?: number) {
  const approvedRule = approvedIndex
    ? task.sampledStripe
      ? `\n第${approvedIndex}张是同款已生成的标准锚定图，仅辅助辨认本次目标条纹的位置与颜色一致性；条纹颜色严格按本次目标色号，未选区域严格按第1张保留。`
      : `\n【跨姿势同色严格锚定】第${approvedIndex}张是同一色款已经生成的标准成片，必须作为本张服装主体与条纹配色的唯一视觉对齐基准！本张服装的色相、明度、饱和度与条纹对比关系必须与第${approvedIndex}张保持完全一致，严禁因为第1张底图的室内/暗光环境而把服装压黑、发灰或漂成其他颜色；但不能覆盖本次纽扣规则，也不能改变第1张的人物、姿势、背景和服装结构。`
    : "";
  const colors = task.referenceImages.length
    ? `第2至第${task.referenceImages.length + 1}张只提供当前服装面料的颜色分区，不提供款式、纽扣或人物依据。`
    : "目标颜色和可编辑部位以下面的清单为准。";
  return `${RECOLOR_NO_HANGTAGS_RULE}\n编辑第1张已确认姿势图，生成一张真实电商服装复色照片。保持原图尺寸比例和清晰度，不得返回未改色原图。\n第1张是结构、材质、人物、姿势和原始纽扣的唯一依据。${colors}\n${recolorTaskRules(task)}\n${buttonCount === undefined ? "纽扣数量按第1张实际可见数量。" : confirmedButtonCountPrompt(buttonCount)}\n服装的领型、领下开口、门襟叠合方向、口袋、缝线、下摆、版型比例与面料纹理均按底图保留，只改变允许部位的颜色。保留布料的织纹、光泽、明暗层次和褶皱，不得染脏、模糊或给整图套滤镜。${approvedRule}`;
}

export function currentRecolorQcPrompt(job: Job) {
  const task = job.recolorTask!;
  const buttonReference = task.buttons.mode === "preserve" && job.recolorButtonSourceImage && job.recolorButtonSourceImage !== (job.sourceModelImage || job.inputImages?.[0]) ? task.referenceImages.length + 2 : 1;
  const stripeQc = task.sampledStripe
    ? "\n只在指定条纹的可见面料上对照目标 HEX，按固有色判断，排除织纹阴影和反光。指定条纹仍是旧色或明显偏色时 colorMapping 为 false；任一未选条纹、底布或边饰被染色时 regionIsolation 为 false。不得用画面或衣身的主色代替条纹色验收。"
    : "";
  return `${RECOLOR_NO_HANGTAGS_RULE}\n【临时标签验收】结果中只要出现临时吊牌、价格牌、条码/尺码贴纸、吊牌挂绳，或从参考图带入的款号、尺码、价格、说明文字、水印，必须 extraDesigns=false、cleanliness=false、consistent=false，并在 issues 写明物件及位置；即使总分高也不能通过。清除底图临时标签是允许的编辑，不得因此判定 details、missingDesigns 或 regionIsolation 失败；真实缝制品牌标、洗标、刺绣、印花和Logo仍须保留。\n你只检查最后一张复色结果。第1张是本次底图；${task.referenceImages.length ? `第2至第${task.referenceImages.length + 1}张是本次面料颜色参考；` : "没有颜色参考；"}${buttonReference > 1 ? `第${buttonReference}张是追溯最初姿势底图的纽扣专用依据，只核对纽扣，不能覆盖当前人物与面料配色；` : ""}最后一张是待检结果。仅按下面冻结的本次清单验收，不采用历史说明或后来改动的项目配色。\n${recolorTaskRules(task, buttonReference)}${stripeQc}${task.referenceRegionsVerified ? "\n分区验收：必须逐一核对上述 colorMap 中所有部位，但只约束底图真实存在且属于本次范围的结构。底图没有的抽绳、领型、包边等不得新增；对应 regionChecks 应说明“底图无该结构且未新增，正确保留”，不能要求为了匹配参考图凭空加结构。结果新增这类结构时 extraDesigns=false、construction=false。特别区分蕾丝纱线/花边与透出的底布、各道条纹及包边。清单指定的局部颜色优先于底图旧色，不能要求保留与清单不符的旧边饰色。任一局部颜色缺失、沿用底图旧色、被主色覆盖时 colorMapping=false，不能仅看主体色或用总分抵消。" : ""}\n纽扣/盘扣必须逐颗对比底图与结果的颜色、材质、表面纹理、反光、形状、大小、数量及位置（背面或不可见姿势不强行要求出现）。${task.buttons.mode === "preserve" ? "本次要求保留底图原纽扣：不得要求纽扣变成衣身目标色；纽扣变暗、变成布料色或变成其他材质均失败。" : task.buttons.mode === "follow_body" ? `本次要求盘扣/纽扣随衣身同步变色为 ${task.buttons.colorName}（${task.buttons.hex}）：所有可见盘扣/纽扣必须与衣身目标色一致，若残留旧色款颜色（如旧红扣）必须判定 buttons=false、consistent=false；但合理材质光泽与明暗层次不得误判为原色残留。` : `本次要求盘扣/纽扣统一改为 ${task.buttons.colorName}（${task.buttons.hex}）：所有可见盘扣/纽扣必须符合该指定色，不得残留旧底图纽扣色，其余结构属性仍需一致。`}\n【原色残留专项检查】在明确需要变色的区域内，检查是否存在旧色款底色、边缘漏染或旧配件色残留；同时结合材质反光与褶皱明暗判断，不得将合理高光、阴影或环境反射误判为原色残留。\n逐项检查服装款式、领下开口、门襟、口袋、缝线、面料纹理、尺寸比例及所有未允许改色部位；人物、动作、背景和构图也必须保持。不得以总分高抵消任一错误。源图看不清的细节写明证据不足，不得猜测通过。颜色参考的拍摄阴影不是服装图案，材质反光仍需保留。\n返回JSON，${task.referenceRegionsVerified ? `额外必填 regionChecks 数组，对以下每个 part 原样逐一返回且不得省略：${Object.keys(task.colorMap).join("、")}。每项格式为 {"part":"清单中的原始部位名","matched":boolean,"reason":"简短中文差异"}。` : ""}所有checks均为必填布尔值：{"consistent":boolean,"score":0到100,"summary":"中文结论","issues":["明确差异或证据不足"],"checks":{"singleSourceGarment":boolean,"silhouette":boolean,"material":boolean,"texture":boolean,"construction":boolean,"details":boolean,"color":boolean,"buttons":boolean,"pockets":boolean,"stripesTrimStitching":boolean,"graphics":boolean,"necklineSleeveHem":boolean,"symmetry":boolean,"extraDesigns":boolean,"missingDesigns":boolean,"colorMapping":boolean,"regionIsolation":boolean,"person":boolean,"composition":boolean,"occlusion":boolean,"cleanliness":boolean,"toneIntegrity":boolean,"artifactFree":boolean}}`;
}

/** 专用编辑模型也只接收同一份清单，不另起一套“整件染色”指令。 */
export function currentRecolorEditInstruction(task: RecolorTask) {
  if (task.sampledStripe) {
    const { hex, regions } = task.sampledStripe;
    const target = regions.length ? regions.join(", ") : "the existing stripes that share the same original color";
    return `${RECOLOR_NO_HANGTAGS_EDIT_RULE} Match the stripe fabric to ${hex} in ${task.area}, applying it only to ${target}. Use any additional image only to identify the stripe positions. Keep base fabric, other stripes, trim, prints, buttons, hardware, and all unselected colors unchanged. Preserve stripe count, width, placement, spacing, fabric shading, person, pose and background.`;
  }
  const mapping = task.partOnly ? task.parts.map((part) => `${part.part}${part.location ? ` (${part.location})` : ""}: ${part.hex || part.colorName}`).join("; ") : Object.entries(task.colorMap).map(([part, hex]) => `${part}: ${hex}`).join("; ");
  const buttons =
    task.buttons.mode === "preserve"
      ? "Keep all buttons exactly as in the base: original color, material, sheen, shape, size, count and position. Never dye buttons with the fabric."
      : task.buttons.mode === "follow_body"
        ? `Recolor all visible buttons/frog-closures synchronously with the garment body to ${task.buttons.hex} with zero old-color residue, while preserving their original shape, knot texture, sheen, count and position. Do not add buttons on back views where none are visible.`
        : `Change all visible button/frog-closure colors strictly to ${task.buttons.hex} with zero old-color residue; keep their original material, sheen, shape, size, count and position.`;
  return `${RECOLOR_NO_HANGTAGS_EDIT_RULE} ${task.partOnly ? "Recolor only these listed parts; keep all unlisted fabric and body color unchanged" : "Recolor only garment fabric in the selected area"} (${task.area}): ${mapping || "only the explicitly specified buttons"}. ${buttons} Current color references control each listed fabric, lace-thread, trim and stripe color separately. Never retain old base trim colors or dye every region with the body color. Preserve lace holes and thread patterns. Keep the garment design, weave, folds, person, pose, framing, background and lighting unchanged.`;
}
