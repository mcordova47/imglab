import type { View } from "../render/Renderer";

const MIN_ZOOM = 0.01;
const MAX_ZOOM = 64;

export interface Size {
  width: number;
  height: number;
}

/** Fit the whole image in the canvas with a small margin. Sizes in CSS pixels. */
export function fitView(image: Size, canvas: Size): View {
  const zoom = Math.min(canvas.width / image.width, canvas.height / image.height) * 0.92;
  return { zoom, cx: image.width / 2, cy: image.height / 2 };
}

/** 100%: one image pixel per physical screen pixel, keeping the same centre. */
export function actualSizeView(current: View): View {
  return { ...current, zoom: 1 / window.devicePixelRatio };
}

/** Zoom by `factor`, keeping the image point under (x, y) — CSS px from the canvas's top-left — fixed. */
export function zoomAt(view: View, factor: number, x: number, y: number, canvas: Size): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
  const dx = x - canvas.width / 2;
  const dy = y - canvas.height / 2;
  const ix = dx / view.zoom + view.cx;
  const iy = dy / view.zoom + view.cy;
  return { zoom, cx: ix - dx / zoom, cy: iy - dy / zoom };
}

/** Move the image by (dx, dy) CSS pixels on screen. */
export function panBy(view: View, dx: number, dy: number): View {
  return { ...view, cx: view.cx - dx / view.zoom, cy: view.cy - dy / view.zoom };
}
