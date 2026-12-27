import JSZip from "jszip";

/**
 * 从 .xlsx / .xlsm 中抽取图片引用（不读取图片字节，避免整表入内存）：
 * - 普通内嵌/浮动图片：xl/drawings/*.xml 的 oneCellAnchor / twoCellAnchor + rels 映射到 xl/media/*
 * - WPS DISPIMG：单元格 DISPIMG("ID_xxx") → xl/cellimages.xml → rels → xl/media/*
 * 返回「媒体路径 + 0-based 实际工作表行/列 + 跨行标记」，由调用方逐个读取、落到图片索引后释放。
 */
export type XlsxImageRef = {
  mediaPath: string;
  /** 0-based 实际工作表起始行号 */
  row: number;
  /** 0-based 实际工作表起始列号 */
  column: number;
  /** twoCellAnchor 时的 0-based 结束行号 */
  toRow?: number;
  /** twoCellAnchor 时的 0-based 结束列号 */
  toColumn?: number;
  /** 浮动图片跨越多个数据行时标记为 true，提示人工确认归属 */
  crossesRows?: boolean;
  /** 单元格坐标（如 B4） */
  cellRef?: string;
  source: "embedded" | "dispimg";
};

const decodeXml = (value: string) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

function columnIndex(reference: string | undefined, fallback: number) {
  const letters = reference?.match(/^[A-Z]+/i)?.[0]?.toUpperCase();
  if (!letters) return fallback;
  return [...letters].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export function columnLetters(colIndex: number): string {
  let n = colIndex + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || "A";
}

function pathJoinXml(base: string, target: string) {
  const stack = base.split("/");
  for (const part of target.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function parseRels(xml: string, baseDir: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of xml.matchAll(/<Relationship\b([^>]*?)\/?>(?:<\/Relationship>)?/g)) {
    const id = /\bId="([^"]+)"/.exec(match[1])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(match[1])?.[1];
    if (!id || !target) continue;
    const resolved = target.startsWith("/") ? target.slice(1) : pathJoinXml(baseDir, target);
    map.set(id, resolved);
  }
  return map;
}

function rowsOf(sheetXml: string): Array<{ index: number; xml: string }> {
  const rows: Array<{ index: number; xml: string }> = [];
  let fallback = 0;
  for (const match of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const declared = Number(/\br="(\d+)"/.exec(match[1])?.[1]);
    const idx = Number.isFinite(declared) && declared > 0 ? declared - 1 : fallback;
    rows.push({ index: idx, xml: match[2] });
    fallback = idx + 1;
  }
  return rows;
}

async function extractDispImg(zip: JSZip, sheetXml: string, refs: XlsxImageRef[]) {
  const cellImages = zip.files["xl/cellimages.xml"];
  if (!cellImages) return;
  const xml = await cellImages.async("string");
  const relsEntry = zip.files["xl/_rels/cellimages.xml.rels"];
  const rels = relsEntry ? parseRels(await relsEntry.async("string"), "xl") : new Map<string, string>();
  const idToMedia = new Map<string, string>();
  for (const pic of xml.matchAll(/<xdr:pic\b[\s\S]*?<\/xdr:pic>/g)) {
    const name = /\bname="([^"]+)"/.exec(pic[0])?.[1];
    const embed = /\br:embed="([^"]+)"/.exec(pic[0])?.[1];
    if (!name || !embed) continue;
    const media = rels.get(embed);
    if (media) idToMedia.set(decodeXml(name), media);
  }
  if (!idToMedia.size) return;
  for (const row of rowsOf(sheetXml)) {
    for (const cell of row.xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      if (!cell[2]) continue;
      const disp =
        /DISPIMG\s*\(\s*(?:"|&quot;|')([^"&']+)(?:"|&quot;|')/.exec(cell[2]) ??
        /DISPIMG\s*\(\s*(?:"|&quot;|')([^"&']+)(?:"|&quot;|')/.exec(cell[1]);
      if (!disp) continue;
      const media = idToMedia.get(decodeXml(disp[1]));
      if (!media) continue;
      const cellRef = /\br="([^"]+)"/.exec(cell[1])?.[1];
      const col = columnIndex(cellRef, 0);
      refs.push({
        mediaPath: media,
        row: row.index,
        column: col,
        cellRef: cellRef || `${columnLetters(col)}${row.index + 1}`,
        crossesRows: false,
        source: "dispimg",
      });
    }
  }
}

async function extractEmbedded(zip: JSZip, sheetXml: string, sheetRelsPath: string | undefined, refs: XlsxImageRef[]) {
  const drawingPaths = new Set<string>();
  const hasSheetDrawingTag = /<drawing\b/i.test(sheetXml);
  if (sheetRelsPath && zip.files[sheetRelsPath]) {
    const rels = parseRels(await zip.files[sheetRelsPath].async("string"), "xl/worksheets");
    for (const target of rels.values()) if (/drawings\/drawing\d*\.xml$/i.test(target)) drawingPaths.add(target);
  }
  // 只有当当前工作表 XML 明确引用了 <drawing> 但 rels 缺失时才兜底，防止把其他工作表的浮动图误混入本工作表。
  if (!drawingPaths.size && hasSheetDrawingTag) {
    for (const name of Object.keys(zip.files)) if (/^xl\/drawings\/drawing[^/]*\.xml$/i.test(name)) drawingPaths.add(name);
  }

  for (const drawingPath of drawingPaths) {
    const entry = zip.files[drawingPath];
    if (!entry) continue;
    const xml = await entry.async("string");
    const drawingDir = drawingPath.split("/").slice(0, -1).join("/");
    const relsPath = `${drawingDir}/_rels/${drawingPath.split("/").pop()}.rels`;
    const relsEntry = zip.files[relsPath];
    const rels = relsEntry ? parseRels(await relsEntry.async("string"), drawingDir) : new Map<string, string>();
    for (const anchor of xml.matchAll(/<xdr:(?:oneCellAnchor|twoCellAnchor)\b[\s\S]*?<\/xdr:(?:oneCellAnchor|twoCellAnchor)>/g)) {
      const from = /<xdr:from>([\s\S]*?)<\/xdr:from>/.exec(anchor[0])?.[1];
      if (!from) continue;
      const row = Number(/<xdr:row>(\d+)<\/xdr:row>/.exec(from)?.[1]);
      if (!Number.isFinite(row)) continue;
      const col = Number(/<xdr:col>(\d+)<\/xdr:col>/.exec(from)?.[1]);
      const colNum = Number.isFinite(col) ? col : 0;

      // 解析 twoCellAnchor 的结束行列，用于识别跨行浮动图片（注意 rowOff 可能为负数，如 -38100 表示仍在本行下边界内）
      const to = /<xdr:to>([\s\S]*?)<\/xdr:to>/.exec(anchor[0])?.[1];
      const toRowMatch = to ? /<xdr:row>(-?\d+)<\/xdr:row>/.exec(to)?.[1] : undefined;
      const toRowOffMatch = to ? /<xdr:rowOff>(-?\d+)<\/xdr:rowOff>/.exec(to)?.[1] : undefined;
      const toColMatch = to ? /<xdr:col>(-?\d+)<\/xdr:col>/.exec(to)?.[1] : undefined;
      const toRowRaw = toRowMatch !== undefined ? Number(toRowMatch) : undefined;
      const toRowOffRaw = toRowOffMatch !== undefined ? Number(toRowOffMatch) : undefined;
      const toColRaw = toColMatch !== undefined ? Number(toColMatch) : undefined;
      // Excel/WPS 在单元格内排版时常写 toRow = row + 1 且 rowOff <= 0（如 -38100 或 0，表示完全位于本行内部），
      // 只有 toRow > row + 1，或 toRow === row + 1 且进入下一行超过 120000 EMU (~12px) 才算真正跨行浮动。
      const effectiveToRow =
        toRowRaw !== undefined && Number.isFinite(toRowRaw)
          ? toRowRaw === row + 1 && (toRowOffRaw === undefined || !Number.isFinite(toRowOffRaw) || toRowOffRaw < 120000)
            ? row
            : toRowRaw
          : undefined;
      const crossesRows = Boolean(effectiveToRow !== undefined && effectiveToRow > row);

      for (const blip of anchor[0].matchAll(/<a:blip\b[^>]*r:embed="([^"]+)"/g)) {
        const media = rels.get(blip[1]);
        if (media) {
          refs.push({
            mediaPath: media,
            row,
            column: colNum,
            toRow: effectiveToRow,
            toColumn: toColRaw !== undefined && Number.isFinite(toColRaw) ? toColRaw : undefined,
            crossesRows,
            cellRef: `${columnLetters(colNum)}${row + 1}`,
            source: "embedded",
          });
        }
      }
    }
  }
}

export async function extractXlsxImageRefs(
  zip: JSZip,
  sheetXml: string,
  sheetRelsPath?: string,
): Promise<XlsxImageRef[]> {
  const refs: XlsxImageRef[] = [];
  await extractDispImg(zip, sheetXml, refs);
  await extractEmbedded(zip, sheetXml, sheetRelsPath, refs);
  // 同一媒体在同一单元格只保留一次（不同列允许复用同一媒体）。
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.mediaPath}:${ref.row}:${ref.column}:${ref.source}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
