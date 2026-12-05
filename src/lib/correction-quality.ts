import { assessImageQuality, type ImageQualityAssessment } from "./image-quality-check";
import sharp from "sharp";

export type CorrectionQualityCheck = {
  passed: boolean;
  baselineWidth: number;
  baselineHeight: number;
  outputWidth: number;
  outputHeight: number;
  baselineSharpness: number;
  outputSharpness: number;
  baselineLuminance?:number;
  outputLuminance?:number;
  baselineContrast?:number;
  outputContrast?:number;
  baselineSaturation?:number;
  outputSaturation?:number;
  issues: string[];
};

export function correctionToneIssues({
  baselineLuminance, outputLuminance, baselineContrast, outputContrast, baselineSaturation, outputSaturation,
}: Pick<CorrectionQualityCheck, "baselineLuminance" | "outputLuminance" | "baselineContrast" | "outputContrast" | "baselineSaturation" | "outputSaturation">) {
  const issues: string[] = [];
  if (baselineLuminance !== undefined && outputLuminance !== undefined && baselineLuminance - outputLuminance > 18 && outputLuminance < baselineLuminance * .82)
    issues.push(`生成结果明显变暗：亮度 ${baselineLuminance.toFixed(1)} → ${outputLuminance.toFixed(1)}`);
  if (baselineContrast !== undefined && outputContrast !== undefined && baselineContrast - outputContrast > 8 && outputContrast < baselineContrast * .72)
    issues.push(`生成结果层次明显下降、存在发灰发闷风险：对比度 ${baselineContrast.toFixed(1)} → ${outputContrast.toFixed(1)}`);
  if (baselineSaturation !== undefined && outputSaturation !== undefined && baselineSaturation > 20 && baselineSaturation - outputSaturation > 8 && outputSaturation < baselineSaturation * .7)
    issues.push(`生成结果色彩活力明显下降、存在灰色污染风险：色彩度 ${baselineSaturation.toFixed(1)} → ${outputSaturation.toFixed(1)}`);
  return issues;
}

export function resolveCorrectionQualityCheck(
  baseline: ImageQualityAssessment,
  output: ImageQualityAssessment,
  allowToneChange = false,
): CorrectionQualityCheck {
  const issues: string[] = [];
  const widthRatio = baseline.width ? output.width / baseline.width : 1;
  const heightRatio = baseline.height ? output.height / baseline.height : 1;
  if (widthRatio < 1 || heightRatio < 1) {
    issues.push(
      `生成结果分辨率下降：${baseline.width}x${baseline.height} → ${output.width}x${output.height}`,
    );
  }
  const minimumSharpness = Math.max(180, baseline.sharpnessScore * 0.85);
  if (baseline.sharpnessScore >= 180 && output.sharpnessScore < minimumSharpness) {
    issues.push(
      `生成结果清晰度明显下降：锐度 ${Math.round(baseline.sharpnessScore)} → ${Math.round(output.sharpnessScore)}`,
    );
  }
  if (output.blurry) issues.push("生成结果存在明显模糊或涂抹感");
  if (output.lowResolution) issues.push("生成结果分辨率不足");
  const tone = {
    baselineLuminance: baseline.meanLuminance,
    outputLuminance: output.meanLuminance,
    baselineContrast: baseline.luminanceContrast,
    outputContrast: output.luminanceContrast,
    baselineSaturation: baseline.meanSaturation,
    outputSaturation: output.meanSaturation,
  };
  if (!allowToneChange) issues.push(...correctionToneIssues(tone));
  return {
    passed: issues.length === 0,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    outputWidth: output.width,
    outputHeight: output.height,
    baselineSharpness: baseline.sharpnessScore,
    outputSharpness: output.sharpnessScore,
    ...tone,
    issues: [...new Set(issues)],
  };
}

export async function checkCorrectionQuality(
  baseline: Buffer,
  output: Buffer,
  recolorMinimum?: { width: number; height: number },
  allowSceneChange = false,
) {
  if (recolorMinimum) {
    const size = await sharp(output).metadata();
    // 仅把验收用底图降到结果尺寸，正式底图不变；禁止把低清结果放大后验收。
    const comparable = await sharp(baseline).rotate().resize({ width: size.width, height: size.height, fit: "inside", withoutEnlargement: true }).toBuffer();
    const [base, result] = await Promise.all([assessImageQuality(comparable, recolorMinimum), assessImageQuality(output, recolorMinimum)]);
    return resolveCorrectionQualityCheck(base, result, true);
  }
  const [baselineQuality, outputQuality] = await Promise.all([
    assessImageQuality(baseline),
    assessImageQuality(output),
  ]);
  return resolveCorrectionQualityCheck(baselineQuality, outputQuality, allowSceneChange);
}
