import type { Page } from 'playwright';
import type { ExtractedNode } from '../types/index.js';

interface ExtractLimits {
  elements: number;
  textChars: number;
}

interface BrowserExtractParams {
  width: number;
  height: number;
  limits: ExtractLimits;
}

interface BrowserExtractResult {
  root: ExtractedNode;
  warnings: string[];
}

export async function extractScene(
  page: Page,
  width: number,
  height: number,
  warnings: Set<string>
): Promise<ExtractedNode> {
  const result = await page.evaluate(
    async (params: BrowserExtractParams): Promise<BrowserExtractResult> => {
      const { width, height, limits } = params;
      const localWarnings: string[] = [];

      const allElements: Element[] = Array.from(
        document.documentElement.querySelectorAll('*')
      );
      allElements.unshift(document.documentElement);

      if (allElements.length > limits.elements) {
        throw new Error(
          `O documento possui ${allElements.length} elementos e excede o limite de ${limits.elements}.`
        );
      }

      let totalTextChars = 0;
      for (const element of allElements) {
        for (const child of Array.from(element.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) {
            totalTextChars += (child as Text).nodeValue?.length ?? 0;
          }
        }
      }
      if (totalTextChars > limits.textChars) {
        throw new Error(
          `O texto do documento excede o limite de ${limits.textChars} caracteres.`
        );
      }

      for (const animation of document.getAnimations()) {
        if (animation.playState === 'paused') continue;
        try {
          animation.pause();
          animation.currentTime = 0;
        } catch { /* ignora */ }
      }

      await new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );

      const styleCache = new WeakMap<Element, CSSStyleDeclaration>();
      const animationCache = new WeakMap<Element, unknown[]>();
      const pseudoAnimationCache = new WeakMap<Element, Record<string, unknown[]>>();

      const styleNames = [
        'display', 'visibility', 'opacity', 'color', '-webkit-text-fill-color',
        'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
        'font-kerning', 'letter-spacing', 'line-height', 'text-decoration-line',
        'text-transform', 'white-space', 'text-align', 'direction', 'unicode-bidi',
        'background-color', 'background-image', 'background-size',
        'background-position', 'background-repeat', 'background-origin',
        'padding-left', 'padding-right', 'padding-top', 'padding-bottom',
        'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
        'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
        'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
        'border-top-left-radius', 'border-top-right-radius',
        'border-bottom-right-radius', 'border-bottom-left-radius',
        'box-shadow', 'text-shadow', 'object-fit', 'filter', 'clip-path',
        'overflow', 'mix-blend-mode', 'position', 'top', 'right', 'bottom', 'left',
        'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
        'aspect-ratio', 'box-sizing', 'z-index', 'transform', 'transform-origin',
        'transform-box', 'translate', 'rotate', 'scale', 'writing-mode', 'zoom'
      ];

      const camel = (name: string): string =>
        name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

      const lengthPercent = (token: string, size: number): number => {
        const value = String(token || '0').trim().toLowerCase();
        if (!value || value === 'none' || value === 'auto') return 0;
        if (value === 'center') return size / 2;
        if (value === 'top' || value === 'left') return 0;
        if (value === 'bottom' || value === 'right') return size;
        if (value.endsWith('%')) return size * (Number.parseFloat(value) || 0) / 100;
        return Number.parseFloat(value) || 0;
      };

      const parseCssAngle = (value: string): number | null => {
        const source = String(value || '').trim().toLowerCase();
        const m = source.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)?$/);
        if (!m) return null;
        const amt = Number(m[1]);
        const unit = m[2] || 'deg';
        if (!Number.isFinite(amt)) return null;
        if (unit === 'rad') return amt * 180 / Math.PI;
        if (unit === 'turn') return amt * 360;
        if (unit === 'grad') return amt * 0.9;
        return amt;
      };

      const extractTransformRotation = (
        transform: string,
        individualRotate: string | null
      ): { rotation: number; found: boolean } => {
        const initial = individualRotate != null ? parseCssAngle(individualRotate) : null;
        let total = initial ?? 0;
        let found = initial != null;
        const source = String(transform || '').trim();
        const rotatePattern = /rotate(?:z)?\(\s*([^)]*)\)/gi;
        let match: RegExpExecArray | null;
        while ((match = rotatePattern.exec(source)) !== null) {
          const angle = parseCssAngle(match[1]!);
          if (angle == null) continue;
          total += angle;
          found = true;
        }
        const rotate3dPattern = /rotate3d\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^)]+)\)/gi;
        while ((match = rotate3dPattern.exec(source)) !== null) {
          const x = Number.parseFloat(match[1]!);
          const y = Number.parseFloat(match[2]!);
          const z = Number.parseFloat(match[3]!);
          if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z - 1) < 1e-6) {
            const angle = parseCssAngle(match[4]!);
            if (angle != null) { total += angle; found = true; }
          }
        }
        return { rotation: total, found };
      };

      const extractShape = (style: CSSStyleDeclaration, bw: number, bh: number) => {
        const radius = (token: string, size: number): number => {
          const v = String(token || '0').trim();
          if (v.endsWith('%')) return size * (Number.parseFloat(v) || 0) / 100;
          return Number.parseFloat(v) || 0;
        };
        return {
          tl: [radius(style.borderTopLeftRadius, bw), radius(style.borderTopLeftRadius, bh)] as [number, number],
          tr: [radius(style.borderTopRightRadius, bw), radius(style.borderTopRightRadius, bh)] as [number, number],
          br: [radius(style.borderBottomRightRadius, bw), radius(style.borderBottomRightRadius, bh)] as [number, number],
          bl: [radius(style.borderBottomLeftRadius, bw), radius(style.borderBottomLeftRadius, bh)] as [number, number]
        };
      };

      /**
       * Calcula a baseline do texto a partir do retângulo medido pelo Range.
       *
       * O Range pode devolver a caixa do glifo (~fontSize) ou a line box
       * (~lineHeight). Quando devolve o glifo, o `top` já está na posição
       * vertical correta dentro da linha (o leading está embutido nele),
       * então somar `halfLeading` de novo empurra a baseline para o rodapé
       * da caixa. Isso acontecia com `line-height: 150px` e `font-size: 20px`:
       * o texto ia parar no fundo do círculo em vez do centro.
       *
       * Fix: no ramo do glifo, somar apenas o ascent.
       */
      const computeBaseline = (
        top: number,
        rangeHeight: number,
        style: CSSStyleDeclaration
      ): number => {
        const fontSize = parseFloat(style.fontSize) || 16;
        const lineHeightRaw = parseFloat(style.lineHeight);
        const lineHeight = Number.isFinite(lineHeightRaw)
          ? lineHeightRaw
          : Math.max(rangeHeight, fontSize * 1.2);

        const looksLikeLineBox = rangeHeight >= lineHeight * 0.9;
        const ascent = fontSize * 0.8;

        if (looksLikeLineBox) {
          const halfLeading = Math.max(0, (lineHeight - fontSize) / 2);
          return top + halfLeading + ascent;
        }

        return top + ascent;
      };

      const toKeyframe = (kf: Keyframe): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        const ease = kf.easing;
        if (ease != null) out.easing = typeof ease === 'string' ? ease : 'linear';
        for (const [key, value] of Object.entries(kf)) {
          if (key === 'offset' || key === 'easing' || key === 'composite' || value == null) continue;
          if (key === 'transform' && typeof value === 'string') {
            out.transform = value;
            try {
              const m = new DOMMatrix(value);
              if (m.is2D) out.transformMatrix = [m.a, m.b, m.c, m.d, m.e, m.f] as const;
            } catch { /* ignore */ }
            const rot = extractTransformRotation(value, null);
            if (rot.found) out.transformRotation = rot.rotation;
          } else {
            out[camel(key)] = value;
          }
        }
        if (typeof kf.offset === 'number') out.offset = kf.offset;
        return out;
      };

      const readAnimationsFor = (target: Element | null, pseudo: string | null): unknown[] => {
        const result: unknown[] = [];
        for (const animation of document.getAnimations()) {
          const effect = animation.effect;
          if (!(effect instanceof KeyframeEffect)) continue;
          const effectTarget = effect.target as Element | null;
          const effectPseudo = (effect as unknown as { pseudoElement?: string }).pseudoElement || null;
          if (effectTarget !== target) continue;
          if ((effectPseudo || null) !== (pseudo || null)) continue;
          const timing = effect.getTiming();
          const keyframes = effect.getKeyframes().map(toKeyframe);
          const duration = typeof timing.duration === 'number' ? timing.duration : 0;
          const delay = typeof timing.delay === 'number' ? timing.delay : 0;
          const iterations = typeof timing.iterations === 'number' ? timing.iterations : 1;
          const fill = timing.fill || 'none';
          const direction = timing.direction || 'normal';
          const easing = typeof timing.easing === 'string' ? timing.easing : 'linear';
          result.push({ keyframes, duration, delay, iterations, fill, direction, easing, base: {} });
        }
        return result;
      };

      const readAnimations = (element: Element): unknown[] => {
        if (animationCache.has(element)) return animationCache.get(element)!;
        const result = readAnimationsFor(element, null);
        animationCache.set(element, result);
        return result;
      };

      const readPseudoAnimations = (element: Element, which: '::before' | '::after'): unknown[] => {
        let bucket = pseudoAnimationCache.get(element);
        if (!bucket) { bucket = {}; pseudoAnimationCache.set(element, bucket); }
        if (!bucket[which]) bucket[which] = readAnimationsFor(element, which);
        return bucket[which]!;
      };

      const readStyle = (element: Element): CSSStyleDeclaration => {
        if (styleCache.has(element)) return styleCache.get(element)!;
        const style = window.getComputedStyle(element);
        styleCache.set(element, style);
        return style;
      };

      const buildStyleRecord = (
        style: CSSStyleDeclaration,
        extra: Record<string, string> = {}
      ): Record<string, string> => {
        const record: Record<string, string> = {};
        for (const name of styleNames) {
          const camelName = camel(name);
          const value = (style as unknown as Record<string, string>)[camelName];
          if (value != null) record[camelName] = value;
        }
        return { ...record, ...extra };
      };

      const measureUntransformed = <T,>(el: Element, callback: () => T): T => {
        type SavedProperty = { name: string; value: string; priority: string; };
        type SavedElementStyle = { style: CSSStyleDeclaration; properties: SavedProperty[]; };

        const saved: SavedElementStyle[] = [];

        for (
          let current: Element | null = el;
          current && current !== document.documentElement;
          current = current.parentElement
        ) {
          const inlineStyle = (current as HTMLElement | SVGElement).style;
          if (!inlineStyle) continue;

          const computed = window.getComputedStyle(current);
          const transform = computed.getPropertyValue('transform');
          const translate = computed.getPropertyValue('translate');
          const rotate = computed.getPropertyValue('rotate');
          const scale = computed.getPropertyValue('scale');

          const neutralValues: Array<[string, string]> = [
            ['transform', transform && transform !== 'none' ? 'translate(0px, 0px)' : 'none'],
            ['translate', translate && translate !== 'none' ? '0px 0px' : 'none'],
            ['rotate', rotate && rotate !== 'none' ? '0deg' : 'none'],
            ['scale', scale && scale !== 'none' ? '1 1' : 'none'],
            ['transition', 'none']
          ];

          if (current === el) neutralValues.push(['animation', 'none']);

          const properties: SavedProperty[] = [];
          for (const [name, neutralValue] of neutralValues) {
            properties.push({
              name,
              value: inlineStyle.getPropertyValue(name),
              priority: inlineStyle.getPropertyPriority(name)
            });
            inlineStyle.setProperty(name, neutralValue, 'important');
          }

          saved.push({ style: inlineStyle, properties });
        }

        try {
          return callback();
        } finally {
          for (let i = saved.length - 1; i >= 0; i -= 1) {
            const entry = saved[i]!;
            for (const property of entry.properties) {
              if (property.value) {
                entry.style.setProperty(property.name, property.value, property.priority);
              } else {
                entry.style.removeProperty(property.name);
              }
            }
          }
        }
      };

      const getComposedMatrix = (style: CSSStyleDeclaration): readonly [number, number, number, number, number, number] | null => {
        const source = String(style.transform || 'none').trim();
        let local = new DOMMatrix();
        if (source && source !== 'none') {
          try { local = new DOMMatrix(source); } catch { return null; }
        }
        if (!local.is2D) return null;
        return [local.a, local.b, local.c, local.d, local.e, local.f] as const;
      };

      const elementHasVisualTransform = (style: CSSStyleDeclaration): boolean => {
        const s = style as unknown as Record<string, string>;
        return Boolean(
          (s['transform'] && s['transform'] !== 'none') ||
          (s['translate'] && s['translate'] !== 'none') ||
          (s['rotate'] && s['rotate'] !== 'none') ||
          (s['scale'] && s['scale'] !== 'none')
        );
      };

      // ───────────────────── pseudo-elementos ─────────────────────

      const getPseudoContent = (style: CSSStyleDeclaration): string | null => {
        const content = style.content;
        if (!content || content === 'none' || content === 'normal') return null;
        if (style.display === 'none') return null;
        return content;
      };

      const stripQuotes = (value: string): string => {
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) return value.slice(1, -1);
        return '';
      };

      const readPseudo = (el: Element, which: '::before' | '::after'): ExtractedNode | null => {
        let style: CSSStyleDeclaration;
        try {
          style = window.getComputedStyle(el, which);
        } catch {
          return null;
        }
        if (!getPseudoContent(style)) return null;

        const parentStyle = window.getComputedStyle(el);
        const parentRect = measureUntransformed(el, () => el.getBoundingClientRect());

        if (parentRect.width <= 0 && parentRect.height <= 0) return null;

        const borderLeft = parseFloat(parentStyle.borderLeftWidth) || 0;
        const borderTop = parseFloat(parentStyle.borderTopWidth) || 0;
        const borderRight = parseFloat(parentStyle.borderRightWidth) || 0;
        const borderBottom = parseFloat(parentStyle.borderBottomWidth) || 0;

        const pbX = parentRect.x + borderLeft;
        const pbY = parentRect.y + borderTop;
        const pbW = Math.max(0, parentRect.width - borderLeft - borderRight);
        const pbH = Math.max(0, parentRect.height - borderTop - borderBottom);

        const readLen = (val: string | null | undefined, size: number): number => {
          if (!val || val === 'auto') return 0;
          const v = val.trim().toLowerCase();
          if (v === 'center') return size / 2;
          if (v === 'top' || v === 'left') return 0;
          if (v === 'bottom' || v === 'right') return size;
          if (v.endsWith('%')) return (parseFloat(v) || 0) / 100 * size;
          return parseFloat(v) || 0;
        };

        const styleAny = style as unknown as Record<string, string>;
        const w = readLen(styleAny['width'], pbW);
        const h = readLen(styleAny['height'], pbH);

        const position = style.position || 'static';
        let x: number;
        let y: number;

        if (position === 'absolute' || position === 'fixed') {
          const left = styleAny['left'];
          const right = styleAny['right'];
          const top = styleAny['top'];
          const bottom = styleAny['bottom'];
          if (left && left !== 'auto') x = pbX + readLen(left, pbW);
          else if (right && right !== 'auto') x = pbX + pbW - w - readLen(right, pbW);
          else x = pbX + (pbW - w) / 2;
          if (top && top !== 'auto') y = pbY + readLen(top, pbH);
          else if (bottom && bottom !== 'auto') y = pbY + pbH - h - readLen(bottom, pbH);
          else y = pbY + (pbH - h) / 2;
        } else {
          x = pbX + (pbW - w) / 2;
          y = pbY + (pbH - h) / 2;
        }

        let outerW = w;
        let outerH = h;
        if ((style.boxSizing || 'content-box') === 'content-box') {
          const pl = parseFloat(style.paddingLeft) || 0;
          const pr = parseFloat(style.paddingRight) || 0;
          const pt = parseFloat(style.paddingTop) || 0;
          const pbb = parseFloat(style.paddingBottom) || 0;
          const bl = parseFloat(style.borderLeftWidth) || 0;
          const br = parseFloat(style.borderRightWidth) || 0;
          const bt = parseFloat(style.borderTopWidth) || 0;
          const bb = parseFloat(style.borderBottomWidth) || 0;
          outerW = w + pl + pr + bl + br;
          outerH = h + pt + pbb + bt + bb;
        }

        x += window.scrollX;
        y += window.scrollY;

        const matrix = getComposedMatrix(style);
        const originRaw = String(style.transformOrigin || '50% 50%').trim().split(/\s+/);
        const oX = readLen(originRaw[0] || '50%', outerW);
        const oY = readLen(originRaw[1] || '50%', outerH);

        const radii = extractShape(style, outerW, outerH);

        const node: ExtractedNode = {
          tag: which === '::before' ? 'before' : 'after',
          x,
          y,
          width: outerW,
          height: outerH,
          display: style.display || 'block',
          style: buildStyleRecord(style),
          shape: { x, y, width: outerW, height: outerH, radii },
          transformMatrix: matrix || undefined,
          transformOrigin: [oX, oY],
          animations: readPseudoAnimations(el, which) as ExtractedNode['animations']
        };

        const contentRaw = getPseudoContent(style);
        if (contentRaw) {
          const text = stripQuotes(contentRaw);
          if (text) {
            const lineHeight = parseFloat(style.lineHeight) || outerH;
            const baseline = y + (outerH - lineHeight) / 2 + lineHeight * 0.8;
            node.text = [{
              text,
              x,
              y,
              baseline,
              width: outerW,
              style: buildStyleRecord(style)
            }];
          }
        }

        return node;
      };

      // ───────────────────── walk ─────────────────────

      const walk = (element: Element): ExtractedNode | null => {
        if (!(element instanceof HTMLElement || element instanceof SVGElement)) return null;
        const style = readStyle(element);
        const display = style.display;
        if (display === 'none') return null;

        const animations = readAnimations(element);
        const hasTransform = elementHasVisualTransform(style);

        let rect!: DOMRect;
        const textRectsByNode = new Map<Node, { rects: DOMRect[]; style: CSSStyleDeclaration }>();

        const measureAll = (): void => {
          rect = element.getBoundingClientRect();
          for (const child of Array.from(element.childNodes)) {
            if (child.nodeType === Node.TEXT_NODE) {
              const text = (child as Text).nodeValue ?? '';
              if (!text.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(child);
              textRectsByNode.set(child, {
                rects: Array.from(range.getClientRects()),
                style: window.getComputedStyle(element)
              });
            }
          }
        };

        measureUntransformed(element, measureAll);

        if (rect!.width <= 0 && rect!.height <= 0) return null;

        const styleAny = style as unknown as Record<string, string>;
        const matrix = hasTransform ? getComposedMatrix(style) : null;
        const rotationInfo = hasTransform
          ? extractTransformRotation(
              styleAny['transform'] || 'none',
              styleAny['rotate'] && styleAny['rotate'] !== 'none' ? styleAny['rotate'] : null
            )
          : { rotation: 0, found: false };

        const originRaw = String(style.transformOrigin || '50% 50%').trim().split(/\s+/);
        const originX = lengthPercent(originRaw[0] || '0', rect!.width);
        const originY = lengthPercent(originRaw[1] || '0', rect!.height);

        const radii = extractShape(style, rect!.width, rect!.height);

        const node: ExtractedNode = {
          tag: element.tagName.toLowerCase(),
          x: rect!.left + window.scrollX,
          y: rect!.top + window.scrollY,
          width: rect!.width,
          height: rect!.height,
          display,
          style: buildStyleRecord(style),
          shape: {
            x: rect!.left + window.scrollX,
            y: rect!.top + window.scrollY,
            width: rect!.width,
            height: rect!.height,
            radii
          },
          transformMatrix: matrix || undefined,
          transformOrigin: [originX, originY],
          transformRotation: rotationInfo.found ? rotationInfo.rotation : undefined,
          animations: animations as ExtractedNode['animations']
        };

        if (element.tagName.toLowerCase() === 'img') {
          const img = element as HTMLImageElement;
          const src = img.currentSrc || img.src;
          if (src) node.src = src;
        }

        const textFragments: NonNullable<ExtractedNode['text']> = [];
        const childNodes: ExtractedNode[] = [];

        for (const child of Array.from(element.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) {
            const raw = (child as Text).nodeValue ?? '';
            if (!raw.trim()) continue;
            const entry = textRectsByNode.get(child);
            if (!entry) continue;

            // Aplica text-transform do CSS no texto lido. O SVG não tem
            // `text-transform`, então a transformação precisa acontecer
            // no texto em si.
            const transformValue = String(style.textTransform || '').toLowerCase();
            const displayText =
              transformValue === 'uppercase' ? raw.toUpperCase()
              : transformValue === 'lowercase' ? raw.toLowerCase()
              : transformValue === 'capitalize'
                ? raw.replace(/\b(\p{L})/gu, (_, c: string) => c.toUpperCase())
                : raw;

            const baseline = computeBaseline(
              entry.rects[0]?.top ?? 0,
              entry.rects[0]?.height ?? 0,
              entry.style
            ) + window.scrollY;

            for (const r of entry.rects) {
              if (r.width <= 0 && r.height <= 0) continue;
              textFragments.push({
                text: displayText,
                x: r.left + window.scrollX,
                y: r.top + window.scrollY,
                baseline,
                width: r.width,
                style: buildStyleRecord(style)
              });
            }
          } else if (child.nodeType === Node.ELEMENT_NODE) {
            const childNode = walk(child as Element);
            if (childNode) childNodes.push(childNode);
          }
        }

        if (textFragments.length) node.text = textFragments;
        if (childNodes.length) node.children = childNodes;

        const before = readPseudo(element, '::before');
        if (before) node.before = before;
        const after = readPseudo(element, '::after');
        if (after) node.after = after;

        return node;
      };

      const body = walk(document.body);
      if (!body) throw new Error('Nada visível para exportar.');

      // ── Propagação de background conforme CSS Backgrounds 3 §2.11.2 ──
      interface BackgroundValue {
        color?: string;
        image?: string;
        size: string;
        position: string;
        repeat: string;
        origin: string;
      }

      const readBackground = (el: Element): BackgroundValue => {
        const s = window.getComputedStyle(el);
        const color = s.backgroundColor;
        const image = s.backgroundImage;
        return {
          color: color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)'
            ? color
            : undefined,
          image: image && image !== 'none' ? image : undefined,
          size: s.backgroundSize,
          position: s.backgroundPosition,
          repeat: s.backgroundRepeat,
          origin: s.backgroundOrigin
        };
      };

      const backgroundIsVisible = (bg: BackgroundValue): boolean =>
        Boolean(bg.color || bg.image);

      const htmlBackground = readBackground(document.documentElement);
      const bodyBackground = readBackground(document.body);

      let viewportBackground: BackgroundValue | null = null;
      let bodyKeepsOwnBackground = true;

      if (backgroundIsVisible(htmlBackground)) {
        viewportBackground = htmlBackground;
      } else if (backgroundIsVisible(bodyBackground)) {
        viewportBackground = bodyBackground;
        bodyKeepsOwnBackground = false;
      }

      const viewportStyle: Record<string, string> = { color: '#000' };
      if (viewportBackground?.color) {
        viewportStyle.backgroundColor = viewportBackground.color;
      }
      if (viewportBackground?.image) {
        viewportStyle.backgroundImage = viewportBackground.image;
        viewportStyle.backgroundSize = viewportBackground.size;
        viewportStyle.backgroundPosition = viewportBackground.position;
        viewportStyle.backgroundRepeat = viewportBackground.repeat;
        viewportStyle.backgroundOrigin = viewportBackground.origin;
      }

      if (!bodyKeepsOwnBackground && body) {
        body.style = { ...body.style };
        delete body.style.backgroundColor;
        delete body.style.backgroundImage;
        delete body.style.backgroundSize;
        delete body.style.backgroundPosition;
        delete body.style.backgroundRepeat;
        delete body.style.backgroundOrigin;
      }

      const root: ExtractedNode = {
        tag: 'html',
        x: 0, y: 0, width, height,
        display: 'block',
        style: viewportStyle,
        backgroundViewport: true,
        children: [body]
      };

      return { root, warnings: localWarnings };
    },
    { width, height, limits: { elements: 5000, textChars: 100_000 } }
  );

  for (const message of result.warnings) warnings.add(message);
  return result.root;
}
