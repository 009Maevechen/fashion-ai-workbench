/**
 * 抹除校验没通过的“暂存抹除图”，用户看过之后可以选择“就用这张”继续换装。
 * 这里只负责判断一个地址是不是本项目合法的暂存抹除图：必须在本商品的 tryon-erased 目录、
 * 文件名是暂存格式，不能带路径跳转，也不能指向别的商品或别的目录。
 */
export const STAGED_ERASE_FOLDER = "tryon-erased";
const STAGED_NAME = /^model-erased-staging-[0-9a-f]{24}-\d{10,16}\.jpg$/;

export function stagedEraseFileName(url: string, sku: string): string | undefined {
  const prefix = `/api/files/${encodeURIComponent(sku)}/${STAGED_ERASE_FOLDER}/`;
  const raw = url.startsWith(prefix)
    ? url.slice(prefix.length)
    : url.startsWith(`/api/files/${sku}/${STAGED_ERASE_FOLDER}/`)
      ? url.slice(`/api/files/${sku}/${STAGED_ERASE_FOLDER}/`.length)
      : undefined;
  if (!raw || raw.includes("/") || raw.includes("\\") || raw.includes("..")) return undefined;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  return STAGED_NAME.test(name) ? name : undefined;
}

export function isStagedEraseUrl(url: string | undefined, sku: string) {
  return Boolean(url && stagedEraseFileName(url, sku));
}

/** 暂存图的时间戳（文件名末尾），用于按新旧排序。 */
export function stagedEraseTimestamp(fileName: string) {
  const match = /-(\d{10,16})\.jpg$/.exec(fileName);
  return match ? Number(match[1]) : 0;
}
