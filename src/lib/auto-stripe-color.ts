import { colorDistance, readableColorName } from "./color-palette";
import { sampleStripeColor } from "./stripe-color-sample";

type Box = { x: number; y: number; width: number; height: number };
type StripeRegion = { part: string; colorName: string; hex: string; confidence: number };
const isStripe = (part: string) => /条纹|stripe/i.test(part);

export function resolveAutoStripeColor(
  image: { data: Uint8Array; width: number; height: number },
  color: { hex: string; trimPart: string; trimHex: string; colorRegions: StripeRegion[]; boundingBox: Box; stripeSampleBoxes: Box[] },
) {
  const stripes = color.colorRegions.filter(({ part }) => isStripe(part));
  const hints = stripes.map(({ hex }) => hex).filter(Boolean);
  if (isStripe(color.trimPart) && color.trimHex) hints.unshift(color.trimHex);
  if (!hints.length || hints.some((hex) => colorDistance(hex, hints[0]) > 12)) return undefined;

  const garment = color.boundingBox;
  const samples: { hex: string; y: number; radius: number }[] = [];
  for (const box of color.stripeSampleBoxes) {
    const y = box.y + box.height / 2;
    if (box.x < garment.x || box.y < garment.y ||
        box.x + box.width > garment.x + garment.width ||
        box.y + box.height > garment.y + garment.height ||
        box.width > garment.width / 2 || box.height > garment.height / 5) continue;
    const radius = Math.max(box.height, .018);
    if (samples.some((previous) => Math.abs(y - previous.y) <= Math.max(radius, previous.radius))) continue;
    const left = Math.floor((box.x + box.width * .2) * image.width);
    const top = Math.floor((box.y + box.height * .2) * image.height);
    const width = Math.min(image.width - left, Math.round(box.width * .6 * image.width));
    const height = Math.min(image.height - top, Math.round(box.height * .6 * image.height));
    if (left < 0 || top < 0 || width < 2 || height < 2) continue;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const offset = ((top + row) * image.width + left) * 4;
      pixels.set(image.data.subarray(offset, offset + width * 4), row * width * 4);
    }
    const sample = sampleStripeColor(pixels, width, height);
    if (!sample || sample.count < width * height * .65 ||
        colorDistance(sample.hex, color.hex) < 14 || colorDistance(sample.hex, hints[0]) > 20) continue;
    samples.push({ hex: sample.hex, y, radius });
  }

  const matching = samples.map((first) =>
    samples.filter((other) => colorDistance(first.hex, other.hex) <= 8),
  ).sort((left, right) => right.length - left.length)[0];
  if (!matching || matching.length < 2 || matching.length <= samples.length / 2) return undefined;
  const distanceSum = (hex: string) => matching.reduce((sum, other) => sum + colorDistance(hex, other.hex), 0);
  const hex = matching.map((sample) => sample.hex).sort((a, b) => distanceSum(a) - distanceSum(b))[0];
  return { name: readableColorName(hex), hex, regions: [...new Set(stripes.map(({ part }) => part))] };
}
