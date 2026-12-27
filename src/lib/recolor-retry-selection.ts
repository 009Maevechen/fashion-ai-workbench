import type { Job, TargetColor } from "./db";
import { confirmedColorResults, displayRecolorResultForSlot } from "./recolor-collection";

export type CrossColorRetrySelection = Record<string, number[]>;

export function toggleRetrySlotSelection(
  selection: CrossColorRetrySelection,
  colorId: string,
  slot: number,
): CrossColorRetrySelection {
  const current = selection[colorId] || [];
  const nextSlots = current.includes(slot)
    ? current.filter((item) => item !== slot)
    : [...current, slot].sort((a, b) => a - b);
  if (!nextSlots.length) {
    const rest = { ...selection };
    delete rest[colorId];
    return rest;
  }
  return { ...selection, [colorId]: nextSlots };
}

export function totalRetrySlotCount(selection: CrossColorRetrySelection): number {
  return Object.values(selection).reduce((sum, slots) => sum + slots.length, 0);
}

export function orderedRetryPlans(
  colors: TargetColor[],
  selection: CrossColorRetrySelection,
): Array<{ color: TargetColor; slots: number[] }> {
  return colors
    .map((color) => ({
      color,
      slots: [...new Set(selection[color.id] || [])].sort((a, b) => a - b),
    }))
    .filter((plan) => plan.slots.length > 0);
}

/**
 * 在对某个色款的指定槽位（retrySlots）发起重试时，自动从同一色款“未被勾选重做”的其余姿势中，
 * 挑选质量最好的一张已生成图片作为同款设计/颜色锚定参考图：
 * 优先级：人工已确认图 > 质检通过图(success/PASS) > 其余已有可用成片。
 */
export function pickSiblingAnchorForRetry(
  color: TargetColor,
  retrySlots: number[],
  jobs: Job[],
  expectedCount: number,
): string | undefined {
  const retrySet = new Set(retrySlots);
  const confirmed = confirmedColorResults(color);
  let best: { url: string; priority: number; slot: number } | undefined;

  for (let slot = 1; slot <= expectedCount; slot += 1) {
    if (retrySet.has(slot)) continue;
    const confirmedUrl = confirmed[slot - 1];
    if (confirmedUrl) {
      if (!best || 3 > best.priority) {
        best = { url: confirmedUrl, priority: 3, slot };
      }
      continue;
    }
    const displayed = displayRecolorResultForSlot(color, jobs, slot);
    if (!displayed.url) continue;
    const status = displayed.job?.status;
    if (status === "failed" || status === "interrupted") continue;
    const priority =
      status === "confirmed" ||
      (status === "success" && displayed.job?.qcStatus !== "FAIL")
        ? 2
        : 1;
    if (!best || priority > best.priority) {
      best = { url: displayed.url, priority, slot };
    }
  }

  return best?.url;
}
