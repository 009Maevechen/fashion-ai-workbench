import { z } from "zod";

/**
 * 质检模型偶尔会列出超过上限的问题，或在列表里夹一条格式不对的条目。以前整份结果
 * 会因此被丢弃，变成“自动校验不可用”，口袋丢失这类问题就没人发现。现在只保留
 * 合格条目、最多取前 max 条，其余结论照常使用。
 */
export function lenientList<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.preprocess(
    (value) =>
      (Array.isArray(value) ? value : [])
        .filter((entry) => item.safeParse(entry).success)
        .slice(0, max),
    z.array(item).max(max).default([]),
  );
}

/**
 * 网关偶发中断（SYC 499、502/503/504、响应超时）时质检结果拿不到。质检只是一次
 * 文字识别调用、不生成图片，所以允许自动再试一次，并把图片缩小到 768 像素以缩短
 * 模型读图和作答时间；生图调用仍然绝不自动重试。
 */
const TRANSIENT_QC_FAILURE =
  /HTTP (?:499|502|503|504)|响应超过 \d+ 秒|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|terminated|ECONNRESET|socket hang up|网关在返回结果前中断/i;

export function isTransientQcFailure(error: unknown) {
  return TRANSIENT_QC_FAILURE.test(error instanceof Error ? error.message : String(error));
}

