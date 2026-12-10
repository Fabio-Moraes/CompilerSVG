import { parseCssNumber } from './number.js';
import type { RGBAColor } from '../types/index.js';

export function lchToRgb(source: string): RGBAColor | null {
  const match = String(source || '').trim().match(
    /^lch\(\s*([+-]?[\d.]+)%?\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)$/i
  );
  if (!match) return null;
  const L = Math.max(0, Math.min(100, Number(match[1])));
  const C = Math.max(0, Number(match[2]));
  const H = Number(match[3]) * Math.PI / 180;
  const alpha = match[4] == null ? 1
    : match[4].endsWith('%') ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const delta = 6 / 29;
  const inv = (v: number) => v > delta ? v ** 3 : 3 * delta * delta * (v - 4 / 29);
  const x50 = 0.96422 * inv(fx);
  const y50 = inv(fy);
  const z50 = 0.82521 * inv(fz);
  const x = 0.9555766 * x50 - 0.0230393 * y50 + 0.0631636 * z50;
  const y = -0.0282895 * x50 + 1.0099416 * y50 + 0.0210077 * z50;
  const z = 0.0122982 * x50 - 0.020483 * y50 + 1.3299098 * z50;
  const lin = [
    3.24096994 * x - 1.53738318 * y - 0.49861076 * z,
    -0.96924364 * x + 1.8759675 * y + 0.04155506 * z,
    0.05563008 * x - 0.20397696 * y + 1.0569715 * z
  ];
  const enc = (v: number) => {
    const c = Math.max(0, Math.min(1, v));
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(s * 255);
  };
  return {
    color: `rgb(${lin.map(enc).join(',')})`,
    opacity: Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
  };
}

export function oklabToRgb(source: string): RGBAColor | null {
  const m = String(source || '').trim().match(
    /^oklab\(\s*([+-]?[\d.]+)%?\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:\s*\/\s*([+-]?[\d.]+%?))?\s*\)$/i
  );
  const lch = String(source || '').trim().match(
    /^oklch\(\s*([+-]?[\d.]+)%?\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:deg)?(?:\s*\/\s*([+-]?[\d.]+%?))?\s*\)$/i
  );
  let L: number, A: number, B: number, alphaTok: string | undefined;
  if (m) {
    L = Number(m[1]); if (m[1]!.includes('%')) L /= 100;
    A = Number(m[2]); B = Number(m[3]); alphaTok = m[4];
  } else if (lch) {
    L = Number(lch[1]); if (lch[1]!.includes('%')) L /= 100;
    const C = Number(lch[2]); const H = Number(lch[3]) * Math.PI / 180;
    A = C * Math.cos(H); B = C * Math.sin(H); alphaTok = lch[4];
  } else return null;
  const alpha = alphaTok == null ? 1
    : alphaTok.endsWith('%') ? Number(alphaTok.slice(0, -1)) / 100 : Number(alphaTok);
  const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = L - 0.0894841775 * A - 1.2914855480 * B;
  const l = l_ ** 3, mm = m_ ** 3, s = s_ ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.7076147010 * s
  ];
  const enc = (v: number) => {
    const c = Math.max(0, Math.min(1, v));
    const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(srgb * 255);
  };
  return {
    color: `rgb(${lin.map(enc).join(',')})`,
    opacity: Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
  };
}

export function parseRgba(value: string | null | undefined): RGBAColor {
  const src = String(value || '').trim();
  if (src.toLowerCase() === 'transparent') {
    return { color: 'transparent', opacity: 0 };
  }
  const a = lchToRgb(src); if (a) return a;
  const b = oklabToRgb(src); if (b) return b;
  const match = src.match(
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i
  );
  if (!match) return { color: src || 'none', opacity: 1 };
  const opacity = match[4] == null ? 1
    : match[4].endsWith('%') ? parseCssNumber(match[4]) / 100 : parseCssNumber(match[4]);
  return {
    color: `rgb(${match[1]},${match[2]},${match[3]})`,
    opacity: Math.max(0, Math.min(1, opacity))
  };
}