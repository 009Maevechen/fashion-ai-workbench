import "server-only";
import { resizeToJpeg } from "../image-limits";
import { localImage, toDataUrl } from "./storage";

type CacheEntry<T> = { value: T; expiresAt: number };

const MAX_BUFFER_ENTRIES = 32;
const MAX_DATAURL_ENTRIES = 64;
const CACHE_TTL_MS = 5 * 60 * 1000;

const bufferCache = new Map<string, CacheEntry<Buffer>>();
const dataUrlCache = new Map<string, CacheEntry<string>>();

function getFresh<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return undefined;
  }
  // LRU refresh
  map.delete(key);
  map.set(key, hit);
  return hit.value;
}

function putBounded<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, maxEntries: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** 共享同一张本地图片的磁盘读取，避免并行质检子项重复读盘。 */
export async function readLocalImageCached(url: string): Promise<Buffer> {
  const cached = getFresh(bufferCache, url);
  if (cached) return cached;
  const data = await localImage(url);
  putBounded(bufferCache, url, data, MAX_BUFFER_ENTRIES);
  return data;
}

/** 共享同一张图片在指定尺寸与压缩质量下的 Data URL，避免多路视觉检查重复 sharp 编码。 */
export async function compactImageDataUrlCached(url: string, maxEdge = 1024, quality = 82): Promise<string> {
  const key = `${url}|${maxEdge}|${quality}`;
  const cached = getFresh(dataUrlCache, key);
  if (cached) return cached;
  const raw = await readLocalImageCached(url);
  const encoded = toDataUrl(await resizeToJpeg(raw, maxEdge, quality), "image/jpeg");
  putBounded(dataUrlCache, key, encoded, MAX_DATAURL_ENTRIES);
  return encoded;
}

export function clearQcImageCache() {
  bufferCache.clear();
  dataUrlCache.clear();
}
