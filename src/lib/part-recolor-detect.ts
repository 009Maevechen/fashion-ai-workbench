import "server-only";
import { z } from "zod";
import { resolveProductAnalysisModel } from "./ai/provider-settings";
import { localImage, toDataUrl } from "./ai/storage";
import { requestMultiVisionJson } from "./ai/vision-chat";
import { resizeToJpeg } from "./image-limits";
import type { PartColorOverride } from "./db";
import {
  PART_RECOLOR_KEYS,
  PART_RECOLOR_PARTS,
  normalizePartOverrides,
} from "./part-recolor";

const responseSchema = z.object({
  sameGarment: z.boolean().optional().default(true),
  differences: z.array(z.unknown()).default([]),
  unchanged: z.array(z.string()).optional().default([]),
  notes: z.array(z.string()).optional().default([]),
});

export type PartRecolorDetection = {
  parts: PartColorOverride[];
  unchanged: string[];
  notes: string[];
  sameGarment: boolean;
  model: string;
};

const partList = PART_RECOLOR_KEYS.map((key) => `${key}=${PART_RECOLOR_PARTS[key]}`).join("、");

/**
 * 对比“已确认底图”和“当前颜色款参考图”，找出颜色真正不同的服装部位。
 * 只比较颜色；款式、版型、条纹的位置和数量以底图为准，不在这里判断。
 */
export async function detectPartColorDifferences(input: {
  baseImage: string;
  colorReferenceImage: string;
}): Promise<PartRecolorDetection> {
  const runtime = await resolveProductAnalysisModel();
  const compact = async (url: string) =>
    toDataUrl(await resizeToJpeg(await localImage(url), 1280, 88), "image/jpeg");
  const [base, reference] = await Promise.all([compact(input.baseImage), compact(input.colorReferenceImage)]);
  const raw = await requestMultiVisionJson(
    runtime,
    [base, reference],
    "你是严格的电商服装配色对比专家。只比较两张图里同一件服装各部位的颜色，只记录画面真实可见的事实，不得猜测。",
    `第1张是已确认的底图（基准款），第2张是另一个颜色款的参考图。请逐部位比较这两件服装的颜色，只列出颜色确实不同的部位；颜色相同的部位不要列出，光线、阴影、高光、白平衡造成的明暗差异不算不同。
部位只能使用这些英文键：${partList}。同一部位里不同位置颜色不同时（例如第2、4道条纹），分别写成多条并在 location 里写清位置。参考图斜拍、折叠或被遮挡时，按它对应到底图同名部位判断；看不见的部位不要列出，也不要猜。
如果两张图明显不是同一件服装的款式（版型、结构、条纹数量不同），sameGarment 写 false。
confidence 为 0 到 1：颜色对比清晰、部位明确时 0.85 以上；颜色接近（例如奶白与米白）、部位被遮挡或看不清时 0.7 以下。
只返回 JSON：{"sameGarment":true,"differences":[{"part":"stripe","location":"全部条纹","baseColorName":"黑色","baseHex":"#111111","colorName":"墨绿色","hex":"#1F5D45","confidence":0.9}],"unchanged":["衣身主体","领口","袖口"],"notes":["需要提醒用户的情况"]}`,
  );
  const parsed = responseSchema.parse(raw);
  return {
    parts: normalizePartOverrides(
      parsed.differences.map((item) => ({ ...(item as object), source: "ai" })),
    ),
    unchanged: parsed.unchanged,
    notes: parsed.notes,
    sameGarment: parsed.sameGarment,
    model: runtime.model,
  };
}
