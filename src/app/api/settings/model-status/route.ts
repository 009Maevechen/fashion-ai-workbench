import { NextResponse } from "next/server";
import {
  collectOverdueAlerts,
  providerEffectiveImageState,
  WORKFLOW_DISPLAY_LABELS,
} from "@/lib/ai/provider-model-status";
import { getWorkflowRuntimeSummary, listApiProviders } from "@/lib/ai/provider-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const [providers, runtime] = await Promise.all([listApiProviders(), getWorkflowRuntimeSummary()]);
  const overdueAlerts = collectOverdueAlerts(providers, runtime);
  return NextResponse.json({
    providers: providers.map((provider) => {
      const effective = providerEffectiveImageState(provider);
      return {
        name: provider.name,
        type: provider.type,
        enabled: provider.enabled,
        configured: Boolean(provider.enabled && provider.hasApiKey),
        lastTestStatus: effective.status,
        lastError: effective.error,
        overdue: effective.overdue,
      };
    }),
    workflows: Object.entries(runtime).map(([key, value]) => ({
      key,
      label: WORKFLOW_DISPLAY_LABELS[key] || key,
      primary: { ...value.primary },
      fallback: { ...value.fallback },
    })),
    runtime,
    overdueAlerts,
  });
}
