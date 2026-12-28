import "server-only";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { runtimeDataDir } from "./runtime-paths";
import type { GarmentClassification } from "./garment-classification";

/**
 * 商品识别结果缓存：同一张产品主图（按内容 Hash）识别成功后缓存，
 * 换装/三姿势/复色/QC 复用，避免重复调用视觉模型。
 * 缓存命中必须同时匹配图片内容、识别模型、服务商与规则版本。
 */
export const PRODUCT_ANALYSIS_CACHE_VERSION = 2;

const cacheDir = () => path.join(runtimeDataDir(), "product-analysis-cache");

export type ProductAnalysisCacheKey = {
  recognitionModel?: string;
  recognitionProviderId?: string;
  analysisVersion?: number;
};

export type ProductAnalysisCacheEntry = {
  imageHash: string;
  productType: string;
  attributes: Record<string, string>;
  detailDescription: string;
  protectionItems: string[];
  garmentClassification?: GarmentClassification;
  recognitionModel?: string;
  recognitionProviderId?: string;
  analysisVersion?: number;
  cachedAt: string;
};

export function matchesProductAnalysisCacheKey(
  entry: ProductAnalysisCacheEntry | undefined,
  imageHash: string,
  expected?: ProductAnalysisCacheKey,
): boolean {
  if (!entry || entry.imageHash !== imageHash) return false;
  if (!expected) return true;
  const expectedVersion = expected.analysisVersion ?? PRODUCT_ANALYSIS_CACHE_VERSION;
  if (entry.analysisVersion !== expectedVersion) return false;
  if (expected.recognitionModel && entry.recognitionModel !== expected.recognitionModel) {
    return false;
  }
  if (expected.recognitionProviderId && entry.recognitionProviderId !== expected.recognitionProviderId) {
    return false;
  }
  return true;
}

function cacheFile(hash: string): string {
  return path.join(cacheDir(), `${hash}.json`);
}

export async function getCachedProductAnalysis(
  imageHash: string,
  expected?: ProductAnalysisCacheKey,
): Promise<ProductAnalysisCacheEntry | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(cacheFile(imageHash), "utf8")) as ProductAnalysisCacheEntry;
    if (!matchesProductAnalysisCacheKey(parsed, imageHash, expected)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export async function putCachedProductAnalysis(entry: ProductAnalysisCacheEntry): Promise<void> {
  try {
    await fs.mkdir(cacheDir(), { recursive: true });
    const withVersion: ProductAnalysisCacheEntry = {
      ...entry,
      analysisVersion: entry.analysisVersion ?? PRODUCT_ANALYSIS_CACHE_VERSION,
    };
    const temporary = `${cacheFile(entry.imageHash)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(withVersion));
    await fs.rename(temporary, cacheFile(entry.imageHash));
  } catch {
    // 缓存写入失败不影响识别主流程
  }
}

export function hashBuffer(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}
