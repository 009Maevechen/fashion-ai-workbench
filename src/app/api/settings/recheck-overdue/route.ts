import { NextResponse } from "next/server";
import {
  classifyProviderModelError,
  collectOverdueAlerts,
  isOverdueBalanceError,
} from "@/lib/ai/provider-model-status";
import {
  getWorkflowRuntimeSummary,
  listApiProviders,
  updateProviderTestResult,
} from "@/lib/ai/provider-settings";
import { testProviderImage } from "@/lib/ai/provider-test";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    verifyLive?: boolean;
  };
  let [providers, runtime] = await Promise.all([
    listApiProviders(),
    getWorkflowRuntimeSummary(),
  ]);
  let overdueAlerts = collectOverdueAlerts(providers, runtime);

  if (overdueAlerts.length === 0) {
    return NextResponse.json({
      ok: true,
      cleared: true,
      overdueAlerts: [],
      overallStatus: "已恢复",
      message: "已确认服务商账号正常，欠费提醒已自动清除。",
    });
  }

  if (!body.verifyLive) {
    return NextResponse.json({
      ok: false,
      cleared: false,
      needsLiveCheck: true,
      overdueAlerts,
      message: "当前仍有历史欠费拦截记录，可点击确认发一次实时生图校验。",
    });
  }

  const failures: string[] = [];
  for (const alert of overdueAlerts) {
    const provider = providers.find((item) => item.name === alert.providerName);
    if (!provider || !provider.enabled) continue;
    const overdueWorkflowEntry = Object.values(runtime).find(
      (entry) =>
        entry?.primary?.configured &&
        entry.primary.providerId === provider.id &&
        entry.primary.usable === false &&
        isOverdueBalanceError(
          entry.primary.accessError || entry.primary.error,
        ),
    );
    const targetModel =
      overdueWorkflowEntry?.primary?.model ||
      provider.imageModel ||
      provider.defaultModel;
    try {
      await testProviderImage(provider.id, targetModel);
      await updateProviderTestResult(
        provider.id,
        "image",
        "success",
        undefined,
        undefined,
        targetModel,
      );
    } catch (error) {
      const cause =
        error instanceof Error ? error : new Error("实测验证失败");
      const status = classifyProviderModelError(cause);
      await updateProviderTestResult(
        provider.id,
        "image",
        status,
        cause.message,
        undefined,
        targetModel,
      ).catch(() => undefined);
      failures.push(`${provider.name}：${cause.message}`);
    }
  }

  [providers, runtime] = await Promise.all([
    listApiProviders(),
    getWorkflowRuntimeSummary(),
  ]);
  overdueAlerts = collectOverdueAlerts(providers, runtime);

  return NextResponse.json({
    ok: overdueAlerts.length === 0,
    cleared: overdueAlerts.length === 0,
    overdueAlerts,
    message:
      overdueAlerts.length === 0
        ? "已实时校验通过，确认充值成功，欠费提醒已清除。"
        : failures[0] || "实测仍未通过，请确认服务商控制台余额已到账后再试。",
  });
}
