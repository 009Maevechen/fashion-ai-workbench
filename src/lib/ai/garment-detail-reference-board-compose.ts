import sharp from "sharp";
import type { GarmentDetailReference } from "@/lib/db";
import { MAX_INPUT_DIMENSION, MAX_INPUT_PIXELS, rotatedDimensions } from "@/lib/image-limits";

export const GARMENT_DETAIL_BOARD_VERSION = "detail-board-v2-adaptive";
const PADDING = 12;
const TITLE_HEIGHT = 52;

/** 在最终送模的 2048px 上限内规划，不把竖图强塞进 414px 高的横向格子。 */
function boardLayout(sizes: Array<{ width: number; height: number }>) {
  const plans = Array.from({ length: Math.min(4, sizes.length) }, (_, index) => {
    const columns = index + 1;
    const rows = Math.ceil(sizes.length / columns);
    const tileWidth = Math.floor(MAX_INPUT_DIMENSION / columns);
    const imageWidth = tileWidth - PADDING * 2;
    const naturalHeights = Array.from({ length: rows }, (_, row) =>
      Math.max(...sizes.slice(row * columns, (row + 1) * columns).map(
        (size) => Math.min(1, imageWidth / size.width) * size.height,
      )),
    );
    const availableHeight = MAX_INPUT_DIMENSION - rows * (TITLE_HEIGHT + PADDING * 2);
    const scale = Math.min(1, availableHeight / naturalHeights.reduce((sum, height) => sum + height, 0));
    const imageHeights = naturalHeights.map((height) => Math.max(1, Math.floor(height * scale)));
    // 选送模后仍保留最多真实图像像素的布局，标题和留白不计入评分。
    const score = sizes.reduce((sum, size, tileIndex) => {
      const factor = Math.min(1, imageWidth / size.width, imageHeights[Math.floor(tileIndex / columns)] / size.height);
      return sum + size.width * size.height * factor * factor;
    }, 0);
    return { columns, tileWidth, imageWidth, imageHeights, score };
  });
  return plans.sort((left, right) => right.score - left.score)[0];
}

function escapeSvgText(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 纯图片合成函数单独保留，便于不触碰真实素材目录即可做像素级测试。 */
export async function composeGarmentDetailReferenceBoard(
  entries: Array<{ reference: GarmentDetailReference; image: Buffer }>,
) {
  if (!entries.length) throw new Error("没有可合成的服装细节参考图");
  if (entries.length > 8) throw new Error("服装细节参考图不能超过八张");
  const sizes = await Promise.all(entries.map(({ image }) => rotatedDimensions(image)));
  const { columns, tileWidth, imageWidth, imageHeights } = boardLayout(sizes);
  const rowHeights = imageHeights.map((height) => height + TITLE_HEIGHT + PADDING * 2);
  const rowTops = rowHeights.map((_, row) => rowHeights.slice(0, row).reduce((sum, height) => sum + height, 0));
  const tiles = await Promise.all(
    entries.map(async ({ reference, image }, index) => {
      const row = Math.floor(index / columns);
      const normalized = await sharp(image, {
        failOn: "error",
        animated: false,
        limitInputPixels: MAX_INPUT_PIXELS,
      })
        .rotate()
        .resize({
          width: imageWidth,
          height: imageHeights[row],
          fit: "inside",
          withoutEnlargement: true,
        })
        .flatten({ background: "#ffffff" })
        .png()
        .toBuffer({ resolveWithObject: true });
      const rawTitle = `${index + 1}. ${reference.role} · ${reference.label}`;
      const titleLimit = Math.max(12, Math.floor(imageWidth / 22));
      const title = rawTitle.length > titleLimit ? `${rawTitle.slice(0, titleLimit - 1)}…` : rawTitle;
      const titleSvg = Buffer.from(
        `<svg width="${tileWidth}" height="${TITLE_HEIGHT}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f0edff"/><text x="12" y="34" font-family="Arial, PingFang SC, Microsoft YaHei, sans-serif" font-size="21" font-weight="700" fill="#28233f">${escapeSvgText(title)}</text></svg>`,
      );
      const tileLeft = (index % columns) * tileWidth;
      return [
        { input: titleSvg, left: tileLeft, top: rowTops[row] },
        {
          input: normalized.data,
          left: tileLeft + PADDING + Math.floor((imageWidth - normalized.info.width) / 2),
          top: rowTops[row] + TITLE_HEIGHT + PADDING + Math.floor((imageHeights[row] - normalized.info.height) / 2),
        },
      ];
    }),
  );
  return sharp({
    create: {
      width: columns * tileWidth,
      height: rowHeights.reduce((sum, height) => sum + height, 0),
      channels: 3,
      background: "#ffffff",
    },
  })
    .composite(tiles.flat())
    .jpeg({ quality: 94, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();
}
