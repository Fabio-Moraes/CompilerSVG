import { cleanNumber } from '../utils/number.js';
import { parseRgba } from '../utils/color.js';
import { escapeXml } from '../utils/xml.js';
import { parseBackgroundPosition } from '../parsing/background.js';
import { prepareAnimation } from '../animation/frames.js';
import { samplesFor } from '../animation/sampling.js';
import { buildTiming, initialSetMarkup } from '../animation/timing.js';
import type {
  AnimationInput,
  AnimationKeyframe
} from '../types/index.js';

export interface GradientInfo {
  boxWidth: number;
  boxHeight: number;
  imageWidth: number;
  imageHeight: number;
}

const IGNORED_KEYS = new Set<string>([
  'offset',
  'easing',
  'composite',
  'computedOffset',
  'transformMatrix',
  'transformRotation',
  'shape',
  'width',
  'height',
  'borderRadius',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
  'background',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius'
]);

export type AnimationTarget = 'group' | 'text' | 'gradient' | 'background';

export function buildAnimationMarkup(
  animations: AnimationInput[],
  target: AnimationTarget,
  warnings: Set<string>,
  gradientInfo: GradientInfo | null = null
): string {
  const output: string[] = [];

  for (const source of animations || []) {
    const animation = prepareAnimation(source);
    if (!animation) continue;

    const frames = animation.frames;
    const properties = new Set<string>();

    for (const frame of frames) {
      for (const key of Object.keys(frame)) {
        if (!IGNORED_KEYS.has(key) && (frame as Record<string, unknown>)[key] != null) {
          properties.add(key);
        }
      }
    }

    for (const property of properties) {
      const baseRec = animation.base as Record<string, unknown>;
      const values = frames
        .map(frame => (frame as Record<string, unknown>)[property] ?? baseRec[property])
        .filter(value => value != null)
        .map(value => typeof value === 'object' ? JSON.stringify(value) : String(value));
      if (new Set(values).size < 2) continue;

      const supported = new Set([
        'opacity', 'color', 'fill', 'stroke', 'transform',
        'backgroundPosition', 'backgroundColor'
      ]);

      const ownedElsewhere: Record<string, string> = {
        backgroundPosition: 'gradient',
        backgroundColor: 'background'
      };

      if (ownedElsewhere[property] && ownedElsewhere[property] !== target) continue;

      const silent = new Set(['translate', 'rotate', 'scale']);
      if (silent.has(property)) continue;

      if (!supported.has(property)) {
        warnings.add(
          `A animação da propriedade "${property}" ainda não possui conversão SVG nesta versão.`
        );
        continue;
      }

      const base = animation.base as Record<string, unknown>;

      if (property === 'opacity' && target === 'group') {
        const samples = samplesFor(frames, frame => frame.opacity, base.opacity);
        const timing = buildTiming(animation, samples);
        if (!timing) continue;

        const initialSet = initialSetMarkup('opacity', animation, samples[0]?.value);
        output.push(
          `${initialSet}<animate attributeName="opacity" values="${escapeXml(samples.map(sample => sample.value).join(';'))}" ${timing}/>`
        );
      } else if (
        (property === 'color' || property === 'fill') &&
        (target === 'group' || target === 'text')
      ) {
        const baseColor = base[property] ?? base.color;
        const samples = samplesFor(frames, frame => (frame as Record<string, unknown>)[property], baseColor);
        const timing = buildTiming(animation, samples);
        if (!timing) continue;

        const colorValues = samples.map(sample => parseRgba(sample.value as string));
        const initialFill = initialSetMarkup('fill', animation, colorValues[0]?.color);
        output.push(
          `${initialFill}<animate attributeName="fill" values="${escapeXml(colorValues.map(sample => sample.color).join(';'))}" ${timing}/>`
        );
        if (colorValues.some(sample => Math.abs(sample.opacity - 1) > 0.00001)) {
          const initialOpacity = initialSetMarkup('fill-opacity', animation, colorValues[0]?.opacity);
          output.push(
            `${initialOpacity}<animate attributeName="fill-opacity" values="${colorValues.map(sample => cleanNumber(sample.opacity)).join(';')}" ${timing}/>`
          );
        }
      } else if (property === 'stroke' && target === 'group') {
        const samples = samplesFor(frames, frame => frame.stroke, null);
        const timing = buildTiming(animation, samples);
        if (!timing) continue;

        const initialSet = initialSetMarkup('stroke', animation, samples[0]?.value);
        output.push(
          `${initialSet}<animate attributeName="stroke" values="${escapeXml(samples.map(sample => sample.value).join(';'))}" ${timing}/>`
        );
      } else if (property === 'transform') {
        continue;
      } else if (property === 'backgroundPosition' && target === 'gradient' && gradientInfo) {
        const positionOf = (value: string): string => {
          const pos = parseBackgroundPosition(
            value,
            gradientInfo.boxWidth,
            gradientInfo.boxHeight,
            gradientInfo.imageWidth,
            gradientInfo.imageHeight
          );
          return `${cleanNumber(pos.x)} ${cleanNumber(pos.y)}`;
        };

        const basePosition = base.backgroundPosition
          ? positionOf(base.backgroundPosition as string)
          : null;

        const samples = samplesFor(
          frames,
          frame => (frame.backgroundPosition != null ? positionOf(frame.backgroundPosition) : null),
          basePosition
        );
        const timing = buildTiming(animation, samples);
        if (!timing) continue;

        const initialSet = initialSetMarkup(
          'gradientTransform',
          animation,
          `translate(${samples[0]?.value || '0 0'})`
        );
        output.push(
          `${initialSet}<animateTransform attributeName="gradientTransform" type="translate" values="${samples.map(sample => sample.value).join(';')}" ${timing}/>`
        );
      } else if (property === 'backgroundColor' && target === 'background') {
        const samples = samplesFor(frames, frame => frame.backgroundColor, base.backgroundColor);
        const timing = buildTiming(animation, samples);
        if (!timing) continue;

        const colorValues = samples.map(sample => parseRgba(sample.value as string));
        const initialFill = initialSetMarkup('fill', animation, colorValues[0]?.color);
        output.push(
          `${initialFill}<animate attributeName="fill" values="${escapeXml(colorValues.map(sample => sample.color).join(';'))}" ${timing}/>`
        );
        if (colorValues.some(sample => Math.abs(sample.opacity - 1) > 0.00001)) {
          const initialOpacity = initialSetMarkup('fill-opacity', animation, colorValues[0]?.opacity);
          output.push(
            `${initialOpacity}<animate attributeName="fill-opacity" values="${colorValues.map(sample => cleanNumber(sample.opacity)).join(';')}" ${timing}/>`
          );
        }
      }
    }
  }

  return output.join('');
}

export type { AnimationKeyframe };