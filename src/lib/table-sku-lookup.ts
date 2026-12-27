import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { createProject, getProject, listProjects, updateProject, type Project } from "./db";
import { durableWriteJson, readValidJson } from "./durable-json";
import { getIndexedImage, indexImageBuffer, indexedImageUrl } from "./image-index";
import { localImage, saveOutput, storedOutputExists } from "./ai/storage";
import { safeSegment } from "./ai/validators";
import { runtimeDataDir } from "./runtime-paths";
import { parseTableDocument, validateSpreadsheetUploadSize } from "./table-parse";
import { columnLetters } from "./xlsx-images";

export type TableColumnMapping = {
  skuCol?: number;
  styleCol?: number;
  nameCol?: number;
  colorCol?: number;
  productImgCols: number[];
  modelImgCols: number[];
  refImgCols: number[];
  colorImgCols: number[];
};

export type SavedTableSession = {
  id: string;
  fileName: string;
  filePath: string;
  /** 从本机「下载/桌面」一键导入时保留原始磁盘路径，便于 WPS ⌘S 保存后自动同步最新版本 */
  sourceFilePath?: string;
  fileHash: string;
  sheets: string[];
  activeSheet: string;
  headerRow: number;
  headers: string[];
  mapping: TableColumnMapping;
  uploadedAt: string;
  updatedAt: string;
};

export type TableCandidateImage = {
  id: string;
  imageId?: string;
  url: string;
  thumbnailUrl: string;
  sourceType: "dispimg" | "embedded" | "url" | "shein" | "pose_library" | "existing";
  sourceLabel: string;
  columnIndex?: number;
  columnName?: string;
  cellRef?: string;
  originUrl?: string;
  width?: number;
  height?: number;
  lowResolution: boolean;
  clarityNote: string;
  crossesRows?: boolean;
  crossRowNote?: string;
  suggestedRole: "product" | "model" | "pose_1" | "pose_2" | "pose_3" | "color" | "candidate";
  error?: string;
};

export type AmbiguousRowMatch = {
  rowNumber: number;
  sku: string;
  styleCode?: string;
  color?: string;
  productName?: string;
  summary: string;
};

export type ExistingProjectDiff = {
  projectId: string;
  sku: string;
  productName: string;
  garmentImage?: string;
  confirmedGarmentLocked: boolean;
  modelImage?: string;
  confirmedTryonImage?: string;
  poseReferenceImages: string[];
  confirmedPoseImages: string[];
  colorReferenceImage?: string;
  hasHistoryResults: boolean;
};

export type TableSkuSearchResult = {
  tableId: string;
  fileName: string;
  sheetName: string;
  headerRow: number;
  query: string;
  exactMatch: boolean;
  matchedRow?: {
    rowNumber: number;
    sku: string;
    styleCode?: string;
    productName?: string;
    color?: string;
    cells: Record<string, string>;
  };
  ambiguousMatches: AmbiguousRowMatch[];
  images: TableCandidateImage[];
  failedItems: Array<{ label: string; originUrl?: string; error: string }>;
  existingProject?: ExistingProjectDiff;
  warnings: string[];
};

type LookupStore = { schemaVersion: 1; sessions: SavedTableSession[] };

const STORE_PATH = () => path.join(runtimeDataDir(), "table-lookup-store.json");
const FILES_DIR = () => path.join(runtimeDataDir(), "table-lookup-files");
const LOW_RES_MIN_EDGE = 600;

let storeQueue = Promise.resolve();

function isStore(v: unknown): v is LookupStore {
  return Boolean(v && Array.isArray((v as Partial<LookupStore>).sessions));
}

async function loadStore(): Promise<LookupStore> {
  try {
    return await readValidJson(STORE_PATH(), isStore);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { schemaVersion: 1, sessions: [] };
    }
    throw error;
  }
}

async function saveStore(store: LookupStore) {
  await fs.mkdir(path.dirname(STORE_PATH()), { recursive: true });
  await durableWriteJson(STORE_PATH(), store);
}

export async function listTableSessions(): Promise<SavedTableSession[]> {
  const store = await loadStore();
  return [...store.sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getTableSession(id: string): Promise<SavedTableSession | undefined> {
  const store = await loadStore();
  return store.sessions.find((s) => s.id === id);
}

/** 自动推断表格列映射（款号、完整 SKU、商品图、模特图、参考图 1..6+ 等） */
export function inferTableColumnMapping(headers: string[]): TableColumnMapping {
  const mapping: TableColumnMapping = {
    productImgCols: [],
    modelImgCols: [],
    refImgCols: [],
    colorImgCols: [],
  };

  headers.forEach((raw, idx) => {
    const h = (raw || "").trim().toLowerCase();
    if (!h) return;

    if (mapping.skuCol === undefined && /完整\s*sku|sku编码|^sku$|商品货号|货号/.test(h)) {
      mapping.skuCol = idx;
      return;
    }
    if (mapping.styleCol === undefined && /款号|spu|style/.test(h)) {
      mapping.styleCol = idx;
      return;
    }
    if (mapping.nameCol === undefined && /商品名称|品名|标题|title|name/.test(h)) {
      mapping.nameCol = idx;
      return;
    }
    if (mapping.colorCol === undefined && /^颜色$|色号|色款|color\s*name/.test(h)) {
      mapping.colorCol = idx;
      return;
    }
    if (/颜色参考|色卡|多色图|颜色图|color\s*ref/.test(h)) {
      mapping.colorImgCols.push(idx);
      return;
    }
    if (/换装模特|模特图|模特参考|model/.test(h)) {
      mapping.modelImgCols.push(idx);
      return;
    }
    if (/参考图|姿势|姿态|场景图|pose|ref/.test(h)) {
      mapping.refImgCols.push(idx);
      return;
    }
    if (/商品图|产品图|实拍图|主图|白底图|^图片$|product|garment/.test(h)) {
      mapping.productImgCols.push(idx);
    }
  });

  // 兜底：若未区分 skuCol 与 styleCol，互相补位
  if (mapping.skuCol === undefined && mapping.styleCol !== undefined) {
    mapping.skuCol = mapping.styleCol;
  }

  return mapping;
}

export async function saveUploadedTableSession(
  buffer: Buffer,
  fileName: string,
  options?: { sheetName?: string; headerRow?: number; sourceFilePath?: string },
): Promise<{
  session: SavedTableSession;
  rawPreviewRows: Array<{ rowNumber: number; cells: string[] }>;
  rowCount: number;
}> {
  validateSpreadsheetUploadSize(buffer.length);
  const parsed = await parseTableDocument(buffer, fileName, options);
  const fileHash = crypto.createHash("sha256").update(buffer).digest("hex");
  const ext = path.extname(fileName).toLowerCase() || ".xlsx";

  await fs.mkdir(FILES_DIR(), { recursive: true });
  const savedFilePath = path.join(FILES_DIR(), `${fileHash.slice(0, 16)}${ext}`);
  await fs.writeFile(savedFilePath, buffer);

  const now = new Date().toISOString();
  const mapping = inferTableColumnMapping(parsed.headers);

  let savedSession!: SavedTableSession;
  storeQueue = storeQueue.then(async () => {
    const store = await loadStore();
    const existing = store.sessions.find((s) => s.fileHash === fileHash);
    if (existing) {
      existing.fileName = fileName;
      existing.filePath = savedFilePath;
      if (options?.sourceFilePath) existing.sourceFilePath = options.sourceFilePath;
      existing.sheets = parsed.sheets || [parsed.sheetName];
      existing.activeSheet = parsed.sheetName;
      existing.headerRow = parsed.headerRow || 1;
      existing.headers = parsed.headers;
      existing.mapping = mapping;
      existing.updatedAt = now;
      savedSession = existing;
    } else {
      savedSession = {
        id: crypto.randomUUID(),
        fileName,
        filePath: savedFilePath,
        ...(options?.sourceFilePath ? { sourceFilePath: options.sourceFilePath } : {}),
        fileHash,
        sheets: parsed.sheets || [parsed.sheetName],
        activeSheet: parsed.sheetName,
        headerRow: parsed.headerRow || 1,
        headers: parsed.headers,
        mapping,
        uploadedAt: now,
        updatedAt: now,
      };
      store.sessions.unshift(savedSession);
      if (store.sessions.length > 20) store.sessions = store.sessions.slice(0, 20);
    }
    await saveStore(store);
  });
  await storeQueue;

  return {
    session: savedSession,
    rawPreviewRows: parsed.rawPreviewRows || [],
    rowCount: parsed.rows.length,
  };
}

export async function updateTableSessionConfig(
  tableId: string,
  patch: { sheetName?: string; headerRow?: number; mapping?: TableColumnMapping },
): Promise<{
  session: SavedTableSession;
  rawPreviewRows: Array<{ rowNumber: number; cells: string[] }>;
  rowCount: number;
}> {
  const existing = await getTableSession(tableId);
  if (!existing) throw new Error("未找到已上传的表格记录，请重新上传");
  const buffer = await fs.readFile(existing.filePath);
  const sheetName = patch.sheetName || existing.activeSheet;
  const headerRow = patch.headerRow || existing.headerRow;
  const parsed = await parseTableDocument(buffer, existing.fileName, { sheetName, headerRow });
  const mapping =
    patch.mapping ||
    (patch.sheetName !== undefined || patch.headerRow !== undefined
      ? inferTableColumnMapping(parsed.headers)
      : existing.mapping);

  let updated!: SavedTableSession;
  storeQueue = storeQueue.then(async () => {
    const store = await loadStore();
    const target = store.sessions.find((s) => s.id === tableId);
    if (!target) throw new Error("表格记录已失效");
    target.sheets = parsed.sheets || [parsed.sheetName];
    target.activeSheet = parsed.sheetName;
    target.headerRow = parsed.headerRow || 1;
    target.headers = parsed.headers;
    target.mapping = mapping;
    target.updatedAt = new Date().toISOString();
    updated = target;
    await saveStore(store);
  });
  await storeQueue;

  return {
    session: updated,
    rawPreviewRows: parsed.rawPreviewRows || [],
    rowCount: parsed.rows.length,
  };
}

function extractUrlsFromText(raw: string): string[] {
  if (!raw) return [];
  const matches = raw.match(/https?:\/\/[^\s"'<>，,;；]+/gi) || [];
  return [...new Set(matches.map((u) => u.replace(/[),.;]+$/, "")))];
}

async function inspectBufferClarity(buffer: Buffer): Promise<{
  width?: number;
  height?: number;
  lowResolution: boolean;
  clarityNote: string;
}> {
  try {
    const meta = await sharp(buffer).rotate().metadata();
    const width = meta.width;
    const height = meta.height;
    if (!width || !height) {
      return { lowResolution: true, clarityNote: "无法读取像素尺寸" };
    }
    const minEdge = Math.min(width, height);
    const lowResolution = minEdge < LOW_RES_MIN_EDGE;
    return {
      width,
      height,
      lowResolution,
      clarityNote: lowResolution
        ? `原始素材分辨率不足（${width}×${height}，建议 ≥ 600px）`
        : `清晰可用（${width}×${height}）`,
    };
  } catch {
    return { lowResolution: true, clarityNote: "图片解码异常" };
  }
}

function buildExistingProjectDiff(project: Project): ExistingProjectDiff {
  const hasHistoryResults = Boolean(
    project.confirmedTryonImage ||
      (project.confirmedPoseImages || []).some(Boolean) ||
      (project.targetColors || []).some(
        (c) => (c.poseResults || []).some(Boolean) || (c.confirmedPoseResults || []).some(Boolean),
      ),
  );
  return {
    projectId: project.id,
    sku: project.sku,
    productName: project.productName || project.sku,
    garmentImage: project.assets.garmentCropImage || project.assets.garmentImage,
    confirmedGarmentLocked: Boolean(project.confirmedGarmentSpec),
    modelImage: project.assets.modelReferenceImage || project.assets.modelImage,
    confirmedTryonImage: project.confirmedTryonImage,
    poseReferenceImages: (project.assets.poseReferenceImages || []).filter(Boolean),
    confirmedPoseImages: (project.confirmedPoseImages || []).filter(Boolean),
    colorReferenceImage:
      project.assets.colorReferenceCropImage || project.assets.colorReferenceImage,
    hasHistoryResults,
  };
}

function normalizeCode(v?: string): string {
  return (v || "").trim().toUpperCase();
}

function isStylePrefixMatch(fullSku: string, query: string): boolean {
  if (!fullSku || !query) return false;
  if (fullSku === query) return true;
  if (!fullSku.startsWith(query)) return false;
  const next = fullSku.charAt(query.length);
  return next === "-" || next === "_" || next === " " || next === "/" || next === ".";
}

function assignSuggestedRoles(
  images: TableCandidateImage[],
  mapping: TableColumnMapping,
): TableCandidateImage[] {
  const hasExplicitModel = mapping.modelImgCols.length > 0;
  let assignedProduct = false;
  let assignedModel = false;
  let poseIndex = 0;

  return images.map((img) => {
    const col = img.columnIndex;
    const isProductCol = col !== undefined && mapping.productImgCols.includes(col);
    const isModelCol = col !== undefined && mapping.modelImgCols.includes(col);
    const isColorCol = col !== undefined && mapping.colorImgCols.includes(col);
    const isRefCol = col !== undefined && mapping.refImgCols.includes(col);

    if (isProductCol && !assignedProduct) {
      assignedProduct = true;
      return { ...img, suggestedRole: "product" };
    }
    if (isColorCol) {
      return { ...img, suggestedRole: "color" };
    }
    if (isModelCol && !assignedModel) {
      assignedModel = true;
      return { ...img, suggestedRole: "model" };
    }
    if (isRefCol || (!isProductCol && !isModelCol && !isColorCol)) {
      if (!assignedProduct && col === 0) {
        assignedProduct = true;
        return { ...img, suggestedRole: "product" };
      }
      // 若列已明确区分“1 张模特 + 3 张姿势”，模特已填完则这里依次填 01/02/03；
      // 若全部是参考图，前 3 张预填姿势 01/02/03，超出 3 张的放候选池由用户挑选。
      if (poseIndex < 3) {
        poseIndex += 1;
        const role = `pose_${poseIndex}` as "pose_1" | "pose_2" | "pose_3";
        return { ...img, suggestedRole: role };
      }
      if (!hasExplicitModel && !assignedModel) {
        assignedModel = true;
        return { ...img, suggestedRole: "model" };
      }
      return { ...img, suggestedRole: "candidate" };
    }
    return { ...img, suggestedRole: "candidate" };
  });
}

async function downloadRemoteImage(url: string, timeoutMs = 12_000): Promise<{
  buffer: Buffer;
  ext: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      },
      redirect: "follow",
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}（链接可能已失效或无访问权限）`);
    }
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length < 256) {
      throw new Error("返回内容过小，不是有效图片");
    }
    // 校验真实图像头，防止 HTML 登录页被当成图片
    const meta = await sharp(buffer).metadata().catch(() => undefined);
    if (!meta?.width || !meta?.height) {
      throw new Error(
        contentType.includes("text/html")
          ? "链接返回的是网页/登录页，而非原图文件"
          : "无法解析为有效图片",
      );
    }
    const ext =
      meta.format === "png"
        ? ".png"
        : meta.format === "webp"
          ? ".webp"
          : ".jpg";
    return { buffer, ext };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 在已上传的表格中按货号/款号精确查行并提取该行全部商品图与参考图。
 * 严格按 1-based 实际工作表行号绑定图片，绝不从相邻行借图或自动猜近似货号。
 */
export async function lookupSkuInTable(
  tableId: string,
  rawQuery: string,
  options?: {
    sheetName?: string;
    headerRow?: number;
    mapping?: TableColumnMapping;
    selectedRowNumber?: number;
  },
): Promise<TableSkuSearchResult> {
  let session = await getTableSession(tableId);
  if (!session) throw new Error("未找到已上传的表格，请先上传 WPS / Excel 文件");

  if (options?.sheetName || options?.headerRow || options?.mapping) {
    const updated = await updateTableSessionConfig(tableId, {
      sheetName: options.sheetName,
      headerRow: options.headerRow,
      mapping: options.mapping,
    });
    session = updated.session;
  }

  const query = normalizeCode(rawQuery);
  if (!query) throw new Error("请输入要查找的货号或款号");

  // 若用户此前是从「下载/桌面」一键导入且刚刚在 WPS 中保存了原文件，自动热更新到磁盘最新内容
  if (session.sourceFilePath) {
    try {
      const latestBuf = await fs.readFile(session.sourceFilePath);
      const latestHash = crypto.createHash("sha256").update(latestBuf).digest("hex");
      if (latestHash !== session.fileHash) {
        const refreshed = await saveUploadedTableSession(latestBuf, path.basename(session.sourceFilePath), {
          sheetName: session.activeSheet,
          headerRow: session.headerRow,
          sourceFilePath: session.sourceFilePath,
        });
        session = refreshed.session;
      }
    } catch {
      // 原磁盘文件不存在或被移动时继续使用已保存副本
    }
  }

  const buffer = await fs.readFile(session.filePath);

  const searchInSheet = async (
    sheetName: string,
    headerRow: number,
    sheetMapping: TableColumnMapping,
    allowSelectedRow: boolean,
  ) => {
    const parsedDoc = await parseTableDocument(buffer, session.fileName, {
      sheetName,
      headerRow,
    });
    const sheetHeaders = parsedDoc.headers;
    const sheetRowNumbers =
      parsedDoc.rowNumbers || parsedDoc.rows.map((_, i) => i + (parsedDoc.headerRow || 1) + 1);
    const rawCellsList = parsedDoc.rawCells || [];

    const cellAt = (row: Record<string, string>, rawCells: string[] | undefined, colIdx?: number): string => {
      if (colIdx === undefined) return "";
      const byIndex = rawCells?.[colIdx];
      if (byIndex !== undefined) return byIndex.trim();
      const header = sheetHeaders[colIdx];
      return header ? (row[header] || "").trim() : "";
    };

    type RowCandidate = {
      index: number;
      rowNumber: number;
      row: Record<string, string>;
      rawCells: string[];
      allCodes: string[];
      sku: string;
      styleCode: string;
      productName: string;
      color: string;
    };

    const rows: RowCandidate[] = parsedDoc.rows.map((row, idx) => {
      const rawCells = rawCellsList[idx] || Object.values(row);
      const skuVal = cellAt(row, rawCells, sheetMapping.skuCol);
      const styleVal = cellAt(row, rawCells, sheetMapping.styleCol);
      // 收集本行所有列中可能代表货号/SKU/条码的值（解决“另外一列的货号”与表头留空列）
      const extraCodes = rawCells
        .map((v) => (v || "").trim())
        .filter((v) => v && !/^=DISPIMG|^https?:\/\//i.test(v));
      const allCodes = [...new Set([skuVal, styleVal, ...extraCodes].filter(Boolean))];
      const fallbackSku =
        skuVal ||
        styleVal ||
        extraCodes.find((v) => /^[A-Za-z]{1,6}\d{3,}[A-Za-z0-9_-]*$/.test(v)) ||
        "";
      return {
        index: idx,
        rowNumber: sheetRowNumbers[idx],
        row,
        rawCells,
        allCodes,
        sku: (skuVal || fallbackSku).trim(),
        styleCode: (styleVal || "").trim(),
        productName: cellAt(row, rawCells, sheetMapping.nameCol),
        color: cellAt(row, rawCells, sheetMapping.colorCol),
      };
    });

    let matchedCandidate: RowCandidate | undefined;
    const sheetAmbiguous: AmbiguousRowMatch[] = [];

    if (allowSelectedRow && options?.selectedRowNumber) {
      matchedCandidate = rows.find((c) => c.rowNumber === options.selectedRowNumber);
    } else {
      // 优先级 1：任意货号/SKU 列（含完整 SKU 列与另外一列的货号）精确匹配
      const exactHits = rows.filter((c) =>
        c.allCodes.some((code) => normalizeCode(code) === query),
      );
      if (exactHits.length === 1) {
        matchedCandidate = exactHits[0];
      } else if (exactHits.length > 1) {
        for (const hit of exactHits) {
          sheetAmbiguous.push({
            rowNumber: hit.rowNumber,
            sku: hit.sku,
            styleCode: hit.styleCode || undefined,
            color: hit.color || undefined,
            productName: hit.productName || undefined,
            summary: `第 ${hit.rowNumber} 行 · ${hit.sku}${hit.color ? ` · ${hit.color}` : ""}${hit.productName ? ` · ${hit.productName}` : ""}`,
          });
        }
      } else {
        // 优先级 2：款号或 SKU 前缀精确匹配（支持任一列中的完整 SKU 前缀，如 YBC32198 命中 YBC32198-Blanco-L/XL）
        const styleHits = rows.filter(
          (c) =>
            normalizeCode(c.styleCode) === query ||
            c.allCodes.some((code) => isStylePrefixMatch(normalizeCode(code), query)),
        );
        if (styleHits.length === 1) {
          matchedCandidate = styleHits[0];
        } else if (styleHits.length > 1) {
          for (const hit of styleHits) {
            sheetAmbiguous.push({
              rowNumber: hit.rowNumber,
              sku: hit.sku || hit.styleCode,
              styleCode: hit.styleCode || undefined,
              color: hit.color || undefined,
              productName: hit.productName || undefined,
              summary: `第 ${hit.rowNumber} 行 · ${hit.sku || hit.styleCode}${hit.color ? ` · ${hit.color}` : ""}${hit.productName ? ` · ${hit.productName}` : ""}`,
            });
          }
        }
      }
    }

    return {
      parsedDoc,
      sheetHeaders,
      sheetMapping,
      matchedCandidate,
      sheetAmbiguous,
    };
  };

  let activeSheetName = session.activeSheet;
  let searchRes = await searchInSheet(activeSheetName, session.headerRow, session.mapping, true);
  const searchedSheets = [activeSheetName];

  // 若当前工作表未命中且用户未强制锁定单表，自动跨工作表检索（例如从「未匹配货号」自动找到「推新」/「圣诞节」）
  if (
    !searchRes.matchedCandidate &&
    searchRes.sheetAmbiguous.length === 0 &&
    !options?.sheetName &&
    !options?.selectedRowNumber
  ) {
    const candidateSheets = (searchRes.parsedDoc.sheets || session.sheets || []).filter(
      (s) => s && s !== activeSheetName,
    );
    for (const nextSheet of candidateSheets) {
      searchedSheets.push(nextSheet);
      const previewDoc = await parseTableDocument(buffer, session.fileName, {
        sheetName: nextSheet,
        headerRow: session.headerRow,
      });
      const nextMapping = inferTableColumnMapping(previewDoc.headers);
      const nextRes = await searchInSheet(nextSheet, session.headerRow, nextMapping, false);
      if (nextRes.matchedCandidate || nextRes.sheetAmbiguous.length > 0) {
        activeSheetName = nextSheet;
        searchRes = nextRes;
        break;
      }
    }
  }

  const parsed = searchRes.parsedDoc;
  const headers = searchRes.sheetHeaders;
  const mapping = searchRes.sheetMapping;
  const matched = searchRes.matchedCandidate;
  const ambiguousMatches = searchRes.sheetAmbiguous;

  // 多变体或未命中时，绝不从相邻行借图
  if (!matched) {
    return {
      tableId: session.id,
      fileName: session.fileName,
      sheetName: activeSheetName,
      headerRow: session.headerRow,
      query: rawQuery.trim(),
      exactMatch: false,
      ambiguousMatches,
      images: [],
      failedItems: [],
      warnings: ambiguousMatches.length
        ? [`在工作表“${activeSheetName}”中，货号“${rawQuery.trim()}”命中 ${ambiguousMatches.length} 条记录，请选择具体一行再取图。`]
        : [
            `已在工作表“${searchedSheets.join("、")}”全部列中查找，未找到货号“${rawQuery.trim()}”。如果该货号在 WPS 新增的工作表或刚保存修改中，请先在 WPS 按 ⌘S 保存并导出 .xlsx 后点「一键导入」同步最新表格。`,
          ],
    };
  }

  const targetRow1Based = matched.rowNumber;
  const targetRow0Based = targetRow1Based - 1;
  const warnings: string[] = [];
  const failedItems: Array<{ label: string; originUrl?: string; error: string }> = [];
  const rawImages: TableCandidateImage[] = [];

  // 2. 一行一货号：严格只提取起始锚点位于本行（ref.row === targetRow0Based）的内嵌/WPS DISPIMG/浮动图片，
  // 绝不把上一行（其他货号）的图片带入当前货号；若本行图片本身向下跨行超过边界，则醒目提醒人工确认。
  const rowImageRefs = parsed.images
    .filter((ref) => ref.row === targetRow0Based)
    .sort((a, b) => a.column - b.column);

  for (const ref of rowImageRefs) {
    const colName = headers[ref.column] || `第 ${columnLetters(ref.column)} 列`;
    const cellRef = ref.cellRef || `${columnLetters(ref.column)}${targetRow1Based}`;
    if (!parsed.readMedia) continue;
    try {
      const imgBuf = await parsed.readMedia(ref.mediaPath);
      const ext = path.extname(ref.mediaPath) || ".png";
      const clarity = await inspectBufferClarity(imgBuf);
      const indexed = await indexImageBuffer({
        sku: matched.sku || query,
        type: mapping.productImgCols.includes(ref.column)
          ? "product"
          : mapping.modelImgCols.includes(ref.column)
            ? "model"
            : mapping.colorImgCols.includes(ref.column)
              ? "color"
              : "pose",
        buffer: imgBuf,
        ext,
      });
      const url = indexedImageUrl(indexed.imageId);
      const crossRowNote = ref.crossesRows
        ? `跨行浮动图片（覆盖第 ${ref.row + 1}–${(ref.toRow ?? ref.row) + 1} 行），请人工确认归属`
        : undefined;
      if (crossRowNote) warnings.push(`${cellRef}（${colName}）：${crossRowNote}`);
      if (clarity.lowResolution) warnings.push(`${cellRef}（${colName}）：${clarity.clarityNote}`);
      rawImages.push({
        id: `${ref.source}:${cellRef}:${indexed.imageId}`,
        imageId: indexed.imageId,
        url,
        thumbnailUrl: `${url}?thumbnail=480`,
        sourceType: ref.source,
        sourceLabel: ref.source === "dispimg" ? "WPS 内嵌图" : "Excel 表格图",
        columnIndex: ref.column,
        columnName: colName,
        cellRef,
        width: clarity.width,
        height: clarity.height,
        lowResolution: clarity.lowResolution,
        clarityNote: clarity.clarityNote,
        crossesRows: ref.crossesRows,
        crossRowNote,
        suggestedRole: "candidate",
      });
    } catch (error) {
      failedItems.push({
        label: `${cellRef}（${colName}）`,
        error: error instanceof Error ? error.message : "读取表格内嵌图失败",
      });
    }
  }

  // 3. 提取该行单元格里的图片链接（单条链接失效不影响其他可用图片）
  const imageColIndices = new Set([
    ...mapping.productImgCols,
    ...mapping.modelImgCols,
    ...mapping.refImgCols,
    ...mapping.colorImgCols,
  ]);
  for (let colIdx = 0; colIdx < headers.length; colIdx++) {
    const colName = headers[colIdx];
    if (!colName) continue;
    const text = matched.row[colName] || "";
    const urls = extractUrlsFromText(text);
    if (!urls.length) continue;
    // 只从已映射的图片列或明显像图片 URL 的单元格拉取
    for (const remoteUrl of urls) {
      const looksLikeImage =
        imageColIndices.has(colIdx) ||
        /\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(remoteUrl) ||
        /image|img|pic|photo|alicdn|ltwebstatic|shein/i.test(remoteUrl);
      if (!looksLikeImage) continue;
      const cellRef = `${columnLetters(colIdx)}${targetRow1Based}`;
      try {
        const { buffer: imgBuf, ext } = await downloadRemoteImage(remoteUrl);
        const clarity = await inspectBufferClarity(imgBuf);
        const indexed = await indexImageBuffer({
          sku: matched.sku || query,
          type: mapping.productImgCols.includes(colIdx)
            ? "product"
            : mapping.modelImgCols.includes(colIdx)
              ? "model"
              : "pose",
          buffer: imgBuf,
          ext,
        });
        const url = indexedImageUrl(indexed.imageId);
        if (clarity.lowResolution) warnings.push(`${cellRef}（${colName}）：${clarity.clarityNote}`);
        rawImages.push({
          id: `url:${cellRef}:${indexed.imageId}`,
          imageId: indexed.imageId,
          url,
          thumbnailUrl: `${url}?thumbnail=480`,
          sourceType: "url",
          sourceLabel: "表格图片链接",
          columnIndex: colIdx,
          columnName: colName,
          cellRef,
          originUrl: remoteUrl,
          width: clarity.width,
          height: clarity.height,
          lowResolution: clarity.lowResolution,
          clarityNote: clarity.clarityNote,
          suggestedRole: "candidate",
        });
      } catch (error) {
        failedItems.push({
          label: `${cellRef}（${colName}）`,
          originUrl: remoteUrl,
          error: error instanceof Error ? error.message : "图片链接下载失败",
        });
      }
    }
  }

  // 按列顺序排好并自动建议用途
  rawImages.sort((a, b) => (a.columnIndex ?? 999) - (b.columnIndex ?? 999));
  const images = assignSuggestedRoles(rawImages, mapping);

  // 4. 检查是否已存在同货号项目，返回差异对照
  const projects = await listProjects();
  const existing = projects.find(
    (p) => normalizeCode(p.sku) === normalizeCode(matched!.sku || query),
  );

  return {
    tableId: session.id,
    fileName: session.fileName,
    sheetName: activeSheetName,
    headerRow: session.headerRow,
    query: rawQuery.trim(),
    exactMatch: true,
    matchedRow: {
      rowNumber: targetRow1Based,
      sku: matched.sku || query,
      styleCode: matched.styleCode || undefined,
      productName: matched.productName || undefined,
      color: matched.color || undefined,
      cells: matched.row,
    },
    ambiguousMatches: [],
    images,
    failedItems,
    existingProject: existing ? buildExistingProjectDiff(existing) : undefined,
    warnings: [...new Set(warnings)],
  };
}

/**
 * 解析并拉取用户粘贴的一条或多条参考链接（支持直接原图链接 + SHEIN 商品页链接）。
 * 单条链接失效时仅记录错误，完整保留其他可用图片；相同图片按内容哈希复用。
 */
export async function fetchReferenceLinksForWorkbench(
  rawLinks: string[],
  sku = "REF",
): Promise<{
  images: TableCandidateImage[];
  failedItems: Array<{ label: string; originUrl: string; error: string }>;
  sheinProductUrls: string[];
}> {
  const cleaned = [...new Set(rawLinks.map((l) => l.trim()).filter(Boolean))];
  const images: TableCandidateImage[] = [];
  const failedItems: Array<{ label: string; originUrl: string; error: string }> = [];
  const sheinProductUrls: string[] = [];

  for (const link of cleaned) {
    if (!/^https?:\/\//i.test(link)) {
      failedItems.push({ label: link.slice(0, 40), originUrl: link, error: "不是有效的 http/https 链接" });
      continue;
    }

    const isSheinProductPage =
      /shein\.[a-z.]+/i.test(link) && !/\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(link);

    if (isSheinProductPage) {
      sheinProductUrls.push(link);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12_000);
        const res = await fetch(link, {
          signal: controller.signal,
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml",
          },
        }).finally(() => clearTimeout(timer));
        if (!res.ok) {
          throw new Error(`SHEIN 商品页返回 HTTP ${res.status}，可使用工作台内置 SHEIN 找图窗口获取`);
        }
        const html = await res.text();
        // 从 SHEIN 商品页提取 ltwebstatic 高清商品主图
        const foundUrls = [
          ...new Set(
            (html.match(/https?:\/\/img\.ltwebstatic\.com\/images3_pi\/[^"'\s<>\\]+\.(?:jpg|jpeg|png|webp)/gi) || [])
              .filter((u) => !/_thumbnail_|220x293|120x160/i.test(u)),
          ),
        ].slice(0, 8);
        if (!foundUrls.length) {
          throw new Error("未直接从该 SHEIN 商品页提取到高清主图（可能需要人机验证或登录），请改用内置 SHEIN 找图功能或粘贴原图直链");
        }
        for (const [idx, imgUrl] of foundUrls.entries()) {
          try {
            const { buffer, ext } = await downloadRemoteImage(imgUrl);
            const clarity = await inspectBufferClarity(buffer);
            const indexed = await indexImageBuffer({ sku, type: "pose", buffer, ext });
            const localUrl = indexedImageUrl(indexed.imageId);
            images.push({
              id: `shein:${idx}:${indexed.imageId}`,
              imageId: indexed.imageId,
              url: localUrl,
              thumbnailUrl: `${localUrl}?thumbnail=480`,
              sourceType: "shein",
              sourceLabel: `SHEIN 商品页图 ${idx + 1}`,
              originUrl: link,
              width: clarity.width,
              height: clarity.height,
              lowResolution: clarity.lowResolution,
              clarityNote: clarity.clarityNote,
              suggestedRole: idx < 3 ? (`pose_${idx + 1}` as "pose_1" | "pose_2" | "pose_3") : "candidate",
            });
          } catch (err) {
            failedItems.push({
              label: `SHEIN 主图 ${idx + 1}`,
              originUrl: imgUrl,
              error: err instanceof Error ? err.message : "下载失败",
            });
          }
        }
      } catch (error) {
        failedItems.push({
          label: "SHEIN 商品页",
          originUrl: link,
          error: error instanceof Error ? error.message : "读取 SHEIN 商品页失败",
        });
      }
      continue;
    }

    // 普通原图直链
    try {
      const { buffer, ext } = await downloadRemoteImage(link);
      const clarity = await inspectBufferClarity(buffer);
      const indexed = await indexImageBuffer({ sku, type: "pose", buffer, ext });
      const localUrl = indexedImageUrl(indexed.imageId);
      images.push({
        id: `link:${indexed.imageId}`,
        imageId: indexed.imageId,
        url: localUrl,
        thumbnailUrl: `${localUrl}?thumbnail=480`,
        sourceType: "url",
        sourceLabel: "粘贴原图链接",
        originUrl: link,
        width: clarity.width,
        height: clarity.height,
        lowResolution: clarity.lowResolution,
        clarityNote: clarity.clarityNote,
        suggestedRole: "candidate",
      });
    } catch (error) {
      failedItems.push({
        label: link.slice(0, 48),
        originUrl: link,
        error: error instanceof Error ? error.message : "图片链接拉取失败",
      });
    }
  }

  return { images, failedItems, sheinProductUrls };
}

/**
 * 将 /api/image-index/... 或 /api/files/... 素材持久化为正式的 /api/files/<SKU>/source/... 文件（按内容哈希去重）。
 */
async function materializeToFormalAsset(
  sku: string,
  slotPrefix: string,
  sourceUrl: string,
): Promise<string> {
  // 已经是本项目正式素材且文件存在时直接复用
  if (sourceUrl.startsWith(`/api/files/${encodeURIComponent(sku)}/`) || sourceUrl.startsWith(`/api/files/${safeSegment(sku)}/`)) {
    if (await storedOutputExists(sourceUrl)) return sourceUrl;
  }

  let buffer: Buffer;
  let ext = ".jpg";
  if (sourceUrl.startsWith("/api/image-index/")) {
    const imageId = sourceUrl.slice("/api/image-index/".length).split("?")[0];
    const entry = await getIndexedImage(imageId);
    if (!entry) throw new Error(`表格索引图片不存在：${imageId}`);
    buffer = await fs.readFile(entry.filePath);
    ext = path.extname(entry.filePath) || ".jpg";
  } else if (sourceUrl.startsWith("/api/files/")) {
    buffer = await localImage(sourceUrl);
    ext = path.extname(sourceUrl.split("?")[0]) || ".jpg";
  } else {
    throw new Error(`不支持的素材地址：${sourceUrl}`);
  }

  const hash = crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 12);
  const fileName = `${safeSegment(slotPrefix)}-${hash}${ext.toLowerCase()}`;
  const expectedUrl = `/api/files/${safeSegment(sku)}/source/${fileName}`;
  if (await storedOutputExists(expectedUrl)) {
    return expectedUrl;
  }
  return saveOutput(sku, "source", fileName, buffer);
}

export type ApplyTableAssetsInput = {
  sku: string;
  productName?: string;
  projectId?: string;
  productImage?: string;
  modelImage?: string;
  poseImages?: Array<string | undefined>;
  colorReferenceImage?: string;
  /** 用户明确同意覆盖的槽位集合（默认不覆盖已确认的槽位） */
  replaceSlots?: Array<"product" | "model" | "pose_1" | "pose_2" | "pose_3" | "color">;
  tableSource?: {
    tableId?: string;
    fileName?: string;
    sheetName?: string;
    rowNumber?: number;
  };
};

/**
 * 将用户确认分配的表格/链接/姿势库/SHEIN 素材保存为正式 `/api/files/...` 素材并写入项目。
 * 已有项目只更新用户允许的槽位，绝不误覆盖已确认的商品图、姿势或历史成片。
 */
export async function applyTableAssetsToProject(input: ApplyTableAssetsInput): Promise<{
  project: Project;
  applied: {
    garmentImage?: string;
    modelReferenceImage?: string;
    poseReferenceImages: string[];
    colorReferenceImage?: string;
  };
  skippedConfirmedSlots: string[];
}> {
  const sku = input.sku.trim();
  if (!sku) throw new Error("缺少有效货号");

  let project = input.projectId ? await getProject(input.projectId) : undefined;
  if (!project) {
    const all = await listProjects();
    project = all.find((p) => normalizeCode(p.sku) === normalizeCode(sku));
  }
  const existed = Boolean(project);
  if (!project) {
    project = await createProject({
      sku,
      productName: input.productName?.trim() || sku,
      productType: "套装",
    });
  }

  const replaceSet = new Set(input.replaceSlots || []);
  const skippedConfirmedSlots: string[] = [];
  const nextAssets = { ...project.assets };

  // 1. 商品参考图（已确认资料且未显式勾选替换时保护原图）
  if (input.productImage) {
    const isProtected = existed && Boolean(project.confirmedGarmentSpec) && !replaceSet.has("product");
    if (isProtected) {
      skippedConfirmedSlots.push("商品参考图（已确认服装资料）");
    } else {
      const formal = await materializeToFormalAsset(project.sku, "table-garment", input.productImage);
      nextAssets.garmentImage = formal;
    }
  }

  // 2. 换装模特图
  if (input.modelImage) {
    const isProtected = existed && Boolean(project.confirmedTryonImage) && !replaceSet.has("model");
    if (isProtected) {
      skippedConfirmedSlots.push("换装模特图（已有已确认换装图）");
    } else {
      const formal = await materializeToFormalAsset(project.sku, "table-model", input.modelImage);
      nextAssets.modelReferenceImage = formal;
      nextAssets.modelImage = formal;
    }
  }

  // 3. 姿势与场景参考 01 / 02 / 03
  const currentPoses = Array.from({ length: 3 }, (_, idx) => nextAssets.poseReferenceImages?.[idx] || "");
  if (input.poseImages?.length) {
    for (let idx = 0; idx < 3; idx++) {
      const candidateUrl = input.poseImages[idx];
      if (!candidateUrl) continue;
      const slotKey = `pose_${idx + 1}` as "pose_1" | "pose_2" | "pose_3";
      const hasConfirmedPose = existed && Boolean(project.confirmedPoseImages?.[idx]);
      if (hasConfirmedPose && !replaceSet.has(slotKey)) {
        skippedConfirmedSlots.push(`姿势 0${idx + 1}（已有已确认姿势图）`);
        continue;
      }
      currentPoses[idx] = await materializeToFormalAsset(
        project.sku,
        `pose-reference-${idx + 1}`,
        candidateUrl,
      );
    }
    if (currentPoses.some(Boolean)) {
      nextAssets.poseReferenceImages = currentPoses;
    }
  }

  // 4. 颜色参考图
  if (input.colorReferenceImage) {
    const isProtected =
      existed &&
      Boolean(project.assets.colorReferenceCropImage || project.assets.colorReferenceImage) &&
      !replaceSet.has("color");
    if (isProtected) {
      skippedConfirmedSlots.push("颜色参考图");
    } else {
      const formal = await materializeToFormalAsset(
        project.sku,
        "table-color-ref",
        input.colorReferenceImage,
      );
      nextAssets.colorReferenceImage = formal;
    }
  }

  const updated = await updateProject(project.id, {
    assets: nextAssets,
    ...(input.tableSource?.fileName
      ? {
          spreadsheetSource: {
            importId: input.tableSource.tableId || crypto.randomUUID(),
            fileName: input.tableSource.fileName,
            sheetName: input.tableSource.sheetName || "Sheet1",
            rowNumber: input.tableSource.rowNumber || 1,
            importedAt: new Date().toISOString(),
          },
        }
      : {}),
  });

  return {
    project: updated,
    applied: {
      garmentImage: nextAssets.garmentImage,
      modelReferenceImage: nextAssets.modelReferenceImage,
      poseReferenceImages: (nextAssets.poseReferenceImages || []).filter(Boolean),
      colorReferenceImage: nextAssets.colorReferenceImage,
    },
    skippedConfirmedSlots,
  };
}
