import { cleanNumber } from '../utils/number.js';
import { parseRgba } from '../utils/color.js';
import { escapeXml } from '../utils/xml.js';
import { addShadowFilter } from './filter.js';
import { buildAnimationMarkup } from './animation.js';
import type { TextFragment } from '../types/index.js';

type SvgTextAnchor = 'start' | 'middle' | 'end';

interface TextPosition {
  x: number;
  anchor: SvgTextAnchor;
}

function pickFontFamily(source: string | undefined): string {
  const raw = String(source || '').trim();
  if (!raw) return 'Arial, Helvetica, sans-serif';

  const generic = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
    'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded'
  ]);

  const families = raw.split(',').map(f => f.trim()).filter(Boolean);
  const generics = families.filter(f =>
    generic.has(f.replace(/^['"]|['"]$/g, '').toLowerCase())
  );

  if (generics.includes('sans-serif') && families.length === 1) {
    return 'Arial, Helvetica, sans-serif';
  }
  if (generics.includes('monospace') && families.length === 1) {
    return '"Courier New", Courier, monospace';
  }
  if (generics.includes('serif') && families.length === 1) {
    return 'Georgia, "Times New Roman", serif';
  }

  return raw;
}

/**
 * Aplica `text-transform` do CSS no texto.
 *
 * O CSS aplica isso visualmente, então o `nodeValue` do DOM permanece
 * com o caso original. Como o SVG não tem `text-transform`, aplicamos
 * aqui para reproduzir o mesmo resultado visual.
 */
function applyTextTransform(text: string, transform: string | undefined): string {
  const t = String(transform || '').trim().toLowerCase();
  if (!t || t === 'none') return text;
  if (t === 'uppercase') return text.toUpperCase();
  if (t === 'lowercase') return text.toLowerCase();
  if (t === 'capitalize') {
    return text.replace(/\b(\p{L})/gu, (_, c: string) => c.toUpperCase());
  }
  return text;
}

function resolveTextPosition(fragment: TextFragment): TextPosition {
  const style = fragment.style as Record<string, string>;
  const align = String(style.textAlign || 'start').trim().toLowerCase();
  const direction = String(style.direction || 'ltr').trim().toLowerCase();
  const rtl = direction === 'rtl';

  const left = fragment.x;
  const right = fragment.x + Math.max(0, fragment.width);
  const center = fragment.x + Math.max(0, fragment.width) / 2;

  if (align === 'center' || align === '-webkit-center') {
    return { x: center, anchor: 'middle' };
  }

  if (align === 'right') {
    return { x: right, anchor: rtl ? 'start' : 'end' };
  }

  if (align === 'left') {
    return { x: left, anchor: rtl ? 'end' : 'start' };
  }

  if (align === 'end') {
    return { x: rtl ? left : right, anchor: 'end' };
  }

  return { x: rtl ? right : left, anchor: 'start' };
}

export function textAttributes(style: Record<string, string>): string {
  const source =
    style.WebkitTextFillColor &&
    style.WebkitTextFillColor !== 'currentcolor'
      ? style.WebkitTextFillColor
      : style.color || '#000000';

  const color = parseRgba(source);

  const attrs = [
    `fill="${escapeXml(color.color || '#000')}"`,
    `fill-opacity="${cleanNumber(color.opacity)}"`,
    `font-family="${escapeXml(pickFontFamily(style.fontFamily))}"`,
    `font-size="${escapeXml(style.fontSize || '16px')}"`,
    `font-weight="${escapeXml(style.fontWeight || '400')}"`,
    `font-style="${escapeXml(style.fontStyle || 'normal')}"`,
    `font-stretch="${escapeXml(style.fontStretch || 'normal')}"`,
    `font-kerning="${escapeXml(style.fontKerning || 'auto')}"`
  ];

  if (
    style.letterSpacing &&
    style.letterSpacing !== 'normal' &&
    style.letterSpacing !== '0px'
  ) {
    attrs.push(`letter-spacing="${escapeXml(style.letterSpacing)}"`);
  }

  if (style.direction) {
    attrs.push(`direction="${escapeXml(style.direction)}"`);
  }

  if (style.unicodeBidi) {
    attrs.push(`unicode-bidi="${escapeXml(style.unicodeBidi)}"`);
  }

  const decoration = style.textDecorationLine;
  if (decoration && decoration !== 'none') {
    attrs.push(`text-decoration="${escapeXml(decoration)}"`);
  }

  attrs.push('text-rendering="geometricPrecision"');
  return attrs.join(' ');
}

export function renderText(
  fragment: TextFragment,
  defs: string[],
  warnings: Set<string>,
  id: string
): string {
  const textAnimations = (fragment.animations || []).filter(animation =>
    (animation.keyframes || []).some(
      frame => frame.color != null || frame.fill != null
    )
  );

  const colorAnimation = textAnimations.find(animation =>
    animation.keyframes.some(frame => frame.color != null || frame.fill != null)
  );

  const baseTextStyle = colorAnimation
    ? {
        ...fragment.style,
        color: (colorAnimation.base?.color as string | undefined) ?? fragment.style.color,
        WebkitTextFillColor:
          (colorAnimation.base?.WebkitTextFillColor as string | undefined) ??
          fragment.style.WebkitTextFillColor
      }
    : fragment.style;

  const attrs = textAttributes(baseTextStyle as Record<string, string>);
  const position = resolveTextPosition(fragment);
  const shadow = addShadowFilter(fragment.style.textShadow, defs, id);

  // Aplica text-transform do CSS no texto renderizado. O SVG não tem
  // `text-transform`, então reproduzimos o efeito no próprio nó de texto.
  const transformedText = applyTextTransform(
    fragment.text,
    (fragment.style as Record<string, string>).textTransform
  );
  const hasTransform = transformedText !== fragment.text;

  // Quando o texto foi transformado (ex: uppercase), a largura medida no
  // HTML corresponde ao texto original. Forçar textLength com essa largura
  // faria o SVG espremer o texto. Nesses casos, deixamos o SVG medir o
  // próprio texto e confiamos no text-anchor para centralizar.
  const textLength = !hasTransform && fragment.width > 0
    ? `textLength="${cleanNumber(fragment.width)}" lengthAdjust="spacingAndGlyphs"`
    : '';

  const filter = shadow ? ` ${shadow}` : '';
  const animation = buildAnimationMarkup(textAnimations, 'text', warnings);

  const preserve = /^(?:pre|break-spaces)/.test(fragment.style.whiteSpace || '')
    ? ' xml:space="preserve"'
    : '';

  return (
    `<text x="${cleanNumber(position.x)}" ` +
    `y="${cleanNumber(fragment.baseline)}" ` +
    `text-anchor="${position.anchor}" ` +
    `${attrs} ${textLength}${filter}${preserve}>` +
    `${escapeXml(transformedText)}` +
    `${animation}</text>`
  );
}
