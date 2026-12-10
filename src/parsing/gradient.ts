import { splitTopLevel } from '../utils/string.js';
import { parseCssNumber } from '../utils/number.js';
import { parseRgba } from '../utils/color.js';
import { resolveGradientCenter } from './background.js';
import type { GradientData, GradientStop } from '../types/index.js';

function parseGradientStops(stopParts: string[]): GradientStop[] | null {
  const stops = stopParts.map((part, index) => {
    const bits = part.match(/^(.*?)(?:\s+(-?[\d.]+%))?$/);
    const colorSource = (bits?.[1] || part).trim();
    const rgba = parseRgba(colorSource);
    const offset = bits?.[2] != null
      ? parseCssNumber(bits[2])
      : (index / Math.max(1, stopParts.length - 1)) * 100;
    return {
      offset: Math.max(0, Math.min(100, offset)),
      color: rgba.color,
      opacity: rgba.opacity
    };
  }).filter(stop => stop.color && stop.color !== 'none');
  return stops.length >= 2 ? stops : null;
}

export function parseGradient(value: string, boxWidth = 0, boxHeight = 0): GradientData | null {
  const source = String(value || '').trim();
  const radialMatch = source.match(/^(repeating-)?radial-gradient\((.*)\)$/i);

  if (radialMatch) {
    const parts = splitTopLevel(radialMatch[2]!);
    if (parts.length < 2) return null;

    const header = parts[0]!.trim();
    const atMatch = header.match(/\s+at\s+(.+)$/i);
    const descriptor = atMatch ? header.slice(0, atMatch.index).trim() : header;
    const positionTokens = atMatch
      ? atMatch[1]!.trim().split(/\s+/)
      : ['center', 'center'];
    const cx = resolveGradientCenter(positionTokens[0]!, boxWidth, 'x');
    const cy = resolveGradientCenter(positionTokens[1] || 'center', boxHeight, 'y');
    const tokens = descriptor.toLowerCase().split(/\s+/).filter(Boolean);
    const shape = tokens.includes('circle') ? 'circle' : 'ellipse';
    const sizeKeywords = new Set([
      'closest-side', 'farthest-side', 'closest-corner', 'farthest-corner'
    ]);
    const sizeKeyword = tokens.find(token => sizeKeywords.has(token)) || 'farthest-corner';
    const dimensions = tokens.filter(token =>
      token !== 'circle' && token !== 'ellipse' && !sizeKeywords.has(token)
    );

    const distances = [
      { dx: cx, dy: cy },
      { dx: boxWidth - cx, dy: cy },
      { dx: boxWidth - cx, dy: boxHeight - cy },
      { dx: cx, dy: boxHeight - cy }
    ];

    let rx: number, ry: number;

    if (dimensions.length) {
      const resolveDimension = (token: string, size: number): number => token.endsWith('%')
        ? Math.hypot(boxWidth, boxHeight) / Math.SQRT2 * parseCssNumber(token) / 100
        : parseCssNumber(token, size);
      rx = resolveDimension(dimensions[0]!, boxWidth / 2);
      ry = shape === 'circle'
        ? rx
        : dimensions[1] ? resolveDimension(dimensions[1]!, boxHeight / 2) : rx;
    } else if (shape === 'circle') {
      const values = distances.map(({ dx, dy }) => {
        if (sizeKeyword === 'closest-side') return Math.min(dx, dy);
        if (sizeKeyword === 'farthest-side') return Math.max(dx, dy);
        return Math.hypot(dx, dy);
      });
      rx = sizeKeyword.startsWith('closest') ? Math.min(...values) : Math.max(...values);
      ry = rx;
    } else {
      const horizontal = distances.map(item => item.dx);
      const vertical = distances.map(item => item.dy);
      if (sizeKeyword === 'closest-side') {
        rx = Math.min(...horizontal);
        ry = Math.min(...vertical);
      } else if (sizeKeyword === 'farthest-side') {
        rx = Math.max(...horizontal);
        ry = Math.max(...vertical);
      } else {
        const candidates = distances.map(({ dx, dy }) =>
          Math.hypot(dx / Math.max(1, boxWidth / 2), dy / Math.max(1, boxHeight / 2))
        );
        const scale = sizeKeyword === 'closest-corner'
          ? Math.min(...candidates)
          : Math.max(...candidates);
        rx = Math.max(0.01, boxWidth / 2 * scale);
        ry = Math.max(0.01, boxHeight / 2 * scale);
      }
    }

    const stops = parseGradientStops(parts.slice(1));
    if (!stops) return null;

    return {
      type: 'radial',
      repeating: Boolean(radialMatch[1]),
      cx,
      cy,
      rx: Math.max(0.01, rx),
      ry: Math.max(0.01, ry),
      stops
    };
  }

  const linearMatch = source.match(/^(repeating-)?linear-gradient\((.*)\)$/i);
  if (linearMatch) {
    const parts = splitTopLevel(linearMatch[2]!);
    if (parts.length < 2) return null;

    let angle = 180;
    let stopParts = parts;
    const first = parts[0]!.toLowerCase();
    const angleMatch = first.match(/^(-?[\d.]+)(deg|rad|turn|grad)$/);

    const direction: Record<string, number> = {
      'to top': 0,
      'to right': 90,
      'to bottom': 180,
      'to left': 270,
      'to top right': 45,
      'to right top': 45,
      'to bottom right': 135,
      'to right bottom': 135,
      'to bottom left': 225,
      'to left bottom': 225,
      'to top left': 315,
      'to left top': 315
    };

    if (angleMatch) {
      const amount = Number(angleMatch[1]);
      const unit = angleMatch[2];
      angle = unit === 'rad'
        ? amount * 180 / Math.PI
        : unit === 'turn'
          ? amount * 360
          : unit === 'grad'
            ? amount * 0.9
            : amount;
      stopParts = parts.slice(1);
    } else if (Object.prototype.hasOwnProperty.call(direction, first)) {
      angle = direction[first]!;
      stopParts = parts.slice(1);
    }

    const stops = parseGradientStops(stopParts);
    if (!stops) return null;

    return {
      type: 'linear',
      repeating: Boolean(linearMatch[1]),
      angle,
      stops
    };
  }

  const conicMatch = source.match(/^(repeating-)?conic-gradient\((.*)\)$/i);
  if (!conicMatch) return null;

  const conicParts = splitTopLevel(conicMatch[2]!);
  if (conicParts.length < 2) return null;

  let from = 0;
  let positionTokens = ['center', 'center'];
  let stopParts = conicParts;
  const header = conicParts[0]!;
  const looksLikeStop = /(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color|#)/i.test(header) ||
    /^(?:[a-z]+)$/i.test(header.trim());

  if (/^from\s+/i.test(header) || /\sat\s+/i.test(header)) {
    const fromMatch = header.match(/from\s+(-?[\d.]+)(deg|rad|turn|grad)?/i);
    if (fromMatch) {
      const amount = Number(fromMatch[1]);
      const unit = (fromMatch[2] || 'deg').toLowerCase();
      from = unit === 'rad'
        ? amount * 180 / Math.PI
        : unit === 'turn'
          ? amount * 360
          : unit === 'grad'
            ? amount * 0.9
            : amount;
    }
    const atMatch = header.match(/\sat\s+(.+)$/i);
    if (atMatch) positionTokens = atMatch[1]!.trim().split(/\s+/);
    stopParts = conicParts.slice(1);
  } else if (!looksLikeStop) {
    stopParts = conicParts.slice(1);
  }

  const stops = parseGradientStops(stopParts);
  if (!stops) return null;

  return {
    type: 'conic',
    repeating: Boolean(conicMatch[1]),
    from,
    cx: resolveGradientCenter(positionTokens[0]!, boxWidth, 'x'),
    cy: resolveGradientCenter(positionTokens[1] || 'center', boxHeight, 'y'),
    stops
  };
}
