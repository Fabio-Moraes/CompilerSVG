import { cleanNumber, parseCssNumber } from '../utils/number.js';
import { parseRgba } from '../utils/color.js';
import { escapeXml } from '../utils/xml.js';
import { roundedRectPath } from './shape.js';
import { buildShapeAnimationMarkup } from '../animation/shape.js';
import type { RGBAColor, ExtractedNode } from '../types/index.js';

export interface BorderSide {
  name: 'top' | 'right' | 'bottom' | 'left';
  width: number;
  color: RGBAColor;
  style: string;
  visible: boolean;
}

export interface BorderInfo {
  sides: BorderSide[];
  width: number;
  color: RGBAColor;
  style: string;
  uniform: boolean;
  unequal: boolean;
}

export function borderInfo(style: Record<string, string>): BorderInfo | null {
  const sides: BorderSide[] = (['top', 'right', 'bottom', 'left'] as const).map(side => {
    const cap = side[0]!.toUpperCase() + side.slice(1);
    const rgba = parseRgba(style[`border${cap}Color`] || '#000000');
    const width = parseCssNumber(style[`border${cap}Width`]);
    const lineStyle = style[`border${cap}Style`] || 'none';
    return {
      name: side,
      width,
      color: rgba,
      style: lineStyle,
      visible: width > 0 && lineStyle !== 'none' && rgba.opacity > 0
    };
  });

  if (!sides.some(side => side.visible)) return null;

  const visible = sides.filter(side => side.visible);
  const widths = visible.map(side => side.width);
  const width = widths.reduce((sum, value) => sum + value, 0) / widths.length;
  const first = visible[0]!;
  const samePaint = sides.every(side =>
    (!side.visible && !first.visible) ||
    (side.visible && first.visible &&
      Math.abs(side.width - first.width) < 0.001 &&
      side.style === first.style &&
      side.color.color === first.color.color &&
      Math.abs(side.color.opacity - first.color.opacity) < 0.001)
  );

  return {
    sides,
    width,
    color: first.color,
    style: first.style,
    uniform: samePaint && sides.every(side => side.visible),
    unequal: Math.max(...widths) - Math.min(...widths) > 0.5
  };
}

export function borderDash(style: string, width: number): string {
  if (style === 'dashed') {
    return ` stroke-dasharray="${cleanNumber(width * 3)} ${cleanNumber(width * 2)}"`;
  }
  if (style === 'dotted') {
    return ` stroke-dasharray="${cleanNumber(width)} ${cleanNumber(width * 1.5)}" stroke-linecap="round"`;
  }
  return '';
}

export function renderBorder(
  node: ExtractedNode,
  border: BorderInfo,
  radius: { rx: number; ry: number }
): string {
  const x = node.x;
  const y = node.y;
  const width = node.width;
  const height = node.height;

  if (border.uniform) {
    const inset = border.width / 2;
    const dash = borderDash(border.style, border.width);
    const d = node.shape ? roundedRectPath(node.shape, inset) : null;

    if (d) {
      return (
        `<path d="${escapeXml(d)}" fill="none" ` +
        `stroke="${escapeXml(border.color.color)}" ` +
        `stroke-opacity="${cleanNumber(border.color.opacity)}" ` +
        `stroke-width="${cleanNumber(border.width)}"${dash}/>`
      );
    }

    return (
      `<rect x="${cleanNumber(x + inset)}" y="${cleanNumber(y + inset)}" ` +
      `width="${cleanNumber(Math.max(0, width - border.width))}" ` +
      `height="${cleanNumber(Math.max(0, height - border.width))}" ` +
      `rx="${cleanNumber(Math.max(0, radius.rx - inset))}" ` +
      `ry="${cleanNumber(Math.max(0, radius.ry - inset))}" ` +
      `fill="none" stroke="${escapeXml(border.color.color)}" ` +
      `stroke-opacity="${cleanNumber(border.color.opacity)}" ` +
      `stroke-width="${cleanNumber(border.width)}"${dash}/>`
    );
  }

  const isEllipse =
    radius.rx >= width / 2 - 0.01 &&
    radius.ry >= height / 2 - 0.01;

  if (isEllipse) {
    const sideAngles = [
      { name: 'top' as const, start: -135, end: -45 },
      { name: 'right' as const, start: -45, end: 45 },
      { name: 'bottom' as const, start: 45, end: 135 },
      { name: 'left' as const, start: 135, end: 225 }
    ];
    const cx = x + width / 2;
    const cy = y + height / 2;
    const segments: Array<{ start: number; end: number; side: BorderSide }> = [];

    for (const entry of sideAngles) {
      const side = border.sides.find(item => item.name === entry.name);
      if (!side?.visible) continue;

      const previous = segments[segments.length - 1];
      const sameAsPrevious = previous &&
        Math.abs(previous.end - entry.start) < 0.001 &&
        Math.abs(previous.side.width - side.width) < 0.001 &&
        previous.side.style === side.style &&
        previous.side.color.color === side.color.color &&
        Math.abs(previous.side.color.opacity - side.color.opacity) < 0.001;

      if (sameAsPrevious) {
        previous.end = entry.end;
      } else {
        segments.push({ start: entry.start, end: entry.end, side });
      }
    }

    return segments.map(segment => {
      const strokeWidth = segment.side.width;
      const rx = Math.max(0.01, radius.rx - strokeWidth / 2);
      const ry = Math.max(0.01, radius.ry - strokeWidth / 2);
      const toPoint = (angle: number): { x: number; y: number } => {
        const radians = angle * Math.PI / 180;
        return {
          x: cx + rx * Math.cos(radians),
          y: cy + ry * Math.sin(radians)
        };
      };
      const start = toPoint(segment.start);
      const end = toPoint(segment.end);
      const largeArc = segment.end - segment.start > 180 ? 1 : 0;
      const dash = borderDash(segment.side.style, strokeWidth);

      return (
        `<path d="M ${cleanNumber(start.x)} ${cleanNumber(start.y)} ` +
        `A ${cleanNumber(rx)} ${cleanNumber(ry)} 0 ${largeArc} 1 ` +
        `${cleanNumber(end.x)} ${cleanNumber(end.y)}" ` +
        `fill="none" stroke="${escapeXml(segment.side.color.color)}" ` +
        `stroke-opacity="${cleanNumber(segment.side.color.opacity)}" ` +
        `stroke-width="${cleanNumber(strokeWidth)}"${dash}/>`
      );
    }).join('');
  }

  const paths: Record<BorderSide['name'], string> = {
    top: `M ${cleanNumber(x + radius.rx)} ${cleanNumber(y)} L ${cleanNumber(x + width - radius.rx)} ${cleanNumber(y)}`,
    right: `M ${cleanNumber(x + width)} ${cleanNumber(y + radius.ry)} L ${cleanNumber(x + width)} ${cleanNumber(y + height - radius.ry)}`,
    bottom: `M ${cleanNumber(x + width - radius.rx)} ${cleanNumber(y + height)} L ${cleanNumber(x + radius.rx)} ${cleanNumber(y + height)}`,
    left: `M ${cleanNumber(x)} ${cleanNumber(y + height - radius.ry)} L ${cleanNumber(x)} ${cleanNumber(y + radius.ry)}`
  };

  return border.sides.filter(side => side.visible).map(side => (
    `<path d="${paths[side.name]}" fill="none" ` +
    `stroke="${escapeXml(side.color.color)}" ` +
    `stroke-opacity="${cleanNumber(side.color.opacity)}" ` +
    `stroke-width="${cleanNumber(side.width)}"${borderDash(side.style, side.width)}/>`
  )).join('');
}

export function renderAnimatedBorder(
  node: ExtractedNode,
  border: BorderInfo,
  warnings: Set<string>,
  radius: { rx: number; ry: number }
): string {
  if (!border.uniform) {
    warnings.add(
      'A animação geométrica de uma borda com estilos ou cores diferentes por lado ainda é aproximada.'
    );
    return renderBorder(node, border, radius);
  }

  const inset = border.width / 2;
  const dash = borderDash(border.style, border.width);
  const geometryAnimations = node.layoutAnimation ? [node.layoutAnimation] : (node.animations ?? []);
  const animation = node.shape
    ? buildShapeAnimationMarkup(geometryAnimations, { shape: node.shape }, warnings, inset)
    : '';
  const basePath = node.shape ? roundedRectPath(node.shape, inset) : '';

  return (
    `<path d="${escapeXml(basePath)}" ` +
    `fill="none" stroke="${escapeXml(border.color.color)}" ` +
    `stroke-opacity="${cleanNumber(border.color.opacity)}" ` +
    `stroke-width="${cleanNumber(border.width)}"${dash}>${animation}</path>`
  );
}
