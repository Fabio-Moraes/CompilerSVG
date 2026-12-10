import { cleanNumber, parseCssNumber } from '../utils/number.js';
import { parseRgba } from '../utils/color.js';
import { escapeXml } from '../utils/xml.js';
import { splitTopLevel, parseCssFunctionList } from '../utils/string.js';

/**
 * Calcula a região do <filter> em % do bounding box do elemento.
 *
 * `feDropShadow` (e `feGaussianBlur`) espalham a sombra ~3σ além da borda
 * do elemento. σ = blur/2. Se a região do filtro não cobrir esse spread,
 * a aura é cortada em formato retangular — o que dá a impressão de uma
 * "sombra quadrada" em volta de uma forma circular.
 *
 * Para elementos pequenos (ex: 16×16) com blur grande (ex: 20px), a região
 * percentual precisa ser enorme para cobrir 3σ = 30px de spread.
 *
 * O chamador pode passar `width`/`height` reais. Quando não passa (default
 * 100×100), o `minDim` é limitado a 16 — que é o tamanho típico de elementos
 * pequenos (dots, ícones, marcadores). Isso garante que o pad percentual
 * seja grande o suficiente para cobrir o spread real, mesmo sem o tamanho
 * exato. Para elementos maiores, a região fica com folga extra, mas o
 * renderizador SVG recorta ao viewport, então não há custo visual.
 */
function filterRegion(
  maxSpread: number,
  width: number,
  height: number
): { x: string; y: string; width: string; height: string } {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 100;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 100;

  // Limita o menor lado a 16 para cobrir o caso de elementos pequenos
  // (16×16 típico) quando o chamador não passa o tamanho real.
  const minDim = Math.max(1, Math.min(safeWidth, safeHeight, 16));

  // 3σ em px + folga; convertido para % do menor lado do elemento.
  const spreadPct = Math.ceil((maxSpread / minDim) * 100);
  const pad = Math.max(50, spreadPct + 20);

  return {
    x: `-${pad}%`,
    y: `-${pad}%`,
    width: `${100 + pad * 2}%`,
    height: `${100 + pad * 2}%`
  };
}

export function addShadowFilter(
  value: string | undefined,
  defs: string[],
  id: number | string,
  width = 100,
  height = 100
): string {
  const layers = splitTopLevel(value || '').filter(
    layer => layer && layer !== 'none' && !/\binset\b/i.test(layer)
  );

  if (!layers.length) return '';

  let maxSpread = 0;
  const drops = layers.map(layer => {
    const colorMatch = layer.match(/rgba?\([^)]+\)|#[0-9a-f]{3,8}|\b[a-z]+\b/i);
    const color = parseRgba(colorMatch ? colorMatch[0] : '#000');
    const lengths = layer
      .replace(colorMatch ? colorMatch[0] : '', '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    const dx = parseCssNumber(lengths[0]);
    const dy = parseCssNumber(lengths[1]);
    const blur = parseCssNumber(lengths[2]);
    const spread = parseCssNumber(lengths[3]);

    // Espalhamento máximo: |offset| + 3σ (blur/2 * 3 = 1.5*blur) + |spread|.
    const layerSpread = Math.abs(dx) + Math.abs(dy) + blur * 1.5 + Math.abs(spread);
    if (layerSpread > maxSpread) maxSpread = layerSpread;

    return (
      `<feDropShadow dx="${cleanNumber(dx)}" dy="${cleanNumber(dy)}" stdDeviation="${cleanNumber(blur / 2)}" flood-color="${escapeXml(color.color)}" flood-opacity="${cleanNumber(color.opacity)}"/>`
    );
  });

  const region = filterRegion(maxSpread, width, height);
  const filterId = `filter-${id}`;
  defs.push(
    `<filter id="${filterId}" filterUnits="objectBoundingBox" x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" color-interpolation-filters="sRGB">${drops.join('')}</filter>`
  );

  return `filter="url(#${filterId})"`;
}

export function addCssFilter(
  value: string | undefined,
  defs: string[],
  id: number | string,
  warnings: Set<string>,
  width = 100,
  height = 100
): string {
  const source = String(value || 'none').trim();
  if (!source || source === 'none') return '';

  const functions = parseCssFunctionList(source);
  if (!functions) {
    warnings.add(`filter "${source.slice(0, 80)}" não pôde ser interpretado e foi ignorado.`);
    return '';
  }

  const primitives: string[] = [];
  let maxSpread = 0;
  const clamp = (n: number): number => Math.max(0, Math.min(1, n));
  const amount = (token: string | undefined): number => {
    const parsed = parseCssNumber(token, 1);
    return token?.trim().endsWith('%') ? parsed / 100 : parsed;
  };

  for (const fn of functions) {
    const args = fn.args;
    const number = amount(args);

    if (fn.name === 'blur') {
      const stdDeviation = Math.max(0, parseCssNumber(args));
      maxSpread = Math.max(maxSpread, stdDeviation * 1.5);
      primitives.push(`<feGaussianBlur stdDeviation="${cleanNumber(stdDeviation)}"/>`);
    } else if (fn.name === 'brightness') {
      primitives.push(`<feComponentTransfer><feFuncR type="linear" slope="${cleanNumber(number)}"/><feFuncG type="linear" slope="${cleanNumber(number)}"/><feFuncB type="linear" slope="${cleanNumber(number)}"/></feComponentTransfer>`);
    } else if (fn.name === 'contrast') {
      const intercept = (1 - number) / 2;
      primitives.push(`<feComponentTransfer><feFuncR type="linear" slope="${cleanNumber(number)}" intercept="${cleanNumber(intercept)}"/><feFuncG type="linear" slope="${cleanNumber(number)}" intercept="${cleanNumber(intercept)}"/><feFuncB type="linear" slope="${cleanNumber(number)}" intercept="${cleanNumber(intercept)}"/></feComponentTransfer>`);
    } else if (fn.name === 'grayscale' || fn.name === 'saturate') {
      const saturation = fn.name === 'grayscale' ? 1 - clamp(number) : Math.max(0, number);
      primitives.push(`<feColorMatrix type="saturate" values="${cleanNumber(saturation)}"/>`);
    } else if (fn.name === 'hue-rotate') {
      let angle = parseCssNumber(args);
      if (/rad\s*$/i.test(args)) angle = angle * 180 / Math.PI;
      if (/turn\s*$/i.test(args)) angle *= 360;
      primitives.push(`<feColorMatrix type="hueRotate" values="${cleanNumber(angle)}"/>`);
    } else if (fn.name === 'invert') {
      const p = clamp(number);
      const slope = 1 - 2 * p;
      primitives.push(`<feComponentTransfer><feFuncR type="linear" slope="${cleanNumber(slope)}" intercept="${cleanNumber(p)}"/><feFuncG type="linear" slope="${cleanNumber(slope)}" intercept="${cleanNumber(p)}"/><feFuncB type="linear" slope="${cleanNumber(slope)}" intercept="${cleanNumber(p)}"/></feComponentTransfer>`);
    } else if (fn.name === 'opacity') {
      primitives.push(`<feComponentTransfer><feFuncA type="linear" slope="${cleanNumber(clamp(number))}"/></feComponentTransfer>`);
    } else if (fn.name === 'sepia') {
      const p = clamp(number);
      const sepia = [
        [0.393, 0.769, 0.189],
        [0.349, 0.686, 0.168],
        [0.272, 0.534, 0.131]
      ];
      const matrix = sepia.map((row, rowIndex) => [
        ...row.map((entry, colIndex) =>
          (rowIndex === colIndex ? 1 : 0) * (1 - p) + entry * p
        ), 0, 0
      ]).flat().concat([0, 0, 0, 1, 0]);
      primitives.push(`<feColorMatrix type="matrix" values="${matrix.map(cleanNumber).join(' ')}"/>`);
    } else if (fn.name === 'drop-shadow') {
      const colorMatch = args.match(/rgba?\([^)]+\)|#[0-9a-f]{3,8}|\b[a-z]+\b/i);
      const color = parseRgba(colorMatch ? colorMatch[0] : '#000');
      const lengths = args.replace(colorMatch ? colorMatch[0] : '', '').trim().split(/\s+/);
      const dx = parseCssNumber(lengths[0]);
      const dy = parseCssNumber(lengths[1]);
      const blur = parseCssNumber(lengths[2]);
      maxSpread = Math.max(maxSpread, Math.abs(dx) + Math.abs(dy) + blur * 1.5);
      primitives.push(`<feDropShadow dx="${cleanNumber(dx)}" dy="${cleanNumber(dy)}" stdDeviation="${cleanNumber(blur / 2)}" flood-color="${escapeXml(color.color)}" flood-opacity="${cleanNumber(color.opacity)}"/>`);
    } else {
      warnings.add(`A função CSS filter(${fn.name}) ainda não possui conversão SVG e foi ignorada.`);
    }
  }

  if (!primitives.length) return '';
  const region = filterRegion(maxSpread, width, height);
  const filterId = `css-filter-${id}`;
  defs.push(
    `<filter id="${filterId}" filterUnits="objectBoundingBox" x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" color-interpolation-filters="sRGB">${primitives.join('')}</filter>`
  );
  return `filter="url(#${filterId})"`;
}
