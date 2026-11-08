import "server-only";
import crypto from "node:crypto";
import type { GarmentDetailReference } from "@/lib/db";
import { localImage, saveOutput, storedOutputExists } from "./storage";
import { safeSegment } from "./validators";
import { composeGarmentDetailReferenceBoard, GARMENT_DETAIL_BOARD_VERSION } from "./garment-detail-reference-board-compose";

function boardUrl(sku: string, filename: string) {
  return `/api/files/${[
    safeSegment(sku),
    "source",
    "detail-reference-boards",
    filename,
  ]
    .map(encodeURIComponent)
    .join("/")}`;
}

export async function ensureGarmentDetailReferenceBoard(
  sku: string,
  references: GarmentDetailReference[],
) {
  if (!references.length) throw new Error("没有可合成的服装细节参考图");
  const entries = await Promise.all(
    references.map(async (reference) => ({
      reference,
      image: await localImage(reference.image),
    })),
  );
  const signature = crypto.createHash("sha256");
  signature.update(GARMENT_DETAIL_BOARD_VERSION);
  for (const { reference, image } of entries) {
    signature.update(reference.role);
    signature.update("\0");
    signature.update(reference.label);
    signature.update("\0");
    signature.update(image);
  }
  const filename = `detail-reference-board-${signature.digest("hex").slice(0, 20)}.jpg`;
  const cached = boardUrl(sku, filename);
  if (await storedOutputExists(cached)) return cached;
  const board = await composeGarmentDetailReferenceBoard(entries);
  return saveOutput(sku, "source/detail-reference-boards", filename, board);
}
