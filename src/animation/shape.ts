import { prepareAnimation } from './frames.js';
import { buildTiming, initialSetMarkup } from './timing.js';
import { samplesFor } from './sampling.js';
import { escapeXml } from '../utils/xml.js';
import { roundedRectPath } from '../svg/shape.js';
import type {
  AnimationInput,
  AnimationKeyframe,
  PreparedAnimation,
  ShapeData
} from '../types/index.js';

export function shapeAnimationChanges(animation: PreparedAnimation, key: keyof ShapeData | 'radii'): boolean {
  const values = animation.frames
    .map(frame => frame.shape ? frame.shape[key as keyof ShapeData] : undefined)
    .filter(value => value != null);

  if (values.length < 2) return false;
  const first = values[0];

  if (key === 'radii') {
    return values.some(value => {
      const radii = value as ShapeData['radii'];
      const firstRadii = first as ShapeData['radii'];
      return (['tl', 'tr', 'br', 'bl'] as const).some(corner =>
        radii[corner].some((number, index) =>
          Math.abs(number - (firstRadii[corner][index] ?? 0)) > 0.001
        )
      );
    });
  }

  return values.some(value => Math.abs(Number(value) - Number(first)) > 0.001);
}

export function mergeShapeAnimations(
  animations: AnimationInput[],
  warnings: Set<string>
): PreparedAnimation[] {
  const groups = new Map<string, PreparedAnimation[]>();

  for (const source of animations) {
    if (!(source.keyframes || []).some(frame => frame.shape)) continue;

    const prepared = prepareAnimation(source);
    if (!prepared || !prepared.frames.some(frame => frame.shape)) continue;

    const signature = JSON.stringify({
      duration: prepared.duration,
      delay: prepared.delay,
      iterations: prepared.iterations,
      fill: prepared.fill,
      timeline: prepared.frames.map(frame => [
        Number(frame.offset.toFixed(7)),
        frame.easing || 'linear'
      ])
    });

    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature)!.push(prepared);
  }

  const merged: PreparedAnimation[] = [];

  for (const group of groups.values()) {
    if (group.length === 1) {
      merged.push(group[0]!);
      continue;
    }

    const reference = group[0]!;
    const compatible = group.every(animation =>
      animation.frames.length === reference.frames.length &&
      animation.frames.every((frame, index) =>
        Math.abs(frame.offset - reference.frames[index]!.offset) < 0.000001
      )
    );

    if (!compatible) {
      warnings.add(
        'Animações geométricas simultâneas com sequências de keyframes diferentes não puderam ser combinadas em um único caminho SVG.'
      );
      merged.push(...group);
      continue;
    }

    const dimensionKeys = ['x', 'y', 'width', 'height'] as const;
    const owners: Record<string, PreparedAnimation | undefined> = Object.fromEntries(
      dimensionKeys.map(key => [
        key,
        group.filter(animation => shapeAnimationChanges(animation, key)).at(-1) ||
          group.find(animation => animation.frames.some(frame => frame.shape))
      ])
    );
    const radiiOwner =
      group.filter(animation => shapeAnimationChanges(animation, 'radii')).at(-1) ||
      group.find(animation => animation.frames.some(frame => frame.shape?.radii));

    const frames: AnimationKeyframe[] = reference.frames.map((referenceFrame, index) => {
      const shape: ShapeData = { ...(referenceFrame.shape || {
        x: 0, y: 0, width: 0, height: 0,
        radii: { tl: [0, 0], tr: [0, 0], br: [0, 0], bl: [0, 0] }
      }) };

      for (const key of dimensionKeys) {
        const candidate = owners[key]?.frames[index]?.shape?.[key];
        if (candidate != null) (shape as unknown as Record<string, number>)[key] = candidate;
      }

      const radii = radiiOwner?.frames[index]?.shape?.radii;
      if (radii) {
        shape.radii = {
          tl: [...(radii.tl || [0, 0])] as [number, number],
          tr: [...(radii.tr || [0, 0])] as [number, number],
          br: [...(radii.br || [0, 0])] as [number, number],
          bl: [...(radii.bl || [0, 0])] as [number, number]
        };
      }

      return { ...referenceFrame, shape };
    });

    merged.push({ ...reference, frames });
  }

  return merged;
}

export function buildShapeAnimationMarkup(
  animations: AnimationInput[],
  node: { shape: ShapeData },
  warnings: Set<string>,
  inset = 0
): string {
  const output: string[] = [];
  const basePath = roundedRectPath(node.shape, inset);
  const preparedAnimations = mergeShapeAnimations(animations, warnings);

  for (const animation of preparedAnimations) {
    const samples = samplesFor(
      animation.frames,
      frame => (frame.shape ? roundedRectPath(frame.shape, inset) : null),
      basePath
    );
    const timing = buildTiming(animation, samples);
    if (!timing) continue;

    const firstValue = (samples[0]?.value as string | undefined) ?? basePath;
    const initialSet = initialSetMarkup('d', animation, firstValue);

    output.push(
      `${initialSet}<animate attributeName="d" values="${escapeXml(samples.map(sample => sample.value as string).join(';'))}" ${timing}/>`
    );
  }

  return output.join('');
}
