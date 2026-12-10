export type Matrix2D = readonly [number, number, number, number, number, number];

export interface CornerRadii {
  tl: [number, number]; tr: [number, number];
  br: [number, number]; bl: [number, number];
}

export interface ShapeData {
  x: number; y: number; width: number; height: number; radii: CornerRadii;
}

export interface RGBAColor { color: string; opacity: number; }

export interface GradientStop { offset: number; color: string; opacity: number; }

export interface LinearGradientData {
  type: 'linear'; repeating: boolean; angle: number; stops: GradientStop[];
}
export interface RadialGradientData {
  type: 'radial'; repeating: boolean; cx: number; cy: number; rx: number; ry: number; stops: GradientStop[];
}
export interface ConicGradientData {
  type: 'conic'; repeating: boolean; from: number; cx: number; cy: number; stops: GradientStop[];
}
export type GradientData = LinearGradientData | RadialGradientData | ConicGradientData;

export interface AnimationKeyframe {
  offset: number;
  easing?: string;
  composite?: string;
  computedOffset?: number;
  shape?: ShapeData;
  transformMatrix?: Matrix2D;
  transformRotation?: number;
  opacity?: number;
  color?: string;
  fill?: string;
  stroke?: string;
  transform?: string;
  backgroundPosition?: string;
  backgroundPositionX?: string;
  backgroundPositionY?: string;
  backgroundColor?: string;
  width?: number;
  height?: number;
  [key: string]: unknown;
}

export interface AnimationBaseValues {
  opacity?: number;
  color?: string;
  fill?: string;
  stroke?: string;
  WebkitTextFillColor?: string;
  transformMatrix?: Matrix2D;
  backgroundPosition?: string;
  backgroundColor?: string;
  width?: number;
  height?: number;
  [key: string]: unknown;
}

export interface AnimationInput {
  keyframes: AnimationKeyframe[];
  duration: number;
  delay: number;
  iterations: number | 'infinite';
  fill: string;
  direction: string;
  easing: string;
  base: AnimationBaseValues;
}

export interface PreparedAnimation {
  frames: AnimationKeyframe[];
  duration: number;
  delay: number;
  iterations: number | 'infinite';
  fill: string;
  easing: string;
  base: AnimationBaseValues;
}

export interface SamplePoint {
  offset: number;
  value: unknown;
  easing?: string;
}

export type ComputedStyle = Record<string, string>;

export interface TextFragment {
  text: string;
  x: number;
  y: number;
  baseline: number;
  width: number;
  style: ComputedStyle;
  animations?: AnimationInput[];
}

export interface TextContentItem { type: 'text'; fragments: TextFragment[]; }
export interface ElementContentItem { type: 'element'; node: ExtractedNode; }
export type ContentItem = TextContentItem | ElementContentItem;

export interface ExtractedNode {
  tag: string;
  x: number; y: number; width: number; height: number;
  display: string;
  style: ComputedStyle;
  shape?: ShapeData;
  transformMatrix?: Matrix2D;
  transformOrigin?: [number, number];
  transformRotation?: number;
  animations?: AnimationInput[];
  layoutAnimation?: AnimationInput;
  backgroundBox?: { x: number; y: number; width: number; height: number };
  backgroundViewport?: boolean;
  content?: ContentItem[];
  text?: TextFragment[];
  children?: ExtractedNode[];
  src?: string;
  baseline?: number;
  before?: ExtractedNode;
  after?: ExtractedNode;
}

export interface RenderState {
  nextId: number;
  defs: string[];
  warnings: Set<string>;
  viewport: { width: number; height: number };
}

export interface CompileInput {
  html: string;
  css?: string;
  width?: number;
  height?: number;
  allowedOrigins?: string[];
  embedImages?: boolean;
}

export interface ValidatedInput {
  html: string; css: string; width: number; height: number;
  allowedOrigins: string[]; embedImages: boolean;
}

export interface CompileResult { svg: string; warnings: string[]; width: number; height: number; }

export interface Limits {
  htmlBytes: number; cssBytes: number; width: number; height: number;
  outputBytes: number; elements: number; textChars: number;
  timelineSamples: number; maxLayoutCycleMs: number; timeout: number;
  imageBytes: number; resourceBytes: number; imageFetchMs: number;
}
