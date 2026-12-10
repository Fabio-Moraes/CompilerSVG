import { prepareAnimation } from './frames.js';
import { buildTiming, initialSetMarkup } from './timing.js';
import { samplesFor } from './sampling.js';
import { cleanNumber } from '../utils/number.js';
import type {
  AnimationInput,
  ExtractedNode,
  Matrix2D,
  PreparedAnimation
} from '../types/index.js';

export interface DecomposedMatrix {
  translateX: number;
  translateY: number;
  rotate: number;
  skewX: number;
  scaleX: number;
  scaleY: number;
}

export function decomposeTransformMatrix(matrix: Matrix2D | undefined): DecomposedMatrix | null {
  if (!Array.isArray(matrix) || matrix.length !== 6) return null;

  let [a, b, c, d, e, f] = matrix.map(Number) as [number, number, number, number, number, number];
  if (![a, b, c, d, e, f].every(Number.isFinite)) return null;

  const epsilon = 1e-8;
  let scaleX = Math.hypot(a, b);
  if (scaleX < epsilon) return null;

  a /= scaleX;
  b /= scaleX;

  let shear = a * c + b * d;
  c -= a * shear;
  d -= b * shear;

  let scaleY = Math.hypot(c, d);
  if (scaleY < epsilon) return null;

  if (a * d - b * c < 0) scaleY = -scaleY;
  shear /= scaleY;

  return {
    translateX: e,
    translateY: f,
    rotate: Math.atan2(b, a) * 180 / Math.PI,
    skewX: Math.atan(shear) * 180 / Math.PI,
    scaleX,
    scaleY
  };
}

interface VectorParts {
  translateX: number;
  translateY: number;
  rotate: number;
  skewX: number;
  scaleX: number;
  scaleY: number;
}

function buildVector(frame: { transformMatrix?: Matrix2D; transformRotation?: number }): VectorParts | null {
  const parts = decomposeTransformMatrix(frame.transformMatrix);
  if (!parts) return null;
  return {
    translateX: parts.translateX,
    translateY: parts.translateY,
    rotate: Number.isFinite(frame.transformRotation) ? frame.transformRotation! : parts.rotate,
    skewX: parts.skewX,
    scaleX: parts.scaleX,
    scaleY: parts.scaleY
  };
}

function vectorToArray(v: VectorParts): number[] {
  return [v.translateX, v.translateY, v.rotate, v.skewX, v.scaleX, v.scaleY];
}

export function buildTransformAnimationMarkup(
  animations: AnimationInput[] | undefined,
  nodeInfo: ExtractedNode,
  warnings: Set<string>,
  content: string
): string {
  let output = content;

  for (const source of animations || []) {
    const animation = prepareAnimation(source);
    if (!animation) continue;

    const frames = animation.frames;
    const hasTransform = frames.some(frame => frame.transformMatrix != null);
    if (!hasTransform) continue;

    const origin = nodeInfo.transformOrigin || [0, 0];
    const originX = (nodeInfo.x || 0) + (Number(origin[0]) || 0);
    const originY = (nodeInfo.y || 0) + (Number(origin[1]) || 0);

    let singular = false;
    const toVector = (frame: { transformMatrix?: Matrix2D; transformRotation?: number }): number[] | null => {
      const v = buildVector(frame);
      if (!v) { singular = true; return null; }
      return vectorToArray(v);
    };

    const baseMatrix = animation.base?.transformMatrix;
    const baseVector = Array.isArray(baseMatrix) ? toVector({ transformMatrix: baseMatrix }) : null;

    const samples = samplesFor(
      frames,
      frame => (frame.transformMatrix != null ? toVector(frame) : null),
      baseVector
    );

    if (singular) {
      warnings.add(
        'Uma animação transform contém uma matriz singular ou não conversível em translate, rotate, skewX e scale; essa animação foi omitida.'
      );
      continue;
    }

    if (samples.length < 2) {
      warnings.add('Uma animação transform não possui keyframes suficientes para conversão SVG.');
      continue;
    }

    const decomposed = samples.map(sample => {
      const arr = sample.value as number[];
      return {
        ...sample,
        parts: {
          translateX: arr[0]!,
          translateY: arr[1]!,
          rotate: arr[2]!,
          skewX: arr[3]!,
          scaleX: arr[4]!,
          scaleY: arr[5]!
        }
      };
    });

    const timing = buildTiming(animation, samples);
    if (!timing) continue;

    const components = [
      {
        type: 'translate' as const,
        identity: [0, 0],
        values: decomposed.map(s =>
          `${cleanNumber(s.parts.translateX)} ${cleanNumber(s.parts.translateY)}`
        )
      },
      {
        type: 'rotate' as const,
        identity: [0],
        values: decomposed.map(s => cleanNumber(s.parts.rotate))
      },
      {
        type: 'skewX' as const,
        identity: [0],
        values: decomposed.map(s => cleanNumber(s.parts.skewX))
      },
      {
        type: 'scale' as const,
        identity: [1, 1],
        values: decomposed.map(s =>
          `${cleanNumber(s.parts.scaleX)} ${cleanNumber(s.parts.scaleY)}`
        )
      }
    ];

    const baseParts = decomposeTransformMatrix(animation.base?.transformMatrix);
    const baseStatic = baseParts
      ? {
          translate: `${cleanNumber(baseParts.translateX)} ${cleanNumber(baseParts.translateY)}`,
          rotate: cleanNumber(baseParts.rotate),
          skewX: cleanNumber(baseParts.skewX),
          scale: `${cleanNumber(baseParts.scaleX)} ${cleanNumber(baseParts.scaleY)}`
        }
      : null;

    const identity: Record<string, string> = {
      translate: '0 0',
      rotate: '0',
      skewX: '0',
      scale: '1 1'
    };
    const baseIsIdentity = (type: string): boolean => {
      if (!baseStatic) return true;
      return (baseStatic as Record<string, string>)[type] === identity[type];
    };

    const activeComponents = components.filter(component => {
      const parsed = component.values.map(value => value.split(/\s+/).map(Number));
      const first = parsed[0]!;
      const constant = parsed.every(values =>
        values.length === first.length &&
        values.every((value, index) => Math.abs(value - first[index]!) < 1e-7)
      );
      const isIdentity = first.length === component.identity.length &&
        first.every((value, index) => Math.abs(value - component.identity[index]!) < 1e-7);
      return !(constant && isIdentity && baseIsIdentity(component.type));
    });

    if (activeComponents.length) {
      output =
        `<g transform="translate(${cleanNumber(-originX)} ${cleanNumber(-originY)})">` +
        `${output}</g>`;

      for (const component of activeComponents.slice().reverse()) {
        const values = component.values.join(';');
        const firstValue = component.values[0]!;
        const initialSet = initialSetMarkup(
          'transform',
          animation,
          `${component.type}(${firstValue})`
        );
        const staticBase = baseStatic && !baseIsIdentity(component.type)
          ? ` transform="${component.type}(${(baseStatic as Record<string, string>)[component.type]})"`
          : '';
        output =
          `<g${staticBase}>${initialSet}<animateTransform attributeName="transform" type="${component.type}" values="${values}" ${timing}/>${output}</g>`;
      }

      output =
        `<g transform="translate(${cleanNumber(originX)} ${cleanNumber(originY)})">` +
        `${output}</g>`;
    }
  }

  return output;
}
