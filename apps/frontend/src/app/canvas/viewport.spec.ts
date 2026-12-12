import {
  MAX_SCALE,
  MIN_SCALE,
  fitView,
  isClick,
  panBy,
  pixelRectOnScreen,
  screenToPixel,
  zoomAt,
} from './viewport';

describe('viewport', () => {
  it('fitView uklapa i centrira', () => {
    const v = fitView(1000, 600, 1000, 1000, 0);
    expect(v.scale).toBeCloseTo(0.6);
    expect(v.tx).toBeCloseTo(200);
    expect(v.ty).toBeCloseTo(0);
  });

  it('zoomAt drži tačku pod kursorom, a zoom je ograničen', () => {
    const v0 = { scale: 2, tx: 10, ty: 20 };
    const cx = 110;
    const cy = 220;
    const before = { x: (cx - v0.tx) / v0.scale, y: (cy - v0.ty) / v0.scale };
    const v1 = zoomAt(v0, 1.5, cx, cy);
    expect((cx - v1.tx) / v1.scale).toBeCloseTo(before.x);
    expect((cy - v1.ty) / v1.scale).toBeCloseTo(before.y);
    expect(v1.scale).toBeCloseTo(3);

    expect(zoomAt({ scale: 1, tx: 0, ty: 0 }, 1e9, 0, 0).scale).toBe(MAX_SCALE);
    expect(zoomAt({ scale: 1, tx: 0, ty: 0 }, 1e-9, 0, 0).scale).toBe(MIN_SCALE);
  });

  it('panBy pomera, a screenToPixel vraća null van platna', () => {
    expect(panBy({ scale: 2, tx: 1, ty: 2 }, 5, -3)).toEqual({ scale: 2, tx: 6, ty: -1 });

    const v = { scale: 4, tx: 100, ty: 50 };
    expect(screenToPixel(v, 100, 50, 10, 10)).toEqual({ x: 0, y: 0 });
    expect(screenToPixel(v, 107, 59, 10, 10)).toEqual({ x: 1, y: 2 });
    expect(screenToPixel(v, 99, 50, 10, 10)).toBeNull();
    expect(screenToPixel(v, 140, 50, 10, 10)).toBeNull();
  });

  it('pixelRectOnScreen: susedni pikseli se dodiruju bez razmaka i preklapanja', () => {
    const views = [
      { scale: 1.7, tx: 0.4, ty: 3.6 },
      { scale: 2.53, tx: -17.25, ty: 8.5 },
      { scale: 10.3, tx: 101.75, ty: -44.2 },
      { scale: 40.01, tx: -999.9, ty: 12.1 },
    ];
    for (const view of views) {
      for (let x = 0; x < 50; x++) {
        const current = pixelRectOnScreen(view, x, 7);
        const next = pixelRectOnScreen(view, x + 1, 7);
        expect(next.left).toBe(current.left + current.size);
      }
    }
  });

  it('pixelRectOnScreen: ceo broj ekranskih px, najmanje 1', () => {
    expect(pixelRectOnScreen({ scale: 4, tx: 100, ty: 50 }, 2, 3)).toEqual({
      left: 108,
      top: 62,
      size: 4,
    });
    expect(pixelRectOnScreen({ scale: 0.1, tx: 0, ty: 0 }, 1, 1).size).toBe(1);
  });

  it('isClick poštuje prag pomeraja', () => {
    expect(isClick(3, 4)).toBe(true);
    expect(isClick(4, 4)).toBe(false);
  });
});
