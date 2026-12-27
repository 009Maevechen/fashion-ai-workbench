import { NextResponse } from "next/server";
import { listTableSessions, saveUploadedTableSession } from "@/lib/table-sku-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function detectOnlineSheetPlatform(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes("feishu.cn") || lower.includes("larksuite.com")) return "飞书表格";
  if (lower.includes("docs.qq.com")) return "腾讯文档";
  if (lower.includes("kdocs.cn") || lower.includes("wps.cn")) return "金山/WPS 在线表格";
  if (lower.includes("dingtalk.com")) return "钉钉在线表格";
  if (lower.includes("docs.google.com/spreadsheets")) return "Google Sheets";
  return "在线表格";
}

function toDownloadableSheetUrl(rawUrl: string): { fetchUrl: string; suggestedName: string } {
  const googleMatch = rawUrl.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/i);
  if (googleMatch) {
    return {
      fetchUrl: `https://docs.google.com/spreadsheets/d/${googleMatch[1]}/export?format=xlsx`,
      suggestedName: `google-sheet-${googleMatch[1].slice(0, 8)}.xlsx`,
    };
  }
  const cleanPath = rawUrl.split("?")[0];
  const extMatch = cleanPath.match(/\.(xlsx|xlsm|xls|csv)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : "xlsx";
  return {
    fetchUrl: rawUrl,
    suggestedName: `online-table.${ext}`,
  };
}

export async function GET() {
  try {
    const sessions = await listTableSessions();
    return NextResponse.json({ sessions });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取表格记录失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") || "";

    // 1. 在线表格链接导入（公开可直下则转为正式表格会话；需登录/无权限/仅预览时返回真实原因与 .xlsx 导出引导）
    if (contentType.includes("application/json")) {
      const body = (await request.json().catch(() => ({}))) as { onlineUrl?: string };
      const onlineUrl = body.onlineUrl?.trim() || "";
      if (!onlineUrl || !/^https?:\/\//i.test(onlineUrl)) {
        return NextResponse.json(
          { error: "请输入有效的 http/https 在线表格链接" },
          { status: 400 },
        );
      }
      const platform = detectOnlineSheetPlatform(onlineUrl);
      const { fetchUrl, suggestedName } = toDownloadableSheetUrl(onlineUrl);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      let res: Response;
      try {
        res = await fetch(fetchUrl, {
          signal: controller.signal,
          redirect: "follow",
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
          },
        });
      } catch (err) {
        clearTimeout(timer);
        return NextResponse.json(
          {
            error: `无法访问该${platform}链接：${err instanceof Error ? err.message : "网络超时或连接被拒绝"}`,
            platform,
            reasonCode: "network_error",
            fallbackHint: "请在该表格中导出为 .xlsx 文件后上传，或直接上传商品原图。",
          },
          { status: 422 },
        );
      } finally {
        clearTimeout(timer);
      }

      if (res.status === 401 || res.status === 403) {
        return NextResponse.json(
          {
            error: `该${platform}链接需要登录或无访问权限（HTTP ${res.status}），无法直接读取原表格与原图。`,
            platform,
            reasonCode: "auth_required",
            fallbackHint: "请在浏览器中打开该表格，选择「导出为 .xlsx」后上传到这里，即可提取表格内嵌原图。",
          },
          { status: 422 },
        );
      }
      if (res.status === 404 || res.status === 410) {
        return NextResponse.json(
          {
            error: `该${platform}链接已失效或不存在（HTTP ${res.status}）。`,
            platform,
            reasonCode: "expired_or_not_found",
            fallbackHint: "请确认链接有效，或改用本地 .xlsx 表格上传。",
          },
          { status: 422 },
        );
      }
      if (!res.ok) {
        return NextResponse.json(
          {
            error: `${platform}返回 HTTP ${res.status}，暂时无法直接读取。`,
            platform,
            reasonCode: "http_error",
            fallbackHint: "建议导出为 .xlsx 后上传，避免受在线预览权限限制。",
          },
          { status: 422 },
        );
      }

      const respContentType = (res.headers.get("content-type") || "").toLowerCase();
      const buffer = Buffer.from(await res.arrayBuffer());
      const looksLikeHtml =
        respContentType.includes("text/html") ||
        buffer.subarray(0, 256).toString("utf8").trimStart().toLowerCase().startsWith("<!doctype") ||
        buffer.subarray(0, 256).toString("utf8").trimStart().toLowerCase().startsWith("<html");

      if (looksLikeHtml) {
        return NextResponse.json(
          {
            error: `该${platform}链接返回的是登录页或仅在线预览页面，无法直接提取单元格原图。`,
            platform,
            reasonCode: "login_or_preview_only",
            fallbackHint: "请在在线表格中点击「文件 → 导出为 Excel (.xlsx)」后上传本地文件，或直接粘贴原图链接 / 上传原图。",
          },
          { status: 422 },
        );
      }

      const result = await saveUploadedTableSession(buffer, suggestedName);
      return NextResponse.json(result);
    }

    // 2. 本地 WPS / Excel / CSV 文件上传
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "请先选择 .xlsx / .xlsm / .csv 表格文件" }, { status: 400 });
    }
    const sheetName = typeof formData.get("sheetName") === "string" ? String(formData.get("sheetName")).trim() : undefined;
    const headerRowRaw = formData.get("headerRow");
    const headerRow = headerRowRaw ? Number(headerRowRaw) : undefined;
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await saveUploadedTableSession(buffer, file.name || "table.xlsx", {
      sheetName: sheetName || undefined,
      headerRow: headerRow && Number.isFinite(headerRow) ? headerRow : undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "表格导入失败" },
      { status: 400 },
    );
  }
}
