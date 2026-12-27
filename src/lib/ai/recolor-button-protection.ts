import "server-only";
import { createHash } from "node:crypto";
import { resolveQcModel, getProviderRuntime } from "./provider-settings";
import { requestVisionJson } from "./vision-chat";
import { resizeToJpeg, rotateAndExtract, rotatedDimensions } from "../image-limits";
import { toDataUrl } from "./storage";
import { buttonLocationJsonSchema, buttonProtectionMask, validateButtonRegions, type ButtonRegions } from "../recolor-button-regions";
import type { ProviderRuntimeConfig, WorkflowModelSelection } from "./provider-settings-types";

const cache = new Map<string, Promise<ButtonRegions>>();

export async function resolveRecolorButtonModel(selection?: WorkflowModelSelection) {
  return selection ? getProviderRuntime(selection.providerId, selection.model) : resolveQcModel();
}

const locationPrompt = '逐颗沿服装纽扣的实际外轮廓画紧贴的多边形，通常用8至16个点，最多32个点。包含纽扣高光，不包含四周面料、扣眼、缝线、项链或其他配饰。肚脐钉、项链、手链、戒指、蕾丝孔洞、金色装饰带均不是服装纽扣。坐标协议固定为normalized_1000：左上角为(0,0)，右下角为(1000,1000)，x=横向位置/整图宽度*1000，y=纵向位置/整图高度*1000，可以保留小数。不要输出像素坐标或0至1的小数比例，coordinateUnit必须为"normalized_1000"。complete只表示当前画面中实际可见的服装纽扣已全部定位，不代表确认了整件服装隐藏或背面的纽扣总数。若当前可见服装区域清楚且没有纽扣，例如无扣松紧腰裤，返回complete=true、buttons=[]，confidence反映对“当前没有可见服装纽扣”的把握；不得仅因背面或被遮挡区域不可见而判complete=false。若确有可见疑似纽扣但无法辨清或画准其轮廓，返回complete=false，禁止猜选。仅返回JSON：{"coordinateUnit":"normalized_1000","complete":boolean,"confidence":0到1,"reason":"说明可见纽扣或无可见纽扣的判断依据","buttons":[{"polygon":[{"x":100,"y":200},{"x":110,"y":200},{"x":110,"y":210}]}]}';

async function requestButtonRegions(
  input: Buffer,
  runtime: ProviderRuntimeConfig,
  detailPrompt = "",
  canvasFraction = 1,
  allowEdgeClipMinButtons?: number,
) {
  const inputSize = await rotatedDimensions(input);
  const raw = await requestVisionJson(runtime,
    toDataUrl(input, "image/jpeg"),
    "你是服装图片局部定位员。只定位当前图实际可见的服装纽扣，不识别或猜测颜色，不推断被遮挡的纽扣。",
    detailPrompt + locationPrompt,
    buttonLocationJsonSchema);
  let normalizedRaw: unknown = raw;
  // 局部放大图复核时，全图已确认全部可见纽扣数量；若模型已逐颗画出所有可见纽扣且把握足够，
  // 仅因局部裁切边缘切断门襟或扣边而填 complete=false，不应误判为未定位。
  if (allowEdgeClipMinButtons && raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    const reason = typeof record.reason === "string" ? record.reason : "";
    const confidence = typeof record.confidence === "number" ? record.confidence : 0;
    const buttons = Array.isArray(record.buttons) ? record.buttons : [];
    if (
      record.complete === false &&
      confidence >= 0.85 &&
      buttons.length >= allowEdgeClipMinButtons &&
      /边缘|裁切|切断|画幅/.test(reason)
    ) {
      normalizedRaw = { ...record, complete: true, confidence: Math.max(confidence, 0.9) };
    }
  }
  try {
    return validateButtonRegions(normalizedRaw, { coordinateUnit: "normalized_1000", imageSize: inputSize, canvasFraction });
  } catch (error) {
    const assessment = raw && typeof raw === "object" ? raw as Record<string, unknown> : undefined;
    const reason = typeof assessment?.reason === "string" ? assessment.reason.slice(0, 160) : "";
    const detail = [reason, error instanceof Error ? error.message : "纽扣定位返回的数据格式不正确"].filter(Boolean).join("；");
    throw new Error(`未能可靠定位原图纽扣：${detail}`, { cause: error });
  }
}

function buttonDetailCrop(regions: ButtonRegions, size: { width: number; height: number }) {
  const points = regions.buttons.flatMap(button => button.polygon);
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  // 保留门襟上下文和整列纽扣，原始坐标只用于选择局部图，不参与复制像素。
  const left = Math.floor(Math.max(0, Math.min(...xs) - .14) * size.width);
  const top = Math.floor(Math.max(0, Math.min(...ys) - .16) * size.height);
  const right = Math.ceil(Math.min(1, Math.max(...xs) + .14) * size.width);
  const bottom = Math.ceil(Math.min(1, Math.max(...ys) + .14) * size.height);
  return { left, top, width: right - left, height: bottom - top };
}

export async function analyzeRecolorButtons(source: Buffer, runtime: ProviderRuntimeConfig, onLocated?: (regions: ButtonRegions) => Promise<void>): Promise<ButtonRegions> {
  try {
    const input = await resizeToJpeg(source, 2048, 96);
    const regions = await requestButtonRegions(input, runtime);
    await onLocated?.(regions);
    if (!regions.buttons.length) return regions;

    const size = await rotatedDimensions(source);
    try {
      await buttonProtectionMask(source, regions, size.width, size.height);
      return regions;
    } catch {
      // 只有有效定位未通过像素检查时才请求局部识别。接口或格式失败直接报告。
    }
    const crop = buttonDetailCrop(regions, size);
    const detail = await resizeToJpeg(await rotateAndExtract(source, crop), 1600, 96);
    const refined = await requestButtonRegions(detail, runtime,
      "这是从原图裁切的门襟放大图，全图已确认只包含当前这批可见纽扣。按这张局部图的实际可见纽扣逐颗读取，坐标原点和比例仅以本张局部图为准。利用纽扣自身圆形边缘和表面细节，区分白色纽扣、白色面料和竖向缝线。逐颗独立核对，不复制等间距坐标。裁切边缘之外的区域不必考虑，只要当前局部图内可见纽扣均已逐颗定位轮廓，complete 必须为 true，不得仅因画幅边缘切断门襟或扣边而返回 complete=false。\n",
      crop.width * crop.height / (size.width * size.height),
      regions.buttons.length);
    if (refined.buttons.length < regions.buttons.length)
      throw new Error(`局部复核仅定位到 ${refined.buttons.length} 颗纽扣，少于全图识别的 ${regions.buttons.length} 颗，无法确认可见纽扣均已保护`);
    const mapped = validateButtonRegions({ ...refined, buttons: refined.buttons.map(({ polygon }) => ({
      polygon: polygon.map(({ x, y }) => ({ x: (crop.left + x * crop.width) / size.width, y: (crop.top + y * crop.height) / size.height })),
    })) });
    await onLocated?.(mapped);
    await buttonProtectionMask(source, mapped, size.width, size.height);
    return mapped;
  } catch (error) {
    const message = error instanceof Error ? error.message : "纽扣定位失败";
    throw new Error(`${message}；图片生成尚未提交`, { cause: error });
  }
}

/** 同一底图重复换色只定位一次。失败不缓存，也不降级成整图生成。 */
export async function locateRecolorButtons(source: Buffer, context?: { roundId?: string; runtime?: ProviderRuntimeConfig; onLocated?: (regions: ButtonRegions) => Promise<void> }): Promise<ButtonRegions> {
  const runtime = context?.runtime || await resolveQcModel();
  const key = `${context?.roundId || "legacy"}:${runtime.id}:${runtime.model}:${runtime.baseUrl}:${createHash("sha256").update(source).digest("hex")}`;
  const previous = cache.get(key);
  if (previous) { const regions = await previous; await context?.onLocated?.(regions); return regions; }
  const pending = (async () => {
    return analyzeRecolorButtons(source, runtime, context?.onLocated);
  })();
  if (cache.size >= 40) cache.delete(cache.keys().next().value!);
  cache.set(key, pending);
  try { return await pending; } catch (error) { cache.delete(key); throw error; }
}
