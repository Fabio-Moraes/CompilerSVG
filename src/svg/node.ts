import { cleanNumber, parseCssNumber } from '../utils/number.js';
import { escapeXml } from '../utils/xml.js';
import { borderInfo, renderBorder, renderAnimatedBorder } from './border.js';
import { buildGradient } from './gradient.js';
import { addCssFilter, addShadowFilter } from './filter.js';
import { addCssClipPath, overflowClipAttr } from './clip.js';
import { renderText } from './text.js';
import { buildAnimationMarkup } from './animation.js';
import { buildTransformAnimationMarkup } from '../animation/transform-markup.js';
import { buildShapeAnimationMarkup } from '../animation/shape.js';
import { roundedRectPath, resolveBorderRadius } from './shape.js';
import type { ExtractedNode, RenderState } from '../types/index.js';

function matrixTransform(node: ExtractedNode): string {
  const hasAnimatedTransform = (node.animations || []).some(animation => {
    const transformFrames = (animation.keyframes || []).filter(frame => frame.transform != null);
    return (
      transformFrames.length >= 2 &&
      transformFrames.every(frame => Array.isArray(frame.transformMatrix))
    );
  });

  if (hasAnimatedTransform) return '';

  const matrix = node.transformMatrix;
  if (!Array.isArray(matrix) || matrix.length !== 6) return '';

  const [a, b, c, d, e, f] = matrix;
  const origin = node.transformOrigin || [0, 0];
  const ox = node.x + (Number(origin[0]) || 0);
  const oy = node.y + (Number(origin[1]) || 0);

  const identity =
    Math.abs(a - 1) < 1e-7 &&
    Math.abs(d - 1) < 1e-7 &&
    Math.abs(b) < 1e-7 &&
    Math.abs(c) < 1e-7 &&
    Math.abs(e) < 1e-7 &&
    Math.abs(f) < 1e-7;

  if (identity) return '';

  return (
    `transform="translate(${cleanNumber(ox)} ${cleanNumber(oy)}) ` +
    `matrix(${matrix.map(cleanNumber).join(' ')}) ` +
    `translate(${cleanNumber(-ox)} ${cleanNumber(-oy)})"`
  );
}

function parseRgbaSafe(source: string): { color: string; opacity: number } {
  const s = String(source || '').trim();
  if (!s) return { color: 'none', opacity: 1 };
  if (s === 'transparent') return { color: 'transparent', opacity: 0 };
  const match = s.match(
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i
  );
  if (match) {
    const opacity = match[4] == null
      ? 1
      : match[4].endsWith('%')
        ? Number(match[4].slice(0, -1)) / 100
        : Number(match[4]);
    return {
      color: `rgb(${match[1]},${match[2]},${match[3]})`,
      opacity: Math.max(0, Math.min(1, opacity))
    };
  }
  return { color: s, opacity: 1 };
}

export function renderNode(node: ExtractedNode, state: RenderState): string {
  if (!node || node.display === 'none') return '';

  const id = state.nextId++;
  const parts: string[] = [];
  const style = node.style || {};
  const defs = state.defs;
  const warnings = state.warnings;
  const transform = matrixTransform(node);

  const opacityAnimations = (node.animations || []).filter(animation => {
    const values = (animation.keyframes || [])
      .map(frame => frame.opacity)
      .filter(value => value != null)
      .map(Number);
    return values.length > 1 && values.some(value =>
      Math.abs(value - values[0]!) > 0.000001
    );
  });

  const underlyingOpacity = opacityAnimations[0]?.base?.opacity;
  const opacity = Math.max(0, Math.min(1, parseCssNumber(
    opacityAnimations.length ? (underlyingOpacity as number | undefined) : style.opacity,
    1
  )));

  const groupAttrs: string[] = [];
  if (transform) groupAttrs.push(transform);
  if (opacity !== 1) groupAttrs.push(`opacity="${cleanNumber(opacity)}"`);

  if (style.visibility && style.visibility !== 'visible') {
    groupAttrs.push(`visibility="${escapeXml(style.visibility)}"`);
  }

  if (style.mixBlendMode && style.mixBlendMode !== 'normal') {
    groupAttrs.push(`style="mix-blend-mode:${escapeXml(style.mixBlendMode)}"`);
  }

  const localAttrs: string[] = [];
  const cssFilter = addCssFilter(style.filter, defs, id, warnings);
  if (cssFilter) localAttrs.push(cssFilter);
  const clipPath = addCssClipPath(style.clipPath, node, defs, id, warnings);
  if (clipPath) localAttrs.push(clipPath);

  const backgroundImage = style.backgroundImage || 'none';
  let fill = 'none';
  let fillOpacity = 1;

  if (/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(backgroundImage)) {
    fill = buildGradient(node, defs, warnings, id) || 'none';
  } else if (backgroundImage !== 'none') {
    warnings.add(
      `background-image "${backgroundImage.slice(0, 80)}" não é um gradiente SVG suportado ou uma imagem vetorial convertível e foi ignorado.`
    );
  } else {
    const bg = parseRgbaSafe(style.backgroundColor || 'transparent');
    if (bg.color !== 'transparent' && bg.opacity > 0) {
      fill = bg.color;
      fillOpacity = bg.opacity;
    }
  }

  if (String(style.boxShadow || '').includes('inset')) {
    warnings.add('box-shadow inset não é reproduzido nesta versão; apenas sombras externas são convertidas.');
  }

  const border = borderInfo(style);
  const radius = resolveBorderRadius(
    style.borderTopLeftRadius,
    node.width,
    node.height
  );

  if (border?.unequal) {
    warnings.add(
      'Bordas com larguras diferentes são aproximadas individualmente; em caixas não circulares, os cantos das bordas podem ser simplificados.'
    );
  }

  const backgroundColorAnimations = (node.animations || []).filter(animation =>
    (animation.keyframes || []).some(frame => frame.backgroundColor != null)
  );
  const hasAnimatedBackground = backgroundColorAnimations.length > 0;
  const isGradientBackground = fill !== 'none' &&
    /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(backgroundImage);
  const gradientUnderlay = isGradientBackground && hasAnimatedBackground;

  if (!isGradientBackground && hasAnimatedBackground) {
    const baseColorValue =
      (backgroundColorAnimations[0]?.base?.backgroundColor as string | undefined) ??
      style.backgroundColor ??
      'transparent';
    const baseColor = parseRgbaSafe(baseColorValue);
    fill = baseColor.color;
    fillOpacity = baseColor.opacity;
  }

  const hasAnimatedGeometry = Boolean(node.layoutAnimation) ||
    (node.animations || []).some(animation =>
      (animation.keyframes || []).some(frame => frame.shape != null)
    );

  const radii = node.shape?.radii || {
    tl: [radius.rx, radius.ry] as [number, number],
    tr: [radius.rx, radius.ry] as [number, number],
    br: [radius.rx, radius.ry] as [number, number],
    bl: [radius.rx, radius.ry] as [number, number]
  };
  const cornerRadii = Object.values(radii);
  const firstRadius = cornerRadii[0] || [0, 0];
  const uniformCornerRadii = cornerRadii.every(pair =>
    Math.abs(pair[0] - firstRadius[0]!) < 0.001 &&
    Math.abs(pair[1] - firstRadius[1]!) < 0.001
  );
  const needsPathGeometry = Boolean(hasAnimatedGeometry || !uniformCornerRadii);
  const hasBackground = fill !== 'none' || Boolean(border) || hasAnimatedBackground;

  if (hasBackground) {
    const shadow = addShadowFilter(style.boxShadow, defs, `box-${id}`);
    const paintBox = node.backgroundViewport
      ? { x: 0, y: 0, width: state.viewport.width, height: state.viewport.height }
      : { x: node.x, y: node.y, width: node.width, height: node.height };
    const geometryAnimations = node.layoutAnimation
      ? [node.layoutAnimation]
      : (node.animations || []);
    const shapeAnimation = hasAnimatedGeometry && node.shape
      ? buildShapeAnimationMarkup(geometryAnimations, { shape: node.shape }, warnings)
      : '';
    const d = node.shape ? escapeXml(roundedRectPath(node.shape)) : '';

    if (gradientUnderlay) {
      const baseColorValue =
        (backgroundColorAnimations[0]?.base?.backgroundColor as string | undefined) ??
        style.backgroundColor ??
        'transparent';
      const baseColor = parseRgbaSafe(baseColorValue);
      const colorAnimation = buildAnimationMarkup(
        backgroundColorAnimations,
        'background',
        warnings
      );

      if (needsPathGeometry && node.shape && !node.backgroundViewport) {
        parts.push(
          `<path d="${d}" fill="${escapeXml(baseColor.color)}" fill-opacity="${cleanNumber(baseColor.opacity)}">${shapeAnimation}${colorAnimation}</path>`
        );
        parts.push(
          `<path d="${d}" fill="${escapeXml(fill)}" ${shadow}>${shapeAnimation}</path>`
        );
        if (border) {
          parts.push(hasAnimatedGeometry
            ? renderAnimatedBorder(node, border, warnings, radius)
            : renderBorder(node, border, radius));
        }
      } else {
        parts.push(
          `<rect x="${cleanNumber(paintBox.x)}" y="${cleanNumber(paintBox.y)}" width="${cleanNumber(paintBox.width)}" height="${cleanNumber(paintBox.height)}" fill="${escapeXml(baseColor.color)}" fill-opacity="${cleanNumber(baseColor.opacity)}">${colorAnimation}</rect>`
        );
        parts.push(
          `<rect x="${cleanNumber(paintBox.x)}" y="${cleanNumber(paintBox.y)}" width="${cleanNumber(paintBox.width)}" height="${cleanNumber(paintBox.height)}" fill="${escapeXml(fill)}" ${shadow}/>`
        );
        if (border) parts.push(renderBorder(node, border, radius));
      }
    } else {
      const animations = buildAnimationMarkup(
        node.animations || [],
        'background',
        warnings
      );

      if (needsPathGeometry && node.shape && !node.backgroundViewport) {
        parts.push(
          `<path d="${d}" fill="${escapeXml(fill)}" fill-opacity="${cleanNumber(fillOpacity)}" ${shadow}>${shapeAnimation}${animations}</path>`
        );
        if (border) {
          parts.push(hasAnimatedGeometry
            ? renderAnimatedBorder(node, border, warnings, radius)
            : renderBorder(node, border, radius));
        }
      } else {
        parts.push(
          `<rect x="${cleanNumber(paintBox.x)}" y="${cleanNumber(paintBox.y)}" width="${cleanNumber(paintBox.width)}" height="${cleanNumber(paintBox.height)}" rx="${cleanNumber(node.backgroundViewport ? 0 : firstRadius[0]!)}" ry="${cleanNumber(node.backgroundViewport ? 0 : firstRadius[1]!)}" fill="${escapeXml(fill)}" fill-opacity="${cleanNumber(fillOpacity)}" ${shadow}>${animations}</rect>`
        );
        if (border) parts.push(renderBorder(node, border, radius));
      }
    }
  }

  const decorationEnd = parts.length;

  if (node.tag === 'img' && node.src) {
    const preserve = node.style.objectFit === 'cover'
      ? 'xMidYMid slice'
      : node.style.objectFit === 'fill'
        ? 'none'
        : 'xMidYMid meet';

    parts.push(
      `<image x="${cleanNumber(node.x)}" y="${cleanNumber(node.y)}" width="${cleanNumber(node.width)}" height="${cleanNumber(node.height)}" href="${escapeXml(node.src)}" preserveAspectRatio="${preserve}"/>`
    );
  }

  // ::before vem ANTES do texto/conteúdo
  if (node.before) {
    parts.push(renderNode(node.before, state));
  }

  if (Array.isArray(node.content)) {
    for (const item of node.content) {
      if (item.type === 'text') {
        for (const fragment of item.fragments || []) {
          parts.push(renderText(fragment, defs, warnings, `text-${state.nextId++}`));
        }
      } else if (item.type === 'element') {
        parts.push(renderNode(item.node, state));
      }
    }
  } else {
    for (const fragment of node.text || []) {
      parts.push(renderText(fragment, defs, warnings, `text-${state.nextId++}`));
    }
    for (const child of node.children || []) {
      parts.push(renderNode(child, state));
    }
  }

  // ::after vem DEPOIS do conteúdo
  if (node.after) {
    parts.push(renderNode(node.after, state));
  }

  const overflowClip = overflowClipAttr(node, style, defs, id, warnings, hasAnimatedGeometry);
  const contentParts = parts.splice(decorationEnd);

  if (overflowClip && contentParts.length) {
    parts.push(`<g ${overflowClip}>${contentParts.join('')}</g>`);
  } else {
    parts.push(...contentParts);
  }

  const animation = buildAnimationMarkup(
    node.animations || [],
    'group',
    warnings
  );

  const inner = localAttrs.length
    ? `<g ${localAttrs.join(' ')}>${parts.join('')}</g>`
    : parts.join('');

  const content = buildTransformAnimationMarkup(
    node.animations,
    node,
    warnings,
    inner
  );

  return `<g${groupAttrs.length ? ' ' + groupAttrs.join(' ') : ''}>${animation}${content}</g>`;
}