import { cleanNumber, parseCssNumber } from '../utils/number.js';
import { escapeXml } from '../utils/xml.js';
import { splitTopLevel } from '../utils/string.js';
import { roundedRectPath } from './shape.js';
import type { ExtractedNode } from '../types/index.js';

export function addCssClipPath(
  value: string | undefined,
  node: ExtractedNode,
  defs: string[],
  id: number | string,
  warnings: Set<string>
): string {
  const source = String(value || 'none').trim();
  if (!source || source === 'none') return '';

  const urlMatch = source.match(/^url\(#([^)]+)\)$/i);
  if (urlMatch) return `clip-path="url(#${escapeXml(urlMatch[1])})"`;

  const match = source.match(/^([a-z-]+)\((.*)\)$/i);
  if (!match) {
    warnings.add(`clip-path "${source.slice(0, 80)}" não foi convertido.`);
    return '';
  }

  const kind = match[1]!.toLowerCase();
  const args = match[2]!.trim();
  const x = node.x;
  const y = node.y;
  const width = node.width;
  const height = node.height;
  const length = (token: string, size: number): number => token.trim().endsWith('%')
    ? size * parseCssNumber(token) / 100
    : parseCssNumber(token);
  let content = '';

  if (kind === 'circle' || kind === 'ellipse') {
    const atParts = args.split(/\s+at\s+/i);
    const radiusTokens = atParts[0]!.trim().split(/\s+/).filter(Boolean);
    const centerTokens = (atParts[1] || '50% 50%').split(/\s+/);
    const cx = x + (centerTokens[0] === 'center' ? width / 2 : centerTokens[0] === 'left' ? 0 : centerTokens[0] === 'right' ? width : length(centerTokens[0]!, width));
    const cy = y + (centerTokens[1] === 'center' ? height / 2 : centerTokens[1] === 'top' ? 0 : centerTokens[1] === 'bottom' ? height : length(centerTokens[1] || '50%', height));

    const radiusValue = (token: string, axis: 'x' | 'y' | 'circle'): number => {
      const horizontalDistances = [cx - x, x + width - cx];
      const verticalDistances = [cy - y, y + height - cy];
      if (token === 'closest-side') {
        return axis === 'x'
          ? Math.min(...horizontalDistances)
          : axis === 'y'
            ? Math.min(...verticalDistances)
            : Math.min(...horizontalDistances, ...verticalDistances);
      }
      if (token === 'farthest-side') {
        return axis === 'x'
          ? Math.max(...horizontalDistances)
          : axis === 'y'
            ? Math.max(...verticalDistances)
            : Math.max(...horizontalDistances, ...verticalDistances);
      }
      if (token === 'closest-corner' || token === 'farthest-corner') {
        const distances = [
          Math.hypot(cx - x, cy - y),
          Math.hypot(x + width - cx, cy - y),
          Math.hypot(x + width - cx, y + height - cy),
          Math.hypot(cx - x, y + height - cy)
        ];
        return token === 'closest-corner' ? Math.min(...distances) : Math.max(...distances);
      }
      if (token.endsWith('%')) {
        const reference = axis === 'x'
          ? width
          : axis === 'y'
            ? height
            : Math.hypot(width, height) / Math.SQRT2;
        return reference * parseCssNumber(token) / 100;
      }
      return parseCssNumber(token);
    };

    const rx = radiusValue(radiusTokens[0] || 'farthest-corner', kind === 'ellipse' ? 'x' : 'circle');
    const ry = kind === 'circle'
      ? rx
      : radiusValue(radiusTokens[1] || radiusTokens[0] || 'farthest-corner', 'y');
    content = kind === 'circle'
      ? `<circle cx="${cleanNumber(cx)}" cy="${cleanNumber(cy)}" r="${cleanNumber(rx)}"/>`
      : `<ellipse cx="${cleanNumber(cx)}" cy="${cleanNumber(cy)}" rx="${cleanNumber(rx)}" ry="${cleanNumber(ry)}"/>`;
  } else if (kind === 'inset') {
    const roundIndex = args.toLowerCase().indexOf(' round ');
    const insetSource = roundIndex >= 0 ? args.slice(0, roundIndex) : args;
    const tokens = insetSource.trim().split(/\s+/).filter(Boolean);
    const expandFour = (values: string[]): [string, string, string, string] => {
      if (values.length === 1) return [values[0]!, values[0]!, values[0]!, values[0]!];
      if (values.length === 2) return [values[0]!, values[1]!, values[0]!, values[1]!];
      if (values.length === 3) return [values[0]!, values[1]!, values[2]!, values[1]!];
      return [values[0]!, values[1]!, values[2]!, values[3]!];
    };
    const [topToken, rightToken, bottomToken, leftToken] = expandFour(tokens.length ? tokens : ['0']);
    const top = length(topToken, height);
    const right = length(rightToken, width);
    const bottom = length(bottomToken, height);
    const left = length(leftToken, width);
    const roundValue = roundIndex >= 0 ? args.slice(roundIndex + 7).trim() : '0';
    const radiusPair = roundValue.split('/').map(part => part.trim().split(/\s+/).filter(Boolean));
    const horizontalRadii = expandFour(radiusPair[0]!.length ? radiusPair[0]! : ['0']);
    const verticalRadii = expandFour(radiusPair[1]?.length ? radiusPair[1]! : horizontalRadii);
    const radii = {
      tl: [length(horizontalRadii[0], width), length(verticalRadii[0], height)] as [number, number],
      tr: [length(horizontalRadii[1], width), length(verticalRadii[1], height)] as [number, number],
      br: [length(horizontalRadii[2], width), length(verticalRadii[2], height)] as [number, number],
      bl: [length(horizontalRadii[3], width), length(verticalRadii[3], height)] as [number, number]
    };
    const shape = {
      x: x + left,
      y: y + top,
      width: Math.max(0, width - left - right),
      height: Math.max(0, height - top - bottom),
      radii
    };
    content = `<path d="${escapeXml(roundedRectPath(shape))}"/>`;
  } else if (kind === 'rect' || kind === 'xywh') {
    const roundIndex = args.toLowerCase().indexOf(' round ');
    const geometry = roundIndex >= 0 ? args.slice(0, roundIndex) : args;
    const tokens = splitTopLevel(geometry).flatMap(part => part.trim().split(/\s+/)).filter(Boolean);
    const edge = (token: string | undefined, size: number): number | null => {
      if (!token || token === 'auto') return null;
      return length(token, size);
    };
    let left: number;
    let top: number;
    let rectWidth: number;
    let rectHeight: number;

    if (kind === 'xywh') {
      left = edge(tokens[0], width) ?? 0;
      top = edge(tokens[1], height) ?? 0;
      rectWidth = Math.max(0, edge(tokens[2], width) ?? 0);
      rectHeight = Math.max(0, edge(tokens[3], height) ?? 0);
    } else {
      const topEdge = edge(tokens[0], height) ?? 0;
      const rightEdge = tokens[1] === 'auto' || tokens[1] == null ? width : edge(tokens[1], width)!;
      const bottomEdge = tokens[2] === 'auto' || tokens[2] == null ? height : edge(tokens[2], height)!;
      const leftEdge = edge(tokens[3], width) ?? 0;
      left = leftEdge;
      top = topEdge;
      rectWidth = Math.max(0, rightEdge - leftEdge);
      rectHeight = Math.max(0, bottomEdge - topEdge);
    }

    const shape = {
      x: x + left,
      y: y + top,
      width: rectWidth,
      height: rectHeight,
      radii: { tl: [0, 0] as [number, number], tr: [0, 0] as [number, number], br: [0, 0] as [number, number], bl: [0, 0] as [number, number] }
    };
    content = `<path d="${escapeXml(roundedRectPath(shape))}"/>`;
  } else if (kind === 'polygon') {
    const parts = splitTopLevel(args);
    const fillRule = /^(evenodd|nonzero)$/i.test(parts[0] || '')
      ? parts[0]!.toLowerCase()
      : 'nonzero';
    const points = parts.filter(part => !/^(evenodd|nonzero)$/i.test(part)).map(part => {
      const pair = part.trim().split(/\s+/);
      return [
        x + length(pair[0] || '0', width),
        y + length(pair[1] || '0', height)
      ];
    });
    if (points.length < 3) {
      warnings.add('clip-path polygon() precisa de pelo menos três pontos.');
      return '';
    }
    content = `<polygon clip-rule="${fillRule}" points="${points.map(point => point.map(cleanNumber).join(',')).join(' ')}"/>`;
  } else if (kind === 'path') {
    const pathMatch = args.match(/^([a-z-]+)?\s*(?:\(\s*)?(['"])([\s\S]*)\2\s*\)?$/i);
    if (!pathMatch) {
      warnings.add('clip-path path() não pôde ser interpretado.');
      return '';
    }
    content = `<path d="${escapeXml(pathMatch[3])}" transform="translate(${cleanNumber(x)} ${cleanNumber(y)})"/>`;
  } else {
    warnings.add(`clip-path ${kind}() ainda não possui conversão SVG.`);
    return '';
  }

  const clipId = `clip-${id}`;
  defs.push(`<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse">${content}</clipPath>`);
  return `clip-path="url(#${clipId})"`;
}

export function overflowClipAttr(
  node: ExtractedNode,
  style: Record<string, string>,
  defs: string[],
  id: number | string,
  warnings: Set<string>,
  animatedGeometry: boolean
): string {
  const tag = String(node.tag || '');

  if (['html', 'body', 'img', 'svg', 'video', 'canvas', 'iframe'].includes(tag)) {
    return '';
  }

  const [overflowX, overflowY = overflowX] = String(style.overflow || 'visible')
    .trim()
    .split(/\s+/);
  const clipX = Boolean(overflowX) && overflowX !== 'visible';
  const clipY = Boolean(overflowY) && overflowY !== 'visible';

  if (!clipX && !clipY) return '';

  if (animatedGeometry) {
    warnings.add(
      `overflow em <${tag}> com geometria animada: o recorte foi fixado na caixa inicial.`
    );
  }

  const number = (value: string | undefined): number => Number.parseFloat(value ?? '') || 0;
  const bl = number(style.borderLeftWidth);
  const br = number(style.borderRightWidth);
  const bt = number(style.borderTopWidth);
  const bb = number(style.borderBottomWidth);
  const BIG = 100000;
  const x = clipX ? node.x + bl : -BIG;
  const y = clipY ? node.y + bt : -BIG;
  const width = clipX ? Math.max(0, node.width - bl - br) : BIG * 2;
  const height = clipY ? Math.max(0, node.height - bt - bb) : BIG * 2;
  const outer = node.shape?.radii;
  const shrink = (pair: [number, number] | undefined, dx: number, dy: number): [number, number] => [
    Math.max(0, Number(pair?.[0] || 0) - dx),
    Math.max(0, Number(pair?.[1] || 0) - dy)
  ];
  const radii = clipX && clipY && outer
    ? {
        tl: shrink(outer.tl, bl, bt),
        tr: shrink(outer.tr, br, bt),
        br: shrink(outer.br, br, bb),
        bl: shrink(outer.bl, bl, bb)
      }
    : { tl: [0, 0] as [number, number], tr: [0, 0] as [number, number], br: [0, 0] as [number, number], bl: [0, 0] as [number, number] };
  const clipId = `overflow-${id}`;

  defs.push(
    `<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse">` +
    `<path d="${escapeXml(roundedRectPath({ x, y, width, height, radii }))}"/>` +
    `</clipPath>`
  );

  return `clip-path="url(#${clipId})"`;
}
