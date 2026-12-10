import {
  animationEasingToSpline,
  parseCubicBezier,
  parseLinearEasing,
  parseSteps,
  linearEasingValue,
  isNativeSpline,
  sampleCurveKnots,
  stepKnots,
  type CubicBezier
} from '../parsing/easing.js';
import { dedupeFrames, padSamples } from './frames.js';
import type { AnimationKeyframe, SamplePoint } from '../types/index.js';

export function interpolateSamples(from: unknown, to: unknown, progress: number): unknown {
  if (
    Array.isArray(from) &&
    Array.isArray(to) &&
    from.length === to.length &&
    from.every(v => typeof v === 'number') &&
    to.every(v => typeof v === 'number')
  ) {
    return (from as number[]).map((value, index) => value + ((to as number[])[index]! - value) * progress);
  }

  if (typeof from === 'number' && typeof to === 'number') {
    return from + (to - from) * progress;
  }

  const colorPattern =
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;
  const colorFrom = String(from).match(colorPattern);
  const colorTo = String(to).match(colorPattern);

  if (colorFrom && colorTo) {
    const channel = (index: number): number => Math.max(0, Math.min(255, Math.round(
      Number(colorFrom[index]) + (Number(colorTo[index]) - Number(colorFrom[index])) * progress
    )));
    const alphaOf = (match: RegExpMatchArray): number => match[4] == null
      ? 1
      : match[4].endsWith('%')
        ? Number(match[4].slice(0, -1)) / 100
        : Number(match[4]);
    const alpha = Math.max(0, Math.min(1,
      alphaOf(colorFrom) + (alphaOf(colorTo) - alphaOf(colorFrom)) * progress
    ));
    const channels = `${channel(1)},${channel(2)},${channel(3)}`;
    return alpha >= 0.99999
      ? `rgb(${channels})`
      : `rgba(${channels},${Number(alpha.toFixed(4))})`;
  }

  const numericList = (value: unknown): number[] => String(value).trim().split(/\s+/).map(Number);
  const fromParts = numericList(from);
  const toParts = numericList(to);

  if (
    fromParts.length === toParts.length &&
    fromParts.length > 0 &&
    fromParts.length <= 6 &&
    fromParts.every(Number.isFinite) &&
    toParts.every(Number.isFinite)
  ) {
    return fromParts
      .map((value, index) => Number((value + (toParts[index]! - value) * progress).toFixed(4)))
      .join(' ');
  }

  return progress < 1 ? from : to;
}

export function expandSplines(samples: SamplePoint[]): SamplePoint[] {
  if (samples.length < 2) return samples;
  const output: SamplePoint[] = [];

  for (let index = 0; index < samples.length - 1; index += 1) {
    const start = samples[index]!;
    const end = samples[index + 1]!;
    const curve = parseCubicBezier(start.easing || 'linear');

    if (!curve || isNativeSpline(curve)) {
      output.push(start);
      continue;
    }

    output.push({ ...start, easing: 'linear' });
    const span = end.offset - start.offset;

    for (const knot of sampleCurveKnots(curve)) {
      output.push({
        offset: start.offset + knot.x * span,
        value: interpolateSamples(start.value, end.value, knot.p),
        easing: 'linear'
      });
    }
  }

  output.push(samples[samples.length - 1]!);
  return dedupeFrames(output.map(s => ({ ...s, offset: s.offset }))) as unknown as SamplePoint[];
}

export function expandLinear(samples: SamplePoint[]): SamplePoint[] {
  if (samples.length < 2) return samples;
  const output: SamplePoint[] = [];

  for (let index = 0; index < samples.length - 1; index += 1) {
    const start = samples[index]!;
    const end = samples[index + 1]!;
    const points = parseLinearEasing(start.easing || 'linear');

    output.push(points ? { ...start, easing: 'linear' } : start);
    if (!points) continue;

    const span = end.offset - start.offset;
    for (const point of points) {
      if (point.x <= 0 || point.x >= 1) continue;
      const progress = Math.min(1, Math.max(0, point.y));
      output.push({
        offset: start.offset + point.x * span,
        value: interpolateSamples(start.value, end.value, progress),
        easing: 'linear'
      });
    }
  }

  output.push(samples[samples.length - 1]!);
  return dedupeFrames(output.map(s => ({ ...s, offset: s.offset }))) as unknown as SamplePoint[];
}

export function expandSteps(samples: SamplePoint[]): SamplePoint[] {
  if (samples.length < 2) return samples;
  const output: SamplePoint[] = [];

  for (let index = 0; index < samples.length - 1; index += 1) {
    const start = samples[index]!;
    const end = samples[index + 1]!;
    const steps = parseSteps(start.easing || 'linear');

    if (!steps) {
      output.push(start);
      continue;
    }

    const span = end.offset - start.offset;
    const knots = stepKnots(steps.count, steps.jump);
    let cursor = 0;
    let shown = start.value;

    output.push({
      ...start,
      value: knots[0]!.t === 0
        ? interpolateSamples(start.value, end.value, knots[0]!.progress)
        : start.value,
      easing: 'steps(1, end)'
    });

    for (const knot of knots) {
      if (knot.t <= cursor) continue;

      const value = knot.progress >= 1
        ? end.value
        : interpolateSamples(start.value, end.value, knot.progress);

      if (knot.t - cursor > 0.0005) {
        output.push({
          offset: start.offset + Math.max(0, knot.t - 0.0001) * span,
          value: shown,
          easing: 'steps(1, end)'
        });
      }

      output.push({
        offset: start.offset + knot.t * span,
        value,
        easing: 'steps(1, end)'
      });

      cursor = knot.t;
      shown = value;
    }
  }

  output.push({ ...samples[samples.length - 1]!, easing: 'linear' });
  return dedupeFrames(output.map(s => ({ ...s, offset: s.offset }))) as unknown as SamplePoint[];
}

export function samplesFor(
  frames: AnimationKeyframe[],
  read: (frame: AnimationKeyframe) => unknown,
  baseValue: unknown
): SamplePoint[] {
  const present = frames.filter(frame => read(frame) != null);
  if (present.length < 2) return [];

  const samples = padSamples(
    present.map(frame => ({
      offset: frame.offset,
      value: read(frame),
      easing: frame.easing || 'linear'
    })),
    baseValue
  );

  return expandSplines(expandLinear(expandSteps(samples as SamplePoint[])));
}

export function animationEasingHelper(easing: string): string | null {
  return animationEasingToSpline(easing);
}

export type { CubicBezier };
