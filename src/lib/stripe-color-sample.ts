/** 以选区中心的原图像素定位条纹，只统计同一色簇，避免底布或邻近条纹占比更高时取错色。 */
export function sampleStripeColor(pixels: Uint8ClampedArray, width: number, height: number) {
  const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  if (width < 1 || height < 1 || pixels.length !== width * height * 4 || pixels[center + 3] < 224)
    return undefined;

  const red = pixels[center], green = pixels[center + 1], blue = pixels[center + 2];
  const histograms = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let count = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] < 224) continue;
    const distance = (pixels[offset] - red) ** 2 + (pixels[offset + 1] - green) ** 2 + (pixels[offset + 2] - blue) ** 2;
    if (distance > 30 ** 2) continue;
    for (let channel = 0; channel < 3; channel++) histograms[channel][pixels[offset + channel]]++;
    count++;
  }
  if (count < 12) return undefined;
  const channels = histograms.map((histogram) => {
    let remaining = Math.floor(count / 2);
    return histogram.findIndex((frequency) => (remaining -= frequency) < 0);
  });
  const hex = "#" + channels.map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase();
  return { hex, count };
}
