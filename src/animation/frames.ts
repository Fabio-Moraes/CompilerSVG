import { invertEasing } from '../parsing/easing.js';
import type {
  AnimationInput,
  AnimationKeyframe,
  PreparedAnimation
} from '../types/index.js';

export function dedupeFrames(frames: AnimationKeyframe[]): AnimationKeyframe[] {
  const sorted = [...frames].sort((a, b) => a.offset - b.offset);
  const result: AnimationKeyframe[] = [];

  for (const frame of sorted) {
    const offset = Math.min(1, Math.max(0, frame.offset));
    const last = result[result.length - 1];

    if (last && Math.abs(last.offset - offset) < 1e-9) {
      result[result.length - 1] = {
        ...last,
        ...frame,
        offset,
        easing: frame.easing || last.easing
      };
    } else {
      result.push({ ...frame, offset });
    }
  }

  return result;
}

export function normalizeFrames(frames: AnimationKeyframe[] | undefined): AnimationKeyframe[] {
  const source = Array.isArray(frames) ? frames : [];
  if (!source.length) return [];

  return dedupeFrames(source.map((frame, index) => ({
    ...frame,
    offset: Number.isFinite(frame.offset)
      ? frame.offset
      : index / Math.max(1, source.length - 1)
  })));
}

export function reverseFrames(frames: AnimationKeyframe[]): AnimationKeyframe[] {
  return frames.map((frame, index) => {
    const previous = frames[index - 1];
    return {
      ...frame,
      offset: 1 - Number(frame.offset),
      easing: previous ? invertEasing(previous.easing || 'linear') : frame.easing
    };
  });
}

export interface DirectedFrames {
  frames: AnimationKeyframe[];
  durationScale: number;
  iterationScale: number;
}

export function applyDirection(frames: AnimationKeyframe[], direction: string | undefined): DirectedFrames {
  if (!direction || direction === 'normal') {
    return { frames, durationScale: 1, iterationScale: 1 };
  }

  if (direction === 'reverse') {
    return { frames: dedupeFrames(reverseFrames(frames)), durationScale: 1, iterationScale: 1 };
  }

  if (direction !== 'alternate' && direction !== 'alternate-reverse') {
    return { frames, durationScale: 1, iterationScale: 1 };
  }

  const alternate = direction === 'alternate';
  const forwardFrames = dedupeFrames(frames);
  const backwardFrames = dedupeFrames(reverseFrames(frames));
  const firstSequence = alternate ? forwardFrames : backwardFrames;
  const secondSequence = alternate ? backwardFrames : forwardFrames;

  const firstHalf = firstSequence.map(frame => ({
    ...frame,
    offset: frame.offset * 0.5
  }));

  const secondHalf = secondSequence.map(frame => ({
    ...frame,
    offset: 0.5 + frame.offset * 0.5
  }));

  return {
    frames: dedupeFrames([...firstHalf, ...secondHalf]),
    durationScale: 2,
    iterationScale: 0.5
  };
}

export interface HeldFrames {
  frames: AnimationKeyframe[];
  duration: number;
  delay: number;
}

export function holdFirstFrame(frames: AnimationKeyframe[], animation: AnimationInput & { duration: number }): HeldFrames {
  return {
    frames,
    duration: Math.max(0, Number(animation.duration) || 0),
    delay: Number(animation.delay) || 0
  };
}

export function withBackgroundPosition(frames: AnimationKeyframe[]): AnimationKeyframe[] {
  return frames.map(frame => {
    if (frame.backgroundPositionX == null && frame.backgroundPositionY == null) {
      return frame;
    }
    const next: AnimationKeyframe = {
      ...frame,
      backgroundPosition:
        `${frame.backgroundPositionX ?? '0%'} ${frame.backgroundPositionY ?? '50%'}`
    };
    delete next.backgroundPositionX;
    delete next.backgroundPositionY;
    return next;
  });
}

export function prepareAnimation(animation: AnimationInput): PreparedAnimation | null {
  const sourceIterations = animation.iterations;

  // CSS "infinite" pode chegar como a string "infinite" OU como Infinity (number).
  // Rejeitamos apenas quando é um número finito <= 0.
  const isInfinite =
    sourceIterations === 'infinite' ||
    sourceIterations === Infinity ||
    !Number.isFinite(Number(sourceIterations));

  if (!isInfinite && Number(sourceIterations) <= 0) {
    return null;
  }

  const normalized = normalizeFrames(withBackgroundPosition(animation.keyframes));
  if (normalized.length < 2) return null;

  const directed = applyDirection(normalized, animation.direction);

  let iterations: number | 'infinite';
  if (isInfinite) {
    iterations = 'infinite';
  } else {
    iterations = Math.max(0.001, (Number(sourceIterations) || 1) * directed.iterationScale);
  }

  const held = holdFirstFrame(directed.frames, {
    ...animation,
    duration: (Number(animation.duration) || 0) * directed.durationScale
  });

  return {
    frames: held.frames,
    duration: held.duration,
    delay: held.delay,
    iterations,
    fill: animation.fill,
    easing: animation.easing,
    base: animation.base || {}
  };
}

export function padSamples<T extends { offset: number; value: unknown; easing?: string }>(
  samples: T[],
  baseValue: unknown
): Array<{ offset: number; value: unknown; easing: string }> {
  if (!samples.length) {
    return samples.map(s => ({ offset: s.offset, value: s.value, easing: s.easing ?? 'linear' }));
  }

  const padded: Array<{ offset: number; value: unknown; easing: string }> = samples.map(s => ({
    offset: s.offset,
    value: s.value,
    easing: s.easing ?? 'linear'
  }));
  const first = padded[0]!;
  const last = padded[padded.length - 1]!;

  if (first.offset > 0) {
    padded.unshift({
      offset: 0,
      value: baseValue != null ? baseValue : first.value,
      easing: 'linear'
    });
  }
  if (last.offset < 1) {
    padded.push({
      offset: 1,
      value: baseValue != null ? baseValue : last.value,
      easing: 'linear'
    });
  }

  return padded;
}