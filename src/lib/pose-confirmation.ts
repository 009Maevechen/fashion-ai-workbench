export type PoseSlotImage = { slot?: number; outputImages: string[] };

export function mergeConfirmedPoseImages(
  existing: string[],
  jobs: PoseSlotImage[],
  selections: Array<{ slot: number; url: string }>,
) {
  const bySlot = new Map<number, string>();
  existing.filter(Boolean).forEach((url, index) => {
    const slot = jobs.find((job) => job.outputImages.includes(url))?.slot;
    bySlot.set(slot && slot >= 1 && slot <= 3 ? slot : index + 1, url);
  });
  selections.forEach(({ slot, url }) => bySlot.set(slot, url));
  return [1, 2, 3].map((slot) => bySlot.get(slot) || "").filter(Boolean);
}
