import "server-only";
import sharp from "sharp";
import { MAX_INPUT_PIXELS, resizeToJpeg, rotatedDimensions } from "../image-limits";
import { assessPoseAnatomy } from "../pose-anatomy";
import type { ProviderRuntimeConfig } from "./provider-settings-types";
import { toDataUrl } from "./storage";
import { readLocalImageCached } from "./qc-image-cache";
import { requestMultiVisionJson } from "./vision-chat";

const POSE_QC_EDGE = 1440;

async function poseAnatomyViews(source: Buffer) {
  const { width, height } = await rotatedDimensions(source);
  const top = Math.floor(height / 4);
  // 保留原始左右边和下边，避免放大局部时裁掉向旁迈出的脚。
  const lower = sharp(source, { failOn: "error", animated: false, limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .extract({ left: 0, top, width, height: height - top })
    .resize({ width: POSE_QC_EDGE, height: POSE_QC_EDGE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 94, mozjpeg: true })
    .toBuffer();
  return Promise.all([resizeToJpeg(source, POSE_QC_EDGE, 92), lower]);
}

export async function preparePoseAnatomyImages(reference: Buffer, output: Buffer) {
  const [[referenceFull, referenceLower], [outputFull, outputLower]] = await Promise.all([
    poseAnatomyViews(reference), poseAnatomyViews(output),
  ]);
  return [referenceFull, outputFull, referenceLower, outputLower];
}

export async function checkPoseAnatomy(reference: string, output: string, runtime: ProviderRuntimeConfig, checkScene = false) {
  const [referenceSource, outputSource] = await Promise.all([readLocalImageCached(reference), readLocalImageCached(output)]);
  const images = (await preparePoseAnatomyImages(referenceSource, outputSource)).map(image => toDataUrl(image, "image/jpeg"));
  const sceneInstruction = checkScene
    ? "\n用第1、2张完整构图独立检查 scene 和 framing。scene 比较室内外、墙面地面、主要门窗或器械的位置、空间透视、光照方向，以及参与动作的手机、杯子、手提包、支撑物等；服装、人物和品牌文字差异不属于场景变化。framing 比较人物的大小位置、可见身体范围和裁到哪个身体部位。每项用 reference、result 分别写出两张图实际可见的证据，verdict 仅选 matched、different 或 unclear。足部超出原构图时，feet 填 out_of_frame，footHeight 填 not_comparable。"
    : "";
  const raw = await requestMultiVisionJson(runtime, images,
    `第1张是目标参考原构图，第2张是生成结果原构图。第3张是第1张的下部放大，第4张是第2张的下部放大，两个局部都不是独立姿势。画外裁切、机位俯仰透视和上半身以原构图为准，膝腿脚用原构图与对应局部独立读完再比较。人体动作只根据关节、朝向、抬臂方向、持物与接触点判断。${checkScene ? "机位透视、取景与场景分别验收，全部基于第1和第2张。" : "只验收可见的人体姿势、机位俯仰透视与画外裁切，忽略服装和背景。"}只返回JSON。`,
    `先各自沿两根大腿轴线追踪膝盖、小腿到两只脚，记录可见落点、前后遮挡和相对顺序。从观看图片者的视角描述画面左右，画面左是靠图片左边，画面右是靠图片右边，与人物自身左右无关。腿轴在画面中相交、或从髋/大腿到膝/踝清楚交换了画面左右顺序，必须判 crossed；一腿斜跨遮住另一腿并能从两腿轮廓确认交叉，也判 crossed。即使同时有一脚向前，也优先判 crossed。腿轴未交叉且左右顺序未交换，只是一脚明确前移或前后错开才判 staggered；两腿方向相近、脚落点并排且无明显前后错开才是 parallel。不要仅凭裤缝或裤脚轮廓重叠判交叉。只有膝屈抬脚、离地且不只是自然迈步时才选 raised。腿确实全部在原构图外才选 out_of_frame；被遮挡且没有足够线索时填 unclear。参考和成片分别独立填写。
footHeight 只比鞋底或脚掌落点在图片里的纵向坐标。若靠图片左边那只脚更接近图片下边，填 screen_left_lower；若靠图片右边那只脚更接近图片下边，填 screen_right_lower。两只脚同高填 roughly_level；落点看不清、无法比较填 not_comparable。画面较低不等于脚更靠镜头，也不等于承担重心。物理上的前脚、后脚和支撑脚仅按可见遮挡、肢体连续性和接地证据描述；证据不足就写不能确定，不要用画面上下推断前后。
head 比较可见头部的转向、俯仰和倾斜（若参考图头部在画外而结果擅自补全完整头脸，head 或 cameraPerspective 必须判 different）；torso 比较朝向、转角、倾斜与骨盆重心；arms 比较两臂抬起/放下/向镜头伸出/出画方向、弯向、手的高度、靠近身体哪侧及持物接触点（参考图已有的出画手臂属于构图，不能误判为缺肢；但参考图抬起/出画的手臂在结果中垂放或扶腰，必须判 different；左右手镜像也必须判 different）；legs 比较两条腿的轴线、交叉、弯膝和遮挡顺序；feet 比较支撑脚、领先脚、鞋底位置和脚尖方向。
cameraPerspective 用第1、2张完整构图独立核验相机机位、透视缩短与画外裁切：比较是高机位俯拍、平视还是低机位仰拍，是否有明显的近大远小透视缩短（如上身显大、双腿缩短、地板倾斜），以及参考图画外的头脸/手臂是否被擅自补全。如果参考图是高机位俯拍/明显透视缩短，结果却变成平视正面站姿，cameraPerspective.verdict 必须填 different！极端俯拍或遮挡导致确实无法判断时填 unclear，不得强行判 matched。
各自指出可见证据。保留站位、重心、动作方向、左右侧、机位透视和接触点时，因体型造成的小幅关节角度或手指自然松紧允许；裁切和道具不能代替动作。任一实际可见动作或机位透视不同，分项须填 different；仅在两图都没有该部位入画时填 out_of_frame，证据不足填 unclear，明确证据相符才填 matched。如果双臂相同但双腿是不同站姿，arms 可以 matched 而 legs 和 feet 必须判不同。
${sceneInstruction}
返回JSON：{"legStance":{"reference":"parallel|staggered|crossed|raised|seated_or_crouched|other|out_of_frame|unclear","result":"同一组选项"},"footHeight":{"reference":"roughly_level|screen_left_lower|screen_right_lower|not_comparable","result":"同一组选项"},"torso":{"reference":"参考可见证据，30字内","result":"结果可见证据，30字内","verdict":"matched|different|out_of_frame|unclear"},"head":同torso结构,"arms":同torso结构,"legs":同torso结构,"feet":同torso结构,"cameraPerspective":{"reference":"参考机位与透视，30字内","result":"结果机位与透视，30字内","verdict":"matched|different|unclear"}${checkScene ? ',"scene":同torso结构,"framing":同torso结构' : ""}}。枚举字段各选择一项。`);
  return assessPoseAnatomy(raw);
}
