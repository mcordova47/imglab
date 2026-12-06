/**
 * A small synthetic test image, the same on every machine: a hue sweep (left→right)
 * across lightness (top→bottom), a 50% grey band, and a black→white ramp.
 */
export function fixtureBitmap(): Promise<ImageBitmap> {
  const width = 256;
  const height = 192;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let rgb: [number, number, number];
      if (y < 128) {
        rgb = hsl(x / width, 0.85, 0.08 + (y / 128) * 0.84);
      } else if (y < 160) {
        rgb = [0.5, 0.5, 0.5];
      } else {
        const v = x / (width - 1);
        rgb = [v, v, v];
      }
      const i = (y * width + x) * 4;
      data[i] = Math.round(rgb[0] * 255);
      data[i + 1] = Math.round(rgb[1] * 255);
      data[i + 2] = Math.round(rgb[2] * 255);
      data[i + 3] = 255;
    }
  }
  return createImageBitmap(new ImageData(data, width, height), { premultiplyAlpha: "none" });
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
