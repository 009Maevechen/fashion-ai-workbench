import type { PartColorOverride } from "../../db";
import { describePartOverride, partRecolorLabel } from "../../part-recolor";
import { COMMERCIAL_FASHION_CONTEXT_PROMPT } from "./commercial-fashion";
import { GARMENT_NO_PHOTO_LIGHTING_RULE, GARMENT_ONE_TO_ONE_RULE, GARMENT_SCALE_CONSISTENCY_RULE, RECOLOR_COLOR_UNIFORMITY_RULE } from "./garment-one-to-one";
import { PHOTOREAL_QUALITY_PROMPT, QUALITY_SELF_CHECK_PROMPT } from "./image-quality";

/**
 * 局部换色提示词：只改列出的部位颜色，其余部位（包括衣身主体色）全部保持第1张底图。
 * 与整件复色相反，这里不允许把参考图的主体色带进结果。
 */
export function recolorPartPrompt(input: {
  area: string;
  parts: PartColorOverride[];
  hasReferenceImage: boolean;
  extra: string;
}) {
  const { area, parts, hasReferenceImage, extra } = input;
  const list = parts.map((item, index) => `${index + 1}）${describePartOverride(item)}`).join("\n");
  const partNames = [...new Set(parts.map((item) => partRecolorLabel(item.part)))].join("、");
  return `任务：电商服装“局部换色”。只改下列部位的颜色，服装的其余一切保持第1张底图原样。
${COMMERCIAL_FASHION_CONTEXT_PROMPT}

【要改色的部位 · 只有这些】目标服装：${area}。
${list}

【图片职责】
第1张图片：已确认的底图，是人物、姿势、背景、光影、服装款式、版型、结构、面料纹理、垂感和所有未列出部位颜色的唯一基准。
${hasReferenceImage ? "第2张图片：该颜色款的参考图，只用来确认上面列出部位的目标颜色和位置对应关系。参考图里衣身主体、其他部位的颜色、人物、姿势、背景、角度、褶皱和光线都不是依据，必须忽略。" : "没有颜色参考图：目标颜色只按上面列出的颜色名和色号执行。"}

【局部换色 · 最高规则】
1. 只把上面列出的“${partNames}”改成目标颜色。每个部位只在第1张底图中原有的位置、形状、宽度、数量和走向内换色，不得移动、变宽变窄、增加或减少。
2. 没有列出的部位一律保持第1张底图的原颜色，逐像素不变，包括衣身主体色、领口、袖口、下摆、门襟、口袋、拼接、扣子、拉链、五金、印花、车线。即使参考图里这些部位的颜色与底图不同，也不得跟着改。
3. 衣身主体色保持第1张底图原色，不得被参考图的主体色、目标颜色或相近色污染，也不得出现色彩渗透、串色、边缘晕染。
4. 目标颜色按色号执行；底图的自然光影、褶皱明暗和面料质感保持，只改色相与必要的明度，不得抹平纹理、变脏发灰或增加杂色。
5. 同一部位里只有“位置”一栏列出的那几处才改色，其他同类部位保持原色（例如只改第2、4道条纹，其余条纹不变）。
6. 不确定某处是否属于要改色的部位时，保持原色，不要猜测扩大范围。

【绝对锁定】人物身份、脸、发型、肤色、姿势、景别、构图、相机距离、背景、光线、阴影、高光、鞋子、配饰和其他服饰全部保持第1张底图原样，输出画布方向、宽高比和裁切范围不变，不缩放、不扩展、不重新构图。商品上的文字、Logo、图案和五金保持原样。原图中可见的全部服装范围必须完整保留，不得裁掉任何部分。
${GARMENT_ONE_TO_ONE_RULE}
${GARMENT_NO_PHOTO_LIGHTING_RULE}
${RECOLOR_COLOR_UNIFORMITY_RULE}
${GARMENT_SCALE_CONSISTENCY_RULE}
${extra}
补充要求不得削弱上述“只改列出部位、其余全部保持原样”的规则。

【画质不降级】输出的分辨率、锐度、清晰度、噪点水平、皮肤质感和面料纹理都不得低于第1张底图；不得叠加灰雾、脏色、涂抹或杂乱纹理；禁止多宫格、文字和无关新增元素；不得直接返回未改色的原图。
【生成前自检】1）只有列出的部位变了颜色；2）衣身主体色和其他部位与第1张完全一致；3）要改色的部位位置、数量、宽度没变；4）人物、背景、姿势没变；5）画质没有下降。${PHOTOREAL_QUALITY_PROMPT}${QUALITY_SELF_CHECK_PROMPT}`;
}
