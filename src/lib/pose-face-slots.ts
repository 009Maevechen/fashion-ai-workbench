export type PoseFaceSlots = [boolean, boolean, boolean];

export function normalizePoseFaceSlots(
  faces: readonly (boolean | null | undefined)[] | undefined,
  fallback: boolean,
): PoseFaceSlots {
  return [faces?.[0] ?? fallback, faces?.[1] ?? fallback, faces?.[2] ?? fallback];
}

export function updatePoseFaceSlot(
  faces: readonly (boolean | null | undefined)[] | undefined,
  fallback: boolean,
  slot: number,
  visible: boolean,
): PoseFaceSlots {
  const next = normalizePoseFaceSlots(faces, fallback);
  if (slot >= 1 && slot <= 3) next[slot - 1] = visible;
  return next;
}
