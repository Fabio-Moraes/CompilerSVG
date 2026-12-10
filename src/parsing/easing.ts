import { splitTopLevel } from '../utils/string.js';
import { parseCssNumber } from '../utils/number.js';

export function animationEasingToSpline(easing: string): string | null {
  const value = String(easing || 'linear').trim();
  const known: Record<string, string> = {
    ease: '0.25 0.1 0.25 1',
    'ease-in': '0.42 0 1 1',
    'ease-out': '0 0 0.58 1',
    'ease-in-out': '0.42 0 0.58 1',
    linear: '0 0 1 1'
  };
  if (known[value]) return known[value];
  const m = value.match(/^cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)$/i);
  return m ? m.slice(1).join(' ') : null;
}

export interface StepInfo { count: number; jump: string; }

export function parseSteps(easing: string): StepInfo | null {
  const m = String(easing || '').trim().match(/^steps\(\s*([1-9]\d*)\s*(?:,\s*(start|end|jump-start|jump-end|jump-both|jump-none))?\s*\)$/i);
  if (!m) return null;
  const jump = (m[2] || 'end').toLowerCase().replace(/^jump-/, '');
  return { count: Number(m[1]), jump };
}

export function invertEasing(easing: string): string {
  const steps = parseSteps(easing);
  if (steps) {
    const sw: Record<string, string> = { end: 'start', start: 'end', both: 'both', none: 'none' };
    return `steps(${steps.count}, ${sw[steps.jump] || 'end'})`;
  }
  const spline = animationEasingToSpline(easing);
  if (!spline) return 'linear';
  const [x1, y1, x2, y2] = spline.split(/\s+/).map(Number) as [number, number, number, number];
  if (![x1, y1, x2, y2].every(Number.isFinite)) return 'linear';
  return `cubic-bezier(${1 - x2}, ${1 - y2}, ${1 - x1}, ${1 - y1})`;
}

export interface CubicBezier { x1: number; y1: number; x2: number; y2: number; }

export function parseCubicBezier(easing: string): CubicBezier | null {
  const m = String(easing || '').trim().match(/^cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)$/i);
  if (!m) return null;
  const [x1, y1, x2, y2] = m.slice(1).map(Number) as [number, number, number, number];
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return null;
  return { x1, y1, x2, y2 };
}

export interface LinearPoint { x: number; y: number; }

export function parseLinearEasing(easing: string): LinearPoint[] | null {
  const m = String(easing || '').trim().match(/^linear\((.*)\)$/i);
  if (!m) return null;
  const raw: Array<{ y: number; x: number | null }> = [];
  for (const arg of splitTopLevel(m[1]!)) {
    const bits = arg.trim().split(/\s+/).filter(Boolean);
    const y = Number(bits[0]);
    if (!Number.isFinite(y)) return null;
    const stops = bits.slice(1);
    if (!stops.length) { raw.push({ y, x: null }); continue; }
    for (const stop of stops) {
      const x = stop.endsWith('%') ? parseCssNumber(stop) / 100 : parseCssNumber(stop);
      if (!Number.isFinite(x)) return null;
      raw.push({ y, x });
    }
  }
  if (raw.length < 2) return null;
  if (raw[0]!.x == null) raw[0]!.x = 0;
  const last = raw[raw.length - 1]!;
  if (last.x == null) last.x = 1;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i]!.x != null) continue;
    let end = i;
    while (end < raw.length && raw[end]!.x == null) end += 1;
    const prev = raw[i - 1]!.x!;
    const next = raw[end]!.x!;
    const gaps = end - i + 1;
    for (let c = i; c < end; c += 1) raw[c]!.x = prev + (next - prev) * ((c - i + 1) / gaps);
    i = end;
  }
  return raw.map(p => ({ x: Math.min(1, Math.max(0, p.x!)), y: p.y })).sort((a, b) => a.x - b.x);
}

export function linearEasingValue(points: LinearPoint[], progress: number): number {
  if (progress <= points[0]!.x) return points[0]!.y;
  const last = points[points.length - 1]!;
  if (progress >= last.x) return last.y;
  for (let i = 1; i < points.length; i += 1) {
    const end = points[i]!; const start = points[i - 1]!;
    if (progress > end.x) continue;
    const span = end.x - start.x;
    if (span <= 1e-9) return end.y;
    return start.y + (end.y - start.y) * ((progress - start.x) / span);
  }
  return last.y;
}

export function bezierAxis(t: number, p1: number, p2: number): number {
  const c = 3 * p1; const d = 3 * (p2 - p1) - c; const e = 1 - c - d;
  return ((e * t + d) * t + c) * t;
}
export function bezierSlope(t: number, p1: number, p2: number): number {
  const c = 3 * p1; const d = 3 * (p2 - p1) - c; const e = 1 - c - d;
  return (3 * e * t + 2 * d) * t + c;
}

export function cubicBezierProgress(x: number, curve: CubicBezier): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let t = x;
  for (let a = 0; a < 8; a += 1) {
    const slope = bezierSlope(t, curve.x1, curve.x2);
    const error = bezierAxis(t, curve.x1, curve.x2) - x;
    if (Math.abs(error) < 1e-6) break;
    if (Math.abs(slope) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - error / slope));
  }
  if (Math.abs(bezierAxis(t, curve.x1, curve.x2) - x) > 1e-4) {
    let low = 0, high = 1; t = x;
    for (let a = 0; a < 24; a += 1) {
      const g = bezierAxis(t, curve.x1, curve.x2);
      if (g < x) low = t; else high = t;
      t = (low + high) / 2;
    }
  }
  return bezierAxis(t, curve.y1, curve.y2);
}

export function isNativeSpline(curve: CubicBezier | null): boolean {
  return Boolean(curve) && curve!.y1 >= 0 && curve!.y1 <= 1 && curve!.y2 >= 0 && curve!.y2 <= 1;
}

export interface Knot { x: number; p: number; }

export function sampleCurveKnots(curve: CubicBezier, tolerance = 0.0008, maxDepth = 9): Knot[] {
  const progress = (x: number) => cubicBezierProgress(x, curve);
  const knots: Knot[] = [];
  const visit = (x0: number, p0: number, x1: number, p1: number, depth: number): void => {
    const span = x1 - x0;
    let error = 0;
    for (const q of [0.25, 0.5, 0.75]) {
      error = Math.max(error, Math.abs(progress(x0 + span * q) - (p0 + (p1 - p0) * q)));
    }
    if (depth < 3 || (depth < maxDepth && error > tolerance)) {
      const xm = x0 + span / 2;
      const pm = progress(xm);
      visit(x0, p0, xm, pm, depth + 1);
      knots.push({ x: xm, p: pm });
      visit(xm, pm, x1, p1, depth + 1);
    }
  };
  visit(0, 0, 1, 1, 0);
  return knots;
}

export function stepOutput(progress: number, count: number, jump: string): number {
  const x = Math.min(1, Math.max(0, progress));
  const n = count;
  if (jump === 'none' && n < 2) return x;
  if (x <= 0) {
    if (jump === 'start') return 1 / n;
    if (jump === 'both') return 1 / (n + 1);
    return 0;
  }
  if (x >= 1) return 1;
  if (jump === 'start') return Math.min(1, Math.floor(x * n + 1) / n);
  if (jump === 'none') return Math.min(1, Math.floor(x * n) / (n - 1));
  if (jump === 'both') return Math.min(1, Math.floor(x * n + 1) / (n + 1));
  return Math.floor(x * n) / n;
}

export interface StepKnot { t: number; progress: number; }

export function stepKnots(count: number, jump: string): StepKnot[] {
  const times = [0];
  for (let i = 1; i < count; i += 1) times.push(i / count);
  times.push(1);
  const knots: StepKnot[] = [];
  for (const time of times) {
    if (time > 0) {
      const before = Math.max(0, time - 1e-6);
      knots.push({ t: before, progress: stepOutput(before, count, jump) });
    }
    knots.push({ t: time, progress: stepOutput(time, count, jump) });
  }
  return knots;
}
