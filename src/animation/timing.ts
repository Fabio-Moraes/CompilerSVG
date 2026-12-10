import { animationEasingToSpline, parseSteps } from '../parsing/easing.js';
import { cleanNumber } from '../utils/number.js';
import { escapeXml } from '../utils/xml.js';
import type { PreparedAnimation, SamplePoint } from '../types/index.js';

export function buildTiming(animation: PreparedAnimation, samples: SamplePoint[]): string {
  const duration = Math.max(0, Number(animation.duration) || 0);
  const delay = Number(animation.delay) || 0;

  if (!duration || samples.length < 2) return '';

  // SMIL só aceita "indefinite" — nunca "Infinity".
  const rawIterations = animation.iterations;
  const infinite =
    rawIterations === 'infinite' ||
    rawIterations === Infinity ||
    !Number.isFinite(Number(rawIterations));

  const iterations = infinite
    ? 'indefinite'
    : String(Math.max(0.001, Number(rawIterations) || 1));

  const fill = ['forwards', 'both'].includes(animation.fill) ? 'freeze' : 'remove';

  const times = samples.map(sample => cleanNumber(sample.offset)).join(';');

  const easings = samples
    .slice(0, -1)
    .map(sample => parseSteps(sample.easing || 'linear')
      ? '0 0 1 1'
      : animationEasingToSpline(sample.easing || 'linear'));

  const segments = samples.slice(0, -1);
  const stepped = segments.length > 0 &&
    segments.every(sample => parseSteps(sample.easing || 'linear'));
  const allLinear = segments.every(sample =>
    !sample.easing || sample.easing === 'linear'
  );

  let timing =
    `dur="${cleanNumber(duration)}ms" ` +
    `begin="${cleanNumber(delay)}ms" ` +
    `repeatCount="${iterations}" ` +
    `fill="${fill}" ` +
    `keyTimes="${times}"`;

  if (stepped) {
    timing += ' calcMode="discrete"';
  } else if (allLinear) {
    timing += ' calcMode="linear"';
  } else if (easings.length > 0 && easings.every(Boolean)) {
    timing += ` calcMode="spline" keySplines="${easings.join(';')}"`;
  } else {
    timing += ' calcMode="linear"';
  }

  return timing;
}

export function initialSetMarkup(
  attributeName: string,
  animation: PreparedAnimation,
  value: unknown
): string {
  const delay = Number(animation.delay) || 0;
  if (
    delay <= 0 ||
    !['backwards', 'both'].includes(animation.fill) ||
    value == null
  ) return '';

  return (
    `<set attributeName="${escapeXml(attributeName)}" ` +
    `to="${escapeXml(value)}" begin="0ms" ` +
    `dur="${cleanNumber(delay)}ms" fill="remove"/>`
  );
}