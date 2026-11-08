import sharp from "sharp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveProductAnalysisModel } from "@/lib/ai/provider-settings";
import { downloadAllowlistedImage, toDataUrl } from "@/lib/ai/storage";
import { requestVisionJson } from "@/lib/ai/vision-chat";
import { filterModelReferenceCandidates } from "@/lib/shein-model-reference-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const galleryImage = z.object({
  view: z.number().int().positive(),
  original: z.string().url().max(1200),
  fallback: z.string().url().max(1200),
  alt: z.string().max(500),
});
const candidateSchema = z.object({
  productUrl: z.string().url().max(1500),
  productTitle: z.string().min(5).max(500),
  salesText: z.string().max(80),
  observedAt: z.string().datetime(),
  gallery: z.array(galleryImage).min(3).max(8),
  categoryMatch: z.enum(["exact_type", "similar_type"]).optional(),
  matchedTypeLabel: z.string().max(200).optional(),
});
const inputSchema = z.object({
  candidates: z.array(candidateSchema).min(3).max(12),
  count: z.union([z.literal(3), z.literal(4)]),
});

type Tile = { buffer: Buffer; candidateIndex: number; imageIndex: number };

async function downloadPreview(image: z.infer<typeof galleryImage>) {
  let lastError: unknown;
  for (const url of [...new Set([image.fallback, image.original])]) {
    try {
      return (await downloadAllowlistedImage(url, ["img.ltwebstatic.com"])).buffer;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("SHEIN 图片下载失败");
}

async function makeCandidateSheet(tiles: Tile[], candidateCount: number) {
  const tileWidth = 160;
  const tileHeight = 220;
  const layers: sharp.OverlayOptions[] = [];
  for (const tile of tiles) {
    const x = tile.imageIndex * tileWidth;
    const y = tile.candidateIndex * tileHeight;
    layers.push({
      input: await sharp(tile.buffer).resize(150, 190, { fit: "contain", background: "white" }).jpeg({ quality: 76 }).toBuffer(),
      left: x + 5,
      top: y + 26,
    });
    layers.push({
      input: Buffer.from(`<svg width="160" height="24"><rect width="160" height="24" fill="white"/><text x="8" y="18" font-family="sans-serif" font-size="16" fill="black">${tile.candidateIndex + 1}-${tile.imageIndex + 1}</text></svg>`),
      left: x,
      top: y,
    });
  }
  return sharp({ create: { width: tileWidth * 8, height: tileHeight * candidateCount, channels: 3, background: "white" } })
    .composite(layers)
    .jpeg({ quality: 78 })
    .toBuffer();
}

export async function POST(request: Request) {
  try {
    const input = inputSchema.parse(await request.json());
    const tiles: Tile[] = [];
    for (let candidateIndex = 0; candidateIndex < input.candidates.length; candidateIndex++) {
      const candidate = input.candidates[candidateIndex];
      const downloaded = await Promise.all(candidate.gallery.map(async (image, imageIndex) => {
        try {
          return { buffer: await downloadPreview(image), candidateIndex, imageIndex };
        } catch {
          return undefined;
        }
      }));
      for (const tile of downloaded) if (tile) tiles.push(tile);
    }
    const downloadable = new Set(tiles.map(tile => tile.candidateIndex)).size;
    if (downloadable < 3) throw new Error("SHEIN 候选中可读取的商品主图不足三组，请重新查找");

    const runtime = await resolveProductAnalysisModel();
    const sheet = await makeCandidateSheet(tiles, input.candidates.length);
    const response = await requestVisionJson(
      runtime,
      toDataUrl(sheet),
      "你是服装电商模特图审核员。只判断每张商品图是否是可用于换装或姿势参考的真人模特照片。",
      `图中每一行是一组 SHEIN 商品，编号格式为“候选号-图片号”。逐组找出真人模特清楚穿着该商品、人物与服装主体足够完整的照片；排除白底单品、平铺、挂拍、局部细节、尺码图、拼接图、视频封面、买家截图和没有真人模特的图片。每组按适合作为换装主图及姿势差异的优先顺序返回所有合格图片编号。只有至少 ${input.count} 张合格模特图的商品才可出现在 groups 中。返回 JSON：{"groups":[{"candidate":1,"indices":[1,2,3,4]}]}。candidate 和 indices 都使用图上从 1 开始的编号；不要把不同商品的图片混在一组。`,
    );
    const candidates = filterModelReferenceCandidates(input.candidates, response, input.count);
    if (candidates.length < 3) {
      throw new Error(`已检查 ${input.candidates.length} 组同类或相似商品，但只有 ${candidates.length} 组含至少${input.count === 4 ? "四" : "三"}张可用模特主图；白底单品图不会作为姿势参考，请重新查找或手动上传`);
    }
    return NextResponse.json({ candidates: candidates.slice(0, 3) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "SHEIN 候选模特图检查失败" }, { status: 400 });
  }
}
