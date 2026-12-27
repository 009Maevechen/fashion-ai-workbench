import { NextResponse } from "next/server";
import {
  lookupSkuInTable,
  updateTableSessionConfig,
  type TableColumnMapping,
} from "@/lib/table-sku-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ tableId: string }> },
) {
  try {
    const { tableId } = await context.params;
    const body = (await request.json()) as {
      sheetName?: string;
      headerRow?: number;
      mapping?: TableColumnMapping;
    };
    const updated = await updateTableSessionConfig(tableId, {
      sheetName: body.sheetName,
      headerRow: body.headerRow,
      mapping: body.mapping,
    });
    return NextResponse.json(updated);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "更新表格配置失败" },
      { status: 400 },
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ tableId: string }> },
) {
  try {
    const { tableId } = await context.params;
    const body = (await request.json()) as {
      query?: string;
      sheetName?: string;
      headerRow?: number;
      mapping?: TableColumnMapping;
      selectedRowNumber?: number;
    };
    const query = (body.query || "").trim();
    if (!query && !body.selectedRowNumber) {
      return NextResponse.json({ error: "请输入货号或完整 SKU" }, { status: 400 });
    }
    const result = await lookupSkuInTable(tableId, query, {
      sheetName: body.sheetName,
      headerRow: body.headerRow,
      mapping: body.mapping,
      selectedRowNumber: body.selectedRowNumber,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "表格查图失败" },
      { status: 400 },
    );
  }
}
