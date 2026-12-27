import JSZip from "jszip";
import path from "node:path";
import type { TableRow } from "./pose-inventory";
import { extractXlsxImageRefs, type XlsxImageRef } from "./xlsx-images";

export const DEFAULT_MAX_SPREADSHEET_UPLOAD_MB = 500;

export function spreadsheetUploadLimitMb(value = process.env.SPREADSHEET_MAX_UPLOAD_MB) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 21 ? Math.floor(parsed) : DEFAULT_MAX_SPREADSHEET_UPLOAD_MB;
}

export function validateSpreadsheetUploadSize(size: number, limitMb = spreadsheetUploadLimitMb()) {
  if (!Number.isFinite(size) || size <= 0) throw new Error("商品表格为空或文件大小无效");
  if (size > limitMb * 1024 * 1024) throw new Error(`商品表格不能超过 ${limitMb}MB`);
}

/** 解析 CSV 文本为行对象数组（首行为表头）。支持引号包裹。 */
export function parseCsv(text: string): TableRow[] {
  const rows = csvRowsWithNumbers(text);
  if (rows.length === 0) return [];
  const headers = rows[0].cells.map((cell) => cell.trim());
  return rows.slice(1).map(({ cells }) => {
    const row: TableRow = {};
    headers.forEach((header, index) => {
      if (header) row[header] = (cells[index] ?? "").trim();
    });
    return row;
  });
}

export type ParsedTable = {
  rows: TableRow[];
  /** 与 rows 一一对应的原始按列单元格文本（包含表头为空的列，按 0-based 列号索引） */
  rawCells?: string[][];
  /** 与 rows 一一对应的 1-based 实际工作表行号，防止过滤空行后下标错行 */
  rowNumbers?: number[];
  /** 全部工作表名称 */
  sheets?: string[];
  sheetName: string;
  /** 1-based 表头所在行号 */
  headerRow?: number;
  headers: string[];
  /** 前若干行原始预览（供用户选择表头行与列映射） */
  rawPreviewRows?: Array<{ rowNumber: number; cells: string[] }>;
  /** 表格内嵌图片/WPS DISPIMG 图片引用（按 0-based 实际行/列），字节由调用方逐个读取。 */
  images: XlsxImageRef[];
  /** 按媒体路径读取图片字节（xlsx 才有；逐个读取，避免整表图片入内存）。 */
  readMedia?: (mediaPath: string) => Promise<Buffer>;
};

export type ParseXlsxOptions = {
  sheetName?: string;
  /** 1-based 表头行号，默认自动取第一个非空行 */
  headerRow?: number;
};

function csvRowsWithNumbers(text: string): Array<{ rowNumber: number; cells: string[] }> {
  const rows: Array<{ rowNumber: number; cells: string[] }> = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let lineNumber = 1;
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    if (inQuotes) {
      if (char === '"') {
        if (normalized[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push({ rowNumber: lineNumber, cells: row });
      row = [];
      cell = "";
      lineNumber += 1;
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push({ rowNumber: lineNumber, cells: row });
  }
  return rows.filter((r) => r.cells.some((c) => c.trim() !== ""));
}

/** 从 xlsx 中读取工作表为行对象数组（使用实际工作表行号，防止空行导致错行）。 */
function columnIndex(cellReference: string | undefined, fallback: number) {
  const letters = cellReference?.match(/^[A-Z]+/i)?.[0]?.toUpperCase();
  if (!letters) return fallback;
  return [...letters].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function parseSheetRows(sheetXml: string, sharedStrings: string[]): Array<{ rowNumber: number; cells: string[] }> {
  let fallbackRow = 1;
  return [...sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)].map((rowMatch) => {
    const declared = Number(/\br="(\d+)"/.exec(rowMatch[1])?.[1]);
    const rowNumber = Number.isFinite(declared) && declared > 0 ? declared : fallbackRow;
    fallbackRow = rowNumber + 1;
    const values: string[] = [];
    let fallbackCol = 0;
    for (const match of rowMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const reference = /\br="([^"]+)"/.exec(match[1])?.[1];
      const index = columnIndex(reference, fallbackCol);
      values[index] = match[2] === undefined ? "" : cellValue(`${match[1]}>${match[2]}`, sharedStrings).trim();
      fallbackCol = index + 1;
    }
    return { rowNumber, cells: values };
  });
}

function parseWorkbookSheets(workbookXml: string, relsXml: string | undefined) {
  const relMap = new Map<string, string>();
  if (relsXml) {
    for (const match of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>(?:<\/Relationship>)?/g)) {
      const id = /\bId="([^"]+)"/.exec(match[1])?.[1];
      const target = /\bTarget="([^"]+)"/.exec(match[1])?.[1];
      if (!id || !target) continue;
      relMap.set(id, target.startsWith("/") ? target.slice(1) : pathJoinXml("xl", target));
    }
  }
  const sheets: Array<{ name: string; entryPath: string }> = [];
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*?)\/?>(?:<\/sheet>)?/g)) {
    const attrs = match[1];
    const name = decodeXml(/\bname="([^"]*)"/.exec(attrs)?.[1] || `Sheet${sheets.length + 1}`);
    if (/\bstate="(?:hidden|veryHidden)"/i.test(attrs) || name.startsWith("WpsReserved_")) continue;
    const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    const entryPath = (rid && relMap.get(rid)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    sheets.push({ name, entryPath });
  }
  return sheets;
}

export async function parseXlsxDocument(buffer: Buffer, options?: ParseXlsxOptions): Promise<ParsedTable> {
  const zip = await JSZip.loadAsync(buffer);
  const workbook = zip.files["xl/workbook.xml"];
  if (!workbook) throw new Error("无效的 Excel 文件（缺少 workbook.xml）");
  const workbookXml = await workbook.async("string");

  // 读取 sharedStrings
  let sharedStrings: string[] = [];
  const sharedEntry = zip.files["xl/sharedStrings.xml"];
  if (sharedEntry) {
    const xml = await sharedEntry.async("string");
    sharedStrings = [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) =>
      [...match[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXml(t[1])).join(""),
    );
  }

  const relationships = zip.files["xl/_rels/workbook.xml.rels"];
  const relsXml = relationships ? await relationships.async("string") : undefined;
  const allSheets = parseWorkbookSheets(workbookXml, relsXml);
  const selectedSheet =
    (options?.sheetName ? allSheets.find((s) => s.name === options.sheetName) : undefined) ||
    allSheets[0] ||
    { name: "Sheet1", entryPath: "xl/worksheets/sheet1.xml" };

  if (!zip.files[selectedSheet.entryPath]) throw new Error("Excel 文件没有可读取的工作表");
  const sheetXml = await zip.files[selectedSheet.entryPath].async("string");
  const sheetRelsPath = `${path.dirname(selectedSheet.entryPath)}/_rels/${path.basename(selectedSheet.entryPath)}.rels`;

  const parsedRows = parseSheetRows(sheetXml, sharedStrings);
  const rawPreviewRows = parsedRows.slice(0, 12);
  const headerEntry = options?.headerRow
    ? parsedRows.find((r) => r.rowNumber === options.headerRow) || parsedRows[0]
    : parsedRows.find((r) => r.cells.some((c) => Boolean(c?.trim()))) || parsedRows[0];

  const headers = headerEntry?.cells || [];
  const effectiveHeaderRow = headerEntry?.rowNumber || 1;
  const images = await extractXlsxImageRefs(zip, sheetXml, sheetRelsPath).catch(() => []);

  if (!headers.some(Boolean)) {
    return {
      rows: [],
      rowNumbers: [],
      sheets: allSheets.map((s) => s.name),
      sheetName: selectedSheet.name,
      headerRow: effectiveHeaderRow,
      headers: [],
      rawPreviewRows,
      images,
    };
  }

  // 构建行对象数组，同时严格保留每一行在原工作表中的 1-based 行号与完整原始列数组
  const rows: TableRow[] = [];
  const rawCells: string[][] = [];
  const rowNumbers: number[] = [];
  const rowsWithImages = new Set(images.map((img) => img.row + 1));

  for (const entry of parsedRows) {
    if (entry.rowNumber <= effectiveHeaderRow) continue;
    const row: TableRow = {};
    headers.forEach((header, index) => {
      if (header) row[header] = entry.cells[index] ?? "";
    });
    const hasText = entry.cells.some((value) => (value || "").trim() !== "");
    if (hasText || rowsWithImages.has(entry.rowNumber)) {
      rows.push(row);
      rawCells.push(entry.cells);
      rowNumbers.push(entry.rowNumber);
    }
  }

  return {
    rows,
    rawCells,
    rowNumbers,
    sheets: allSheets.map((s) => s.name),
    sheetName: selectedSheet.name,
    headerRow: effectiveHeaderRow,
    headers,
    rawPreviewRows,
    images,
    readMedia: async (mediaPath: string) => {
      const entry = zip.files[mediaPath];
      if (!entry) throw new Error(`表格内图片不存在：${mediaPath}`);
      return entry.async("nodebuffer");
    },
  };
}

export async function parseXlsx(buffer: Buffer): Promise<TableRow[]> {
  return (await parseXlsxDocument(buffer)).rows;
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

function cellValue(cellXml: string, sharedStrings: string[]): string {
  const t = /t="([^"]*)"/.exec(cellXml)?.[1];
  const v = /<v>([\s\S]*?)<\/v>/.exec(cellXml)?.[1];
  if (t === "s" && v !== undefined) return sharedStrings[Number(v)] ?? "";
  const inline = /<t[^>]*>([\s\S]*?)<\/t>/g;
  const inlineParts = [...cellXml.matchAll(inline)].map((m) => decodeXml(m[1]));
  if (inlineParts.length) return inlineParts.join("");
  return v !== undefined ? decodeXml(v) : "";
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export async function parseTable(buffer: Buffer, filename: string): Promise<TableRow[]> {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv")) return parseCsv(buffer.toString("utf8"));
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) return parseXlsx(buffer);
  throw new Error("仅支持上传 .xlsx、.xlsm 或 .csv 表格文件");
}

export async function parseTableDocument(buffer: Buffer, filename: string, options?: ParseXlsxOptions): Promise<ParsedTable> {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv")) {
    const allRows = csvRowsWithNumbers(buffer.toString("utf8"));
    const headerEntry = options?.headerRow
      ? allRows.find((r) => r.rowNumber === options.headerRow) || allRows[0]
      : allRows[0];
    const headers = headerEntry?.cells.map((c) => c.trim()) || [];
    const headerRow = headerEntry?.rowNumber || 1;
    const rows: TableRow[] = [];
    const rowNumbers: number[] = [];
    for (const entry of allRows) {
      if (entry.rowNumber <= headerRow) continue;
      const row: TableRow = {};
      headers.forEach((h, i) => {
        if (h) row[h] = (entry.cells[i] ?? "").trim();
      });
      if (Object.values(row).some((v) => v !== "")) {
        rows.push(row);
        rowNumbers.push(entry.rowNumber);
      }
    }
    return {
      rows,
      rowNumbers,
      sheets: ["CSV"],
      sheetName: "CSV",
      headerRow,
      headers,
      rawPreviewRows: allRows.slice(0, 12),
      images: [],
    };
  }
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) return parseXlsxDocument(buffer, options);
  if (lower.endsWith(".xls")) throw new Error("暂不支持旧版 .xls 二进制格式，请在 WPS / Excel 中另存为 .xlsx 后再上传");
  throw new Error("仅支持上传 .xlsx、.xlsm 或 .csv 表格文件");
}
