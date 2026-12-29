import "server-only";
import crypto from "node:crypto";
import type { PoseReferenceAnalysis } from "@/lib/db";
import { resolveProductAnalysisModel } from "./provider-settings";
import { localImage, toDataUrl } from "./storage";
import { requestMultiVisionJson } from "./vision-chat";
import { resizeToJpeg, rotateAndExtract, rotatedDimensions } from "../image-limits";
import { POSE_ANALYSIS_VERSION } from "../pose-analysis-version";
import { runPoseAnalysisBatch } from "../pose-analysis-batch";
import { parsePoseReferenceResult, POSE_REFERENCE_JSON_FORMAT } from "./pose-reference-result";

/** 细节图保留整幅横向像素，只裁上下；同一组视图共享画面左右。 */
export async function preparePoseReferenceViews(input: Buffer) {
  const full = await resizeToJpeg(input, 1280, 86);
  const { width, height } = await rotatedDimensions(full);
  const lowerTop = Math.floor(height * 0.32);
  const [upper, lower] = await Promise.all([
    rotateAndExtract(full, { left: 0, top: 0, width, height: Math.ceil(height * 0.64) }, 86),
    rotateAndExtract(full, { left: 0, top: lowerTop, width, height: height - lowerTop }, 86),
  ]);
  return [full, upper, lower] as const;
}

async function imageSha256(url: string): Promise<string | undefined> {
  try {
    return crypto.createHash("sha256").update(await localImage(url)).digest("hex");
  } catch {
    return undefined;
  }
}

export async function analyzePoseReferences(
  images: string[],
  options: {
    previous?: PoseReferenceAnalysis[];
    onProgress?: (analyses: PoseReferenceAnalysis[]) => Promise<void>;
  } = {},
): Promise<PoseReferenceAnalysis[]> {
  if (images.length !== 3 || images.some((image) => !image))
    throw new Error("请先准备完整的3张姿势参考图");
  const runtime = await resolveProductAnalysisModel();
  const imageHashes = await Promise.all(images.map((img) => imageSha256(img)));
  const enrichedPrevious = options.previous
    ? await Promise.all(
        options.previous.map(async (item) =>
          item.referenceImageHash
            ? item
            : { ...item, referenceImageHash: await imageSha256(item.referenceImage) },
        ),
      )
    : undefined;
  return runPoseAnalysisBatch(images, async (referenceImage, index) => {
    const views = await preparePoseReferenceViews(await localImage(referenceImage));
    const raw = await requestMultiVisionJson(
      runtime,
      views.map(view => toDataUrl(view, "image/jpeg")),
      "你是专业电商人像姿势与构图分析师。只分析人物姿势、镜头景别和画面构图，不描述或复制参考图中的服装款式、人物身份和文字。",
      `分析姿势槽${index + 1}。下面三张是同一张参考照片的三个视图。第1张是完整画面，唯一用于判断景别、原图裁切、机位和身体朝向；第2张是原图上部全宽裁切，检查手、手腕、肘部及接触；第3张是原图下部全宽裁切，检查两腿从髋到脚的路径和落点。两张裁切都保留原图左右方向、没有镜像。所有“画面左／右”都是看图者眼中的左／右，始终用这个坐标，禁止根据人物朝向、镜头或自拍假设翻转或改称人物自身左右。
先在第3张找两只可见鞋或脚的实际落点：分别记录相对画面中心的左／右、画面较高／较低，以及相对另一脚的前／后关系。接着从两侧髋沿各自腿轮廓，经膝、踝一直追到鞋；重叠时写哪条腿挡住另一条和交叠高度，遮挡使路径不清时写不确定。若一条腿从画面右侧髋起、跨到画面左侧而且在另一腿前方，即使两个膝盖看似接近，也不能写成同侧分开或普通错步；反向交叉同理。区分前后错步、投影交叉、真实遮挡和步幅，按照这张照片的可见证据判断，不套用例子。脚跟、脚尖和重心只记录能核实的接地、抬起或支撑；看不清就注明，不能凭脚更靠镜头推断承重。两脚位置检查完，先填 limbPlacement 的“双腿关系”和两个腿分项，再检查手臂，最后总结 poseDescription。
“画面左起腿／右起腿”标签按原图髋部的左右起点分项，不按鞋在画面哪边分项。同理，“画面左起臂／右起臂”按可见肩、上臂起点分项，不按手或杯所在侧分项；若起点被裁掉就注明，以可见上臂轨迹记录，不猜人体自身左右。第2张先记录杯、包或其他接触物在原图画面哪一侧，再追对应手腕、前臂、肘与肩。分开写手的画面左右、抬起高度和具体握／扶／拉／插的接触位置；道具只作为该动作的证据。四肢画外或完全遮挡须逐项写不可见。
裁切边界必须只写画面里真实看到的：先判断头顶、脸、手臂末端、脚是否在画面内，再写“画面上边缘落在人物的哪个身体部位、下边缘落在哪个身体部位”（例如“上边缘在锁骨，下边缘在双脚下方”）。头顶和双脚都完整可见时才算全身；看不到头或脸时，不得描述头部朝向、视线或下颌，写“头部在画面外”；看不到脚时，不得写“到脚踝完整入画”。如果一侧手臂向镜头抬起并伸出画面边缘，必须明确记录在 outOfFrameParts 与 armStates 中（例如“画面右侧起臂向上向镜头抬起，肘部与手部出画”），绝不得把出画手臂误判为缺肢或脑补成垂放。
机位与透视必须单独核实：判断相机是高机位俯拍（high_angle，例如镜头从人物上方斜向下拍、地板倾斜、上身明显显大而双腿缩短）、平视（eye_level）还是低机位仰拍（low_angle）；同时判断透视缩短程度 perspectiveForeshortening（strong / moderate / minimal / unknown）。看不清或无法确认时填 unknown，绝不编造。
garmentSide 单独判断躯干与骨盆主要展示的朝向：front（胸腹/前腰朝向镜头）、back（后背/臀部/后腰朝向镜头）、side（以侧腰和身体侧面为主）、unknown。按骨盆或躯干可见证据判断，不能仅凭脸、衣服抽绳或单个脚尖判断。orientationEvidence 写证据，不确定就注明。
输出 JSON：shotType 只能是“全身/上半身/下半身”（大半身、俯拍无头全身等构图按画面主体更接近的一项填写，真实裁切写在 framingDescription 与 visibleBodyRange）；poseDescription 在 limbPlacement 写完后概括全身姿势，不能改变证据里的画面左右、交叉和前后关系；framingDescription 第一句必须是“上边缘在……，下边缘在……”，再写镜头距离、高度、俯仰与方向；compositionDescription 写人物位置和留白。不要提取服装外观。
${POSE_REFERENCE_JSON_FORMAT}`,
    );
    return {
      ...parsePoseReferenceResult(raw, { requireScreenPlacement: true }),
      referenceImage,
      ...(imageHashes[index] ? { referenceImageHash: imageHashes[index] } : {}),
      analysisVersion: POSE_ANALYSIS_VERSION,
    };
  }, { ...options, previous: enrichedPrevious, imageHashes, model: runtime.model, providerId: runtime.id });
}
