export type SheinGalleryImage = {
  view: number;
  original: string;
  fallback: string;
  alt: string;
};

export type SheinCandidateWithGallery = {
  gallery: SheinGalleryImage[];
};

type ValidationGroup = {
  candidate?: unknown;
  indices?: unknown;
};

function groupsFrom(response: unknown): ValidationGroup[] {
  if (!response || typeof response !== "object") return [];
  const groups = (response as { groups?: unknown }).groups;
  return Array.isArray(groups) ? groups.filter(group => Boolean(group) && typeof group === "object") : [];
}

export function filterModelReferenceCandidates<T extends SheinCandidateWithGallery>(
  candidates: T[],
  response: unknown,
  count: 3 | 4,
) {
  const approved = new Map<number, number[]>();
  for (const group of groupsFrom(response)) {
    if (!Number.isInteger(group.candidate)) continue;
    const candidateIndex = group.candidate as number;
    const candidate = candidates[candidateIndex - 1];
    if (!candidate || !Array.isArray(group.indices)) continue;
    const indices = [...new Set(group.indices.filter((index): index is number =>
      Number.isInteger(index) && index >= 1 && index <= candidate.gallery.length,
    ))];
    if (indices.length >= count) approved.set(candidateIndex, indices);
  }

  return candidates.flatMap((candidate, index) => {
    const indices = approved.get(index + 1);
    if (!indices) return [];
    return [{
      ...candidate,
      gallery: indices.map(imageIndex => candidate.gallery[imageIndex - 1]),
    }];
  });
}
