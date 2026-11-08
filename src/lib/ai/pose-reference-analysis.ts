import "server-only";
import { z } from "zod";
import type { PoseReferenceAnalysis } from "@/lib/db";
import { resolveProductAnalysisModel } from "./provider-settings";
import { localImage, toDataUrl } from "./storage";
import { requestVisionJson } from "./vision-chat";
import { resizeToJpeg } from "../image-limits";
import { POSE_ANALYSIS_VERSION } from "../pose-analysis-version";
import { runPoseAnalysisBatch } from "../pose-analysis-batch";

const shortText = (maximum: number) =>
  z
    .string()
    .min(1)
    .transform((value) => value.trim().slice(0, maximum));
const schema = z.object({
  shotType: z.enum(["全身", "上半身", "下半身"]),
  poseDescription: shortText(400),
  framingDescription: shortText(240),
  compositionDescription: shortText(240),
  orientationEvidence: shortText(240),
  limbPlacement: shortText(400),
  garmentSide: z.enum(["front", "back", "side", "unknown"]).optional().default("unknown"),
});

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
    return runPoseAnalysisBatch(images, async (referenceImage, index) => {
        const input = await localImage(referenceImage),
          normalized = await resizeToJpeg(input, 1024, 82);
        const result = schema.parse(
          await requestVisionJson(
            runtime,
            toDataUrl(normalized, "image/jpeg"),
            "你是专业电商人像姿势与构图分析师。只分析人物姿势、镜头景别和画面构图，不描述或复制参考图中的服装款式、人物身份和文字。必须只返回合法 JSON。",
            `分析第${index + 1}张姿势参考图。精确提取：景别和裁切边界；相机距离、高度、俯仰与左右角度；头部朝向、视线、肩线、躯干、骨盆；左右手臂、手腕、手指、腿、膝、脚的位置和角度；身体重心、转身幅度；人物在画面中的大小、居中位置、四周留白和背景透视。
裁切边界必须只写画面里真实看到的：先判断头顶、脸、脚是否在画面内，再写“画面上边缘落在人物的哪个身体部位、下边缘落在哪个身体部位”（例如“上边缘在下巴，下边缘在小腿中部”）。头顶和双脚都完整可见时才算全身；看不到头或脸时，不得描述头部朝向、视线或下颌，写“头部在画面外”；看不到脚时，不得写“到脚踝完整入画”。
只描述画面里看得见的手、手臂和腿；看不清的写“不可见”，不得猜测。手和衣服或身体有接触时必须写清：是左手还是右手、碰的是哪个部位、是拉起、提着、按住、扶着还是插入，拉起时写大致抬到什么高度（例如“右手捏住裙摆右侧边缘向上提到大腿中部”）；不得把拉起裙摆写成手放在大腿上。
garmentSide 必须先独立判断躯干与骨盆主要展示的朝向：front（胸腹/前腰朝向镜头）、back（后背/臀部/后腰朝向镜头）、side（以侧腰和身体侧面为主）、unknown。不能因为脸不在画面里就默认正面；下半身图要看骨盆、臀部轮廓、膝盖与脚尖朝向，不能仅凭衣服有无抽绳判断。头转向镜头不代表躯干是正面。orientationEvidence 写可见的朝向证据，不确定写明不确定，禁止猜测。
limbPlacement 分别写人物自身左臂、右臂、左腿、右腿的位置与接触点；另标明对应画面左/右。明确哪条腿支撑、哪条腿抬起，膝盖向前抬还是脚跟向后勾、弯曲方向和高度；扶台面、扶后腰、手背对镜头等不可写成泛泛扶腰。左右无法确定时保留画面左右且写明不确定，不得镜像。
输出 JSON：shotType 只能是“全身/上半身/下半身”（大半身、对镜半身等构图按画面主体更接近的一项填写，真实裁切写在 framingDescription）；poseDescription 是可直接用于生图的精确中文姿势咒语；framingDescription 第一句必须是“上边缘在……，下边缘在……”，再写镜头；compositionDescription 是人物位置、留白和构图咒语。不要提取服装外观。`,
          ),
        );
        return {
          ...result,
          referenceImage,
          analysisVersion: POSE_ANALYSIS_VERSION,
          instruction: [
            `朝向：${result.garmentSide}；依据：${result.orientationEvidence}`,
            `四肢与接触点：${result.limbPlacement}`,
            `姿势：${result.poseDescription}`,
            `景别与镜头：${result.framingDescription}`,
            `构图：${result.compositionDescription}`,
          ]
            .join("；")
            .slice(0, 1500),
        };
      }, { ...options, model: runtime.model, providerId: runtime.id });
}
