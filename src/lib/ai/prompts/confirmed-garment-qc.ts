import type { Job } from "@/lib/db";
import { CONFIRMED_NECKLINE_STRUCTURE_RULE, confirmedGarmentFacts } from "@/lib/confirmed-garment";

/** 本次生成保存的正式快照；不读取项目当前AI草稿、旧备注或细节锁。 */
export function confirmedGarmentQcPrompt(job: Job) {
  const spec = job.tryonEditTask?.confirmedGarmentSpec;
  if (!spec) throw new Error("本次任务缺少确认资料快照");
  return [
    "图片顺序：第1张为本次产品图，中间为选定的同款局部特写，最后一张为结果。你只验收服装；人物、姿势与画面由另一检查负责。",
    `【本次确认资料 · 第${spec.revision}版】`,
    ...confirmedGarmentFacts(spec),
    CONFIRMED_NECKLINE_STRUCTURE_RULE,
    "领下开口形状或露出范围明显不同，necklineSleeveHem=false；门襟叠合或相连裁片走向不同，construction=false。",
    spec.origin === "new_photo" ? "这份资料来自本次产品图识别；按本次产品图核对可见细节。不得沿用旧图描述，也不能把局部扣子数当成整件总数。" :
      "人工确认事实优先于AI计数；其余可见细节按产品图核对。局部特写补充对应部位，不代表整件总数。不得用旧识别文字或相似款替代图片证据。",
    "只报告有证据的差异，写清产品图是什么、结果是什么。透视、自然褶皱与遮挡不算改款；环境阴影不属于面料纹理。看不清写证据不足，不能猜测通过或编造尺寸、材质。",
    spec.buttonCount === undefined ? "" : "额外报告 observedButtonCount：结果中实际数到的纽扣整数，看不清为null；buttonCountFullyVisible：整条门襟及每颗扣是否清晰完整可见。遮挡时不能断言总数错误或通过。",
    '返回JSON：{"consistent":boolean,"score":0到100,"summary":"中文结论","issues":["有证据的差异或证据不足"],"observedButtonCount":整数或null,"buttonCountFullyVisible":boolean,"checks":{"singleSourceGarment":boolean,"silhouette":boolean,"material":boolean,"texture":boolean,"construction":boolean,"details":boolean,"color":boolean,"buttons":boolean,"pockets":boolean,"stripesTrimStitching":boolean,"graphics":boolean,"necklineSleeveHem":boolean,"symmetry":boolean,"extraDesigns":boolean,"missingDesigns":boolean},"repairTargets":[{"type":"buttons|pockets|stripes|trim|stitching|print|embroidery|paneling|neckline|sleeve|hem|fabric|other","description":"局部错误","boundingBox":{"x":0,"y":0,"width":0.1,"height":0.1},"confidence":0到1}]}。checks必须逐项回答；无对应设计填true，无法辨认时在issues明确说明并降低分数；确定设计错误时consistent=false。',
  ].filter(Boolean).join("\n");
}

export const CONFIRMED_SUBJECT_QC_SYSTEM = "你只检查换装后的人物与画面保真，服装设计由另一项服装一致性检查负责。必须基于可见证据，不得猜测。";
export const CONFIRMED_SUBJECT_QC_PROMPT = `第1张是本次原始模特图，第2张是生成结果。核对人物身份、姿势、景别、构图、相机角度、背景、光线、露脸状态、皮肤质感及肢体/边缘异常。服装轮廓改变及自然遮挡不算人物变化；不要判断扣子、领口、材质或其他服装设计。不清楚时在issues说明。为兼容记录格式，closerToProduct、productPersonLeak、originalGarmentLeak固定为false；不把它们用于服装判断。返回JSON：{"basedOnModel":boolean,"poseMatch":boolean,"shotMatch":boolean,"compositionMatch":boolean,"cameraAngleMatch":boolean,"backgroundMatch":boolean,"lightingMatch":boolean,"faceVisibilityMatch":boolean,"closerToProduct":false,"productPersonLeak":false,"originalGarmentLeak":false,"skinQualityMatch":boolean,"artificialArtifacts":boolean,"score":0到100,"summary":"中文结论","issues":["具体可见问题"]}。人物/姿势/画面严重改变时score低于60；issues最多8条，summary不超过80字。`;

export function confirmedSubjectQcPrompt(job: Job) {
  const scope = job.tryonEditTask?.replacementScope;
  return CONFIRMED_SUBJECT_QC_PROMPT + (scope
    ? `\n本次只替换${scope.target}。请额外核对未选中的衣物：${scope.preserve}这项属于对原模特画面的保护；若被删除、换款或明显改变穿着覆盖范围，basedOnModel=false、score低于60，并说明实际差异。目标商品本身的设计仍由服装检查负责。`
    : "");
}
