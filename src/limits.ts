import type { Limits } from './types/index.js';

export const LIMITS: Limits = Object.freeze({
  htmlBytes: 1_500_000, cssBytes: 500_000,
  width: 2400, height: 1600,
  outputBytes: 12_000_000, elements: 5000, textChars: 100_000,
  timelineSamples: 1201, maxLayoutCycleMs: 30_000, timeout: 20_000,
  imageBytes: 5_000_000, resourceBytes: 10_000_000, imageFetchMs: 10_000
});

export const MAX_CONCURRENT_JOBS = Math.max(1, Number(process.env.COMPILERSVG_MAX_JOBS) || 2);
