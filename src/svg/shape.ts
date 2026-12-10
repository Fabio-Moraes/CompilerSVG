import { cleanNumber, parseCssNumber } from '../utils/number.js';
import type { CornerRadii, ShapeData } from '../types/index.js';

export function resolveRadiusToken(token: string | undefined, size: number): number {
  const value = String(token || '0').trim().toLowerCase();
  if (value.endsWith('%')) return Math.max(0, size * parseCssNumber(value) / 100);
  return Math.max(0, parseCssNumber(value));
}

export function resolveBorderRadius(value: string | undefined, width: number, height: number): { rx: number; ry: number } {
  const parts = String(value || '0').trim().split(/\s+/).filter(Boolean);
  const horizontal = resolveRadiusToken(parts[0] || '0', width);
  const vertical = resolveRadiusToken(parts[1] || parts[0] || '0', height);
  return {
    rx: Math.min(width / 2, horizontal),
    ry: Math.min(height / 2, vertical)
  };
}

export function resolveCornerRadius(value: string | undefined, width: number, height: number): [number, number] {
  const parts = String(value || '0').trim().split(/\s+/).filter(Boolean);
  return [
    resolveRadiusToken(parts[0] || '0', width),
    resolveRadiusToken(parts[1] || parts[0] || '0', height)
  ];
}

export function normalizeCornerRadii(radii: Partial<CornerRadii> | undefined, width: number, height: number): CornerRadii {
  const source = radii || {};
  const result: CornerRadii = {
    tl: [...(source.tl || [0, 0])] as [number, number],
    tr: [...(source.tr || [0, 0])] as [number, number],
    br: [...(source.br || [0, 0])] as [number, number],
    bl: [...(source.bl || [0, 0])] as [number, number]
  };

  const constraints = [
    width / Math.max(0.0001, result.tl[0] + result.tr[0]),
    width / Math.max(0.0001, result.bl[0] + result.br[0]),
    height / Math.max(0.0001, result.tl[1] + result.bl[1]),
    height / Math.max(0.0001, result.tr[1] + result.br[1])
  ];
  const factor = Math.min(1, ...constraints);

  for (const corner of Object.values(result)) {
    corner[0] = Math.max(0, corner[0] * factor);
    corner[1] = Math.max(0, corner[1] * factor);
  }

  return result;
}

export function resolveBorderRadii(style: Record<string, string>, width: number, height: number): CornerRadii {
  const radii: CornerRadii = {
    tl: resolveCornerRadius(style.borderTopLeftRadius, width, height),
    tr: resolveCornerRadius(style.borderTopRightRadius, width, height),
    br: resolveCornerRadius(style.borderBottomRightRadius, width, height),
    bl: resolveCornerRadius(style.borderBottomLeftRadius, width, height)
  };
  return normalizeCornerRadii(radii, width, height);
}

export function roundedRectPath(shape: Partial<ShapeData> | undefined, inset = 0): string {
  const width = Math.max(0, Number(shape?.width) - inset * 2);
  const height = Math.max(0, Number(shape?.height) - inset * 2);
  const x = Number(shape?.x || 0) + inset;
  const y = Number(shape?.y || 0) + inset;

  if (!width || !height) {
    return `M ${cleanNumber(x)} ${cleanNumber(y)} h 0 v 0 z`;
  }

  const source = shape?.radii || {} as Partial<CornerRadii>;
  const subtract = (pair: [number, number] | undefined): [number, number] => [
    Math.max(0, Number(pair?.[0] || 0) - inset),
    Math.max(0, Number(pair?.[1] || 0) - inset)
  ];

  const radii = normalizeCornerRadii({
    tl: subtract(source.tl),
    tr: subtract(source.tr),
    br: subtract(source.br),
    bl: subtract(source.bl)
  }, width, height);

  const [tlx, tly] = radii.tl;
  const [trx, try_] = radii.tr;
  const [brx, bry] = radii.br;
  const [blx, bly] = radii.bl;
  const right = x + width;
  const bottom = y + height;

  return [
    `M ${cleanNumber(x + tlx)} ${cleanNumber(y)}`,
    `H ${cleanNumber(right - trx)}`,
    `A ${cleanNumber(trx)} ${cleanNumber(try_)} 0 0 1 ${cleanNumber(right)} ${cleanNumber(y + try_)}`,
    `V ${cleanNumber(bottom - bry)}`,
    `A ${cleanNumber(brx)} ${cleanNumber(bry)} 0 0 1 ${cleanNumber(right - brx)} ${cleanNumber(bottom)}`,
    `H ${cleanNumber(x + blx)}`,
    `A ${cleanNumber(blx)} ${cleanNumber(bly)} 0 0 1 ${cleanNumber(x)} ${cleanNumber(bottom - bly)}`,
    `V ${cleanNumber(y + tly)}`,
    `A ${cleanNumber(tlx)} ${cleanNumber(tly)} 0 0 1 ${cleanNumber(x + tlx)} ${cleanNumber(y)}`,
    'Z'
  ].join(' ');
}
