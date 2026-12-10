import { parseCssNumber } from '../utils/number.js';

export function resolveGradientCenter(token: string, size: number, _axis: 'x' | 'y'): number {
  const v = String(token || 'center').toLowerCase();
  if (v === 'center') return size / 2;
  if (v === 'left' || v === 'top') return 0;
  if (v === 'right' || v === 'bottom') return size;
  if (v.endsWith('%')) return size * parseCssNumber(v) / 100;
  return parseCssNumber(v);
}

export function parsePositionToken(token: string, containerSize: number, imageSize: number): number {
  const v = String(token || '').toLowerCase();
  if (v === 'left' || v === 'top') return 0;
  if (v === 'center') return (containerSize - imageSize) / 2;
  if (v === 'right' || v === 'bottom') return containerSize - imageSize;
  if (v.endsWith('%')) return (containerSize - imageSize) * parseCssNumber(v) / 100;
  return parseCssNumber(v);
}

export function parseBackgroundPosition(
  value: string, boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number
): { x: number; y: number } {
  const parts = String(value || '0% 0%').trim().split(/\s+/);
  let x = parts[0] || '0%';
  let y = parts[1] || '50%';
  if (parts.length === 1) {
    if (['top', 'bottom'].includes(x)) { y = x; x = 'center'; }
    else y = '50%';
  }
  return {
    x: parsePositionToken(x, boxWidth, imageWidth),
    y: parsePositionToken(y, boxHeight, imageHeight)
  };
}
