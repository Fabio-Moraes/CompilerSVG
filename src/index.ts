export { compileHtmlCssToSvg } from './compiler.js';
export { CompileError } from './errors.js';
export { validateInput } from './validator.js';
export { LIMITS, MAX_CONCURRENT_JOBS } from './limits.js';
export type {
  CompileInput,
  CompileResult,
  ValidatedInput,
  ExtractedNode,
  RenderState,
  ShapeData,
  CornerRadii,
  Matrix2D,
  AnimationInput,
  AnimationKeyframe,
  GradientData,
  GradientStop,
  TextFragment,
  ComputedStyle,
  Limits
} from './types/index.js';
