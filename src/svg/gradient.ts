import { cleanNumber, parseCssNumber } from '../utils/number.js';
import { escapeXml } from '../utils/xml.js';
import { parseGradient } from '../parsing/gradient.js';
import { parseBackgroundPosition } from '../parsing/background.js';
import { interpolateSamples } from '../animation/sampling.js';
import { buildAnimationMarkup } from './animation.js';
import type { ExtractedNode } from '../types/index.js';

export function buildGradient(
  node: ExtractedNode,
  defs: string[],
  warnings: Set<string>,
  id: number
): string | null {
  const backgroundBox = node.backgroundBox || {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height
  };
  const boxWidth = Math.max(0, backgroundBox.width);
  const boxHeight = Math.max(0, backgroundBox.height);
  const gradient = parseGradient(node.style.backgroundImage || '', boxWidth, boxHeight);

  if (!gradient) return null;

  const stops = gradient.stops.map(stop =>
    `<stop offset="${cleanNumber(stop.offset)}%" stop-color="${escapeXml(stop.color)}" stop-opacity="${cleanNumber(stop.opacity)}"/>`
  ).join('');
  const gradientId = `gradient-${id}`;

  if (gradient.type === 'radial') {
    if ((node.animations || []).some(animation =>
      animation.keyframes.some(frame =>
        frame.backgroundPosition != null ||
        frame.backgroundPositionX != null ||
        frame.backgroundPositionY != null
      )
    )) {
      warnings.add('background-position animado em radial-gradient ainda não é convertido com preservação exata da elipse.');
    }

    const spreadMethod = gradient.repeating ? ' spreadMethod="repeat"' : '';
    const transform =
      `translate(${cleanNumber(backgroundBox.x + gradient.cx)} ${cleanNumber(backgroundBox.y + gradient.cy)}) ` +
      `scale(${cleanNumber(gradient.rx)} ${cleanNumber(gradient.ry)})`;
    defs.push(
      `<radialGradient id="${gradientId}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="${transform}"${spreadMethod}>${stops}</radialGradient>`
    );
    return `url(#${gradientId})`;
  }

  if (gradient.type === 'conic') {
    const cx = backgroundBox.x + gradient.cx;
    const cy = backgroundBox.y + gradient.cy;
    const radius = Math.hypot(boxWidth, boxHeight);
    const slices: string[] = [];
    const wedge = (startTurn: number, endTurn: number, color: string, opacity: number): void => {
      const start = (gradient.from + startTurn * 360) * Math.PI / 180;
      const end = (gradient.from + endTurn * 360) * Math.PI / 180;
      const large = endTurn - startTurn > 0.5 ? 1 : 0;
      const x1 = cx + Math.sin(start) * radius;
      const y1 = cy - Math.cos(start) * radius;
      const x2 = cx + Math.sin(end) * radius;
      const y2 = cy - Math.cos(end) * radius;
      slices.push(
        `<path d="M${cleanNumber(cx)} ${cleanNumber(cy)} L${cleanNumber(x1)} ${cleanNumber(y1)} A${cleanNumber(radius)} ${cleanNumber(radius)} 0 ${large} 1 ${cleanNumber(x2)} ${cleanNumber(y2)} Z" fill="${escapeXml(color)}" fill-opacity="${cleanNumber(opacity)}"/>`
      );
    };

    const gradStops = gradient.stops;
    for (let index = 0; index < gradStops.length - 1; index += 1) {
      const fromStop = gradStops[index]!;
      const toStop = gradStops[index + 1]!;
      const span = Math.max(0, toStop.offset - fromStop.offset);
      const pieces = Math.max(1, Math.round(span / 2));
      for (let piece = 0; piece < pieces; piece += 1) {
        const local = pieces === 1 ? 0 : piece / pieces;
        const next = pieces === 1 ? 1 : (piece + 1) / pieces;
        const mixed = interpolateSamples(fromStop.color, toStop.color, local) as string;
        wedge(
          (fromStop.offset + span * local) / 100,
          (fromStop.offset + span * next) / 100,
          mixed,
          fromStop.opacity + (toStop.opacity - fromStop.opacity) * local
        );
      }
    }

    defs.push(
      `<pattern id="${gradientId}" patternUnits="userSpaceOnUse" x="${cleanNumber(backgroundBox.x)}" y="${cleanNumber(backgroundBox.y)}" width="${cleanNumber(Math.max(boxWidth, 1))}" height="${cleanNumber(Math.max(boxHeight, 1))}">${slices.join('')}</pattern>`
    );
    if (gradient.repeating) {
      warnings.add('repeating-conic-gradient é aproximado por um único giro; repetições além de 360° não são repetidas.');
    }
    return `url(#${gradientId})`;
  }

  const sizeParts = String(node.style.backgroundSize || '100% 100%').split(/\s+/);
  const resolveSize = (token: string | undefined, box: number, fallback: number): number => {
    if (!token || token === 'auto') return fallback;
    if (token.endsWith('%')) return box * parseCssNumber(token) / 100;
    return parseCssNumber(token, fallback);
  };

  const imageWidth = Math.max(0.01, resolveSize(sizeParts[0], boxWidth, boxWidth));
  const imageHeight = Math.max(0.01, resolveSize(sizeParts[1] || sizeParts[0], boxHeight, boxHeight));
  const radians = gradient.angle * Math.PI / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const length = Math.abs(imageWidth * dx) + Math.abs(imageHeight * dy);
  const cx = imageWidth / 2;
  const cy = imageHeight / 2;
  const x1 = backgroundBox.x + cx - dx * length / 2;
  const y1 = backgroundBox.y + cy - dy * length / 2;
  const x2 = backgroundBox.x + cx + dx * length / 2;
  const y2 = backgroundBox.y + cy + dy * length / 2;
  const position = parseBackgroundPosition(
    node.style.backgroundPosition || '0% 0%',
    boxWidth,
    boxHeight,
    imageWidth,
    imageHeight
  );
  const transform = `translate(${cleanNumber(position.x)} ${cleanNumber(position.y)})`;
  const spreadMethod = gradient.repeating ? ' spreadMethod="repeat"' : '';
  const animation = buildAnimationMarkup(
    node.animations || [],
    'gradient',
    warnings,
    { boxWidth, boxHeight, imageWidth, imageHeight }
  );

  defs.push(
    `<linearGradient id="${gradientId}" gradientUnits="userSpaceOnUse" x1="${cleanNumber(x1)}" y1="${cleanNumber(y1)}" x2="${cleanNumber(x2)}" y2="${cleanNumber(y2)}" gradientTransform="${transform}"${spreadMethod}>${stops}${animation}</linearGradient>`
  );

  if (
    !String(node.style.backgroundRepeat || 'repeat').includes('no-repeat') &&
    (imageWidth < boxWidth || imageHeight < boxHeight) &&
    !gradient.repeating
  ) {
    warnings.add(
      'Repetição de gradiente em background-repeat ainda não é reproduzida como mosaico SVG.'
    );
  }

  return `url(#${gradientId})`;
}
