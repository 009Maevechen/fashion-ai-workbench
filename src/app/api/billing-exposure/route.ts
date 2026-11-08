import { NextResponse } from "next/server";
import { listModelRunRecords } from "@/lib/model-runs";
import {
  buildBillingLedger,
  inFlightWarningText,
  ledgerToCsv,
  recentInFlightExposure,
  type LedgerSource,
} from "@/lib/billing-exposure";

/**
 * GET /api/billing-exposure
 *   默认返回“可能已扣费”清单；?format=csv 下载 CSV；
 *   ?providerId=&modelId= 额外返回该模型最近是否有可能仍在服务商处生成的失败请求。
 * 只读，不触发任何生图调用。
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const records = (await listModelRunRecords(2000)) as LedgerSource[];
    if (url.searchParams.get("format") === "csv") {
      const csv = ledgerToCsv(buildBillingLedger(records, 500));
      return new NextResponse(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="billing-exposure.csv"',
          "Cache-Control": "no-store",
        },
      });
    }
    const providerId = url.searchParams.get("providerId");
    const modelId = url.searchParams.get("modelId");
    const inFlight =
      providerId && modelId
        ? recentInFlightExposure(records, { providerId, modelId })
        : undefined;
    return NextResponse.json(
      {
        rows: buildBillingLedger(records, 100),
        inFlight: inFlight
          ? { warning: inFlightWarningText(inFlight), recordId: inFlight.id, modelId: inFlight.modelId }
          : null,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取扣费记录失败" },
      { status: 500 },
    );
  }
}
