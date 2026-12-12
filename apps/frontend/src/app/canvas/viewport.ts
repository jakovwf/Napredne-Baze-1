export interface View {
  scale: number;
  tx: number;
  ty: number;
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 64;

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function fitView(
  containerW: number,
  containerH: number,
  canvasW: number,
  canvasH: number,
  margin = 16,
): View {
  const availW = Math.max(1, containerW - margin * 2);
  const availH = Math.max(1, containerH - margin * 2);
  const scale = clamp(Math.min(availW / canvasW, availH / canvasH), MIN_SCALE, MAX_SCALE);
  return {
    scale,
    tx: (containerW - canvasW * scale) / 2,
    ty: (containerH - canvasH * scale) / 2,
  };
}

export function zoomAt(view: View, factor: number, cx: number, cy: number): View {
  const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
  const k = scale / view.scale;
  return { scale, tx: cx - (cx - view.tx) * k, ty: cy - (cy - view.ty) * k };
}

export function panBy(view: View, dx: number, dy: number): View {
  return { ...view, tx: view.tx + dx, ty: view.ty + dy };
}

export function screenToPixel(
  view: View,
  sx: number,
  sy: number,
  canvasW: number,
  canvasH: number,
): { x: number; y: number } | null {
  const x = Math.floor((sx - view.tx) / view.scale);
  const y = Math.floor((sy - view.ty) / view.scale);
  if (x < 0 || y < 0 || x >= canvasW || y >= canvasH) return null;
  return { x, y };
}

export function screenToCanvas(view: View, sx: number, sy: number): { x: number; y: number } {
  return {
    x: Math.floor((sx - view.tx) / view.scale),
    y: Math.floor((sy - view.ty) / view.scale),
  };
}

export function pixelRectOnScreen(
  view: View,
  x: number,
  y: number,
): { left: number; top: number; size: number } {
  const left = Math.round(view.tx + x * view.scale);
  const right = Math.round(view.tx + (x + 1) * view.scale);
  const top = Math.round(view.ty + y * view.scale);
  return { left, top, size: Math.max(right - left, 1) };
}

export function isClick(dx: number, dy: number, threshold = 5): boolean {
  return Math.hypot(dx, dy) <= threshold;
}
