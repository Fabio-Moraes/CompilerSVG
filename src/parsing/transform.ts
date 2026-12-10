import type { Matrix2D } from '../types/index.js';

export interface Translate2D { tx: number; ty: number; ok: boolean; }
export interface Rotate2D { angle: number; ok: boolean; }
export interface Scale2D { sx: number; sy: number; ok: boolean; }

export function lengthPercent(token: string, size: number): number {
  const value = String(token || '0').trim().toLowerCase();
  if (!value || value === 'none') return 0;
  if (value.endsWith('%')) return size * (Number.parseFloat(value) || 0) / 100;
  return Number.parseFloat(value) || 0;
}

export function parseTranslate2d(value: string, boxWidth: number, boxHeight: number): Translate2D {
  const source = String(value || 'none').trim();
  if (!source || source === 'none') return { tx: 0, ty: 0, ok: true };
  const parts = source.split(/\s+/);
  if (parts.length >= 3 && Math.abs(Number.parseFloat(parts[2]!) || 0) > 1e-6) {
    return { tx: 0, ty: 0, ok: false };
  }
  return {
    tx: lengthPercent(parts[0]!, boxWidth),
    ty: lengthPercent(parts[1] || '0px', boxHeight),
    ok: true
  };
}

export function parseRotate2d(value: string): Rotate2D {
  const source = String(value || 'none').trim();
  if (!source || source === 'none') return { angle: 0, ok: true };
  const zMatch = source.match(/^(?:z\s+)?(-?[\d.eE+-]+)(deg|rad|turn|grad)?$/i);
  if (!zMatch) return { angle: 0, ok: false };
  const amount = Number(zMatch[1]);
  const unit = (zMatch[2] || 'deg').toLowerCase();
  const angle = unit === 'rad'
    ? amount * 180 / Math.PI
    : unit === 'turn'
      ? amount * 360
      : unit === 'grad'
        ? amount * 0.9
        : amount;
  return { angle, ok: true };
}

export function parseScale2d(value: string): Scale2D {
  const source = String(value || 'none').trim();
  if (!source || source === 'none') return { sx: 1, sy: 1, ok: true };
  const parts = source.split(/\s+/);
  const read = (token: string): number => token.endsWith('%')
    ? (Number.parseFloat(token) || 0) / 100
    : Number.parseFloat(token);
  const sx = read(parts[0]!);
  const sy = parts[1] ? read(parts[1]) : sx;
  const sz = parts[2] ? read(parts[2]) : 1;
  if (![sx, sy, sz].every(Number.isFinite) || Math.abs(sz - 1) > 1e-6) {
    return { sx: 1, sy: 1, ok: false };
  }
  return { sx, sy, ok: true };
}

export function parseCssAngle(value: string): number | null {
  const source = String(value || '').trim().toLowerCase();
  const match = source.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)?$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2] || 'deg';
  if (!Number.isFinite(amount)) return null;
  if (unit === 'rad') return amount * 180 / Math.PI;
  if (unit === 'turn') return amount * 360;
  if (unit === 'grad') return amount * 0.9;
  return amount;
}

export function resolveTransformList(source: string, boxWidth: number, boxHeight: number): string {
  const input = String(source || '').trim();
  if (!input || input === 'none') return input;
  const functions: Array<{ name: string; args: string }> = [];
  let index = 0;
  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index]!)) index += 1;
    if (index >= input.length) break;
    const nameMatch = input.slice(index).match(/^([a-z0-9-]+)\s*\(/i);
    if (!nameMatch) return input;
    const name = nameMatch[1]!.toLowerCase();
    index += nameMatch[0].length;
    const start = index;
    let depth = 1;
    while (index < input.length && depth > 0) {
      if (input[index] === '(') depth += 1;
      else if (input[index] === ')') depth -= 1;
      index += 1;
    }
    if (depth !== 0) return input;
    functions.push({ name, args: input.slice(start, index - 1).trim() });
  }
  const pixels = (token: string, size: number): number => {
    const value = String(token || '0').trim();
    if (value.endsWith('%')) return (Number.parseFloat(value) || 0) / 100 * size;
    return Number.parseFloat(value) || 0;
  };
  return functions.map(fn => {
    const args = fn.args.split(/[\s,]+/).filter(Boolean);
    if (fn.name === 'translatex') return `translate(${pixels(args[0]!, boxWidth)}px, 0px)`;
    if (fn.name === 'translatey') return `translate(0px, ${pixels(args[0]!, boxHeight)}px)`;
    if (fn.name === 'translate') return `translate(${pixels(args[0]!, boxWidth)}px, ${pixels(args[1] || '0', boxHeight)}px)`;
    if (fn.name === 'translate3d') return `translate3d(${pixels(args[0]!, boxWidth)}px, ${pixels(args[1] || '0', boxHeight)}px, ${pixels(args[2] || '0', 0)}px)`;
    return `${fn.name}(${fn.args})`;
  }).join(' ');
}

export function composeTransform(
  transform: string, translate: string, rotate: string, scale: string, boxWidth: number, boxHeight: number
): Matrix2D | null {
  const translation = parseTranslate2d(translate, boxWidth, boxHeight);
  const rotation = parseRotate2d(rotate);
  const scaling = parseScale2d(scale);
  let local = new DOMMatrix();
  const source = resolveTransformList(String(transform || 'none').trim(), boxWidth, boxHeight);
  if (source && source !== 'none') {
    try { local = new DOMMatrix(source); } catch { return null; }
  }
  if (!translation.ok || !rotation.ok || !scaling.ok || !local.is2D) return null;
  const composed = new DOMMatrix()
    .translate(translation.tx, translation.ty)
    .rotate(rotation.angle)
    .scale(scaling.sx, scaling.sy)
    .multiply(local);
  if (!composed.is2D) return null;
  return [composed.a, composed.b, composed.c, composed.d, composed.e, composed.f] as const;
}

export function extractTransformRotation(
  transform: string, individualRotate: string | null = null
): { rotation: number; found: boolean } {
  const initial = individualRotate != null ? parseCssAngle(individualRotate) : null;
  let total = initial ?? 0;
  let found = initial != null;
  const source = String(transform || '').trim();
  const rotatePattern = /rotate(?:z)?\(\s*([^)]*)\)/gi;
  let match: RegExpExecArray | null;
  while ((match = rotatePattern.exec(source)) !== null) {
    const angle = parseCssAngle(match[1]!);
    if (angle == null) continue;
    total += angle;
    found = true;
  }
  const rotate3dPattern = /rotate3d\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^)]+)\)/gi;
  while ((match = rotate3dPattern.exec(source)) !== null) {
    const x = Number.parseFloat(match[1]!);
    const y = Number.parseFloat(match[2]!);
    const z = Number.parseFloat(match[3]!);
    if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z - 1) < 1e-6) {
      const angle = parseCssAngle(match[4]!);
      if (angle != null) { total += angle; found = true; }
    }
  }
  return { rotation: total, found };
}
