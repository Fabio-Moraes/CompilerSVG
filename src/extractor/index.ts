
import type { Page } from 'playwright-core';
import type { ExtractedNode } from '../types/index.js';

/**
 * Campos adicionais preservados pela extração.
 *
 * Eles são adicionados sem remover os campos do ExtractedNode atual. Os módulos
 * seguintes podem consumi-los gradualmente (principalmente attributes,
 * metadata e transformMatrix3d) sem quebrar a estrutura já existente.
 */
type ExtendedExtractedNode = ExtractedNode & {
  attributes?: Record<string, string>;
  metadata?: Record<string, unknown>;
  namespaceURI?: string;
  transformMatrix3d?: number[];
  transformOrigin3d?: [number, number, number];
};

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

interface TextLine {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface BackgroundValue {
  color?: string;
  image?: string;
  size: string;
  position: string;
  repeat: string;
  origin: string;
  clip: string;
  attachment: string;
  blendMode: string;
}

export async function extractScene(
  page: Page,
  width: number,
  height: number,
  warnings: Set<string>
): Promise<ExtractedNode> {
  // O esbuild pode inserir chamadas a __name em funções declaradas dentro
  // do callback. Como o Playwright serializa o callback para o navegador,
  // o helper do módulo Node não acompanha essa serialização.
  //
  // A expressão em string evita que o próprio helper seja transformado
  // pelo esbuild e disponibiliza __name no contexto global da página.
  await page.evaluate(
    "globalThis.__name ??= (target, name) => Object.defineProperty(target, 'name', { value: name, configurable: true })"
  );

  const result = await page.evaluate(
    async (params: BrowserExtractParams): Promise<BrowserExtractResult> => {
      const { width, height, limits } = params;

      // page.evaluate serializa esta função e a executa no contexto do navegador.
      // Por isso, constantes declaradas no escopo do módulo Node.js não ficam
      // disponíveis aqui: elas precisam ser declaradas dentro do callback.
      const MAX_CHARACTER_RANGE_MEASUREMENTS = 50_000;
      const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
      const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';

      const localWarnings = new Set<string>();
      const warn = (message: string): void => {
        localWarnings.add(message);
      };

      const isElement = (node: Node): node is Element =>
        node.nodeType === Node.ELEMENT_NODE;

      /**
       * Retorna os filhos que realmente participam da árvore renderizada.
       * Em componentes Web, usa a árvore Shadow DOM aberta e respeita slots.
       */
      const getRenderedChildNodes = (element: Element): Node[] => {
        if (typeof HTMLSlotElement !== 'undefined' && element instanceof HTMLSlotElement) {
          const assigned = element.assignedNodes({ flatten: true });
          return assigned.length > 0 ? assigned : Array.from(element.childNodes);
        }

        if (element.shadowRoot) {
          return Array.from(element.shadowRoot.childNodes);
        }

        return Array.from(element.childNodes);
      };

      const visitedElements = new WeakSet<Element>();
      const allElements: Element[] = [];
      let totalTextChars = 0;

      const inspectTree = (element: Element): void => {
        if (visitedElements.has(element)) return;
        visitedElements.add(element);
        allElements.push(element);

        for (const child of getRenderedChildNodes(element)) {
          if (isElement(child)) {
            inspectTree(child);
          } else if (child.nodeType === Node.TEXT_NODE) {
            totalTextChars += child.nodeValue?.length ?? 0;
          }
        }
      };

      inspectTree(document.documentElement);

      if (allElements.length > limits.elements) {
        throw new Error(
          `O documento possui ${allElements.length} elementos renderizados e excede o limite de ${limits.elements}.`
        );
      }

      if (totalTextChars > limits.textChars) {
        throw new Error(
          `O texto renderizado possui ${totalTextChars} caracteres e excede o limite de ${limits.textChars}.`
        );
      }

      if (allElements.some(element => Boolean(element.shadowRoot))) {
        warn('Árvores Shadow DOM abertas foram incluídas. Shadow Roots fechadas não podem ser inspecionadas pelo navegador.');
      }

      // Congela as animações em t=0 para que os estilos de todos os elementos
      // representem o mesmo instante. O estado original é restaurado no finally.
      const documentAnimations = document.getAnimations();
      const animationSnapshots = documentAnimations.map(animation => ({
        animation,
        playState: animation.playState,
        currentTime: animation.currentTime,
        playbackRate: animation.playbackRate
      }));

      for (const snapshot of animationSnapshots) {
        if (snapshot.playState === 'idle') continue;
        try {
          snapshot.animation.pause();
          snapshot.animation.currentTime = 0;
        } catch {
          warn('Uma animação vinculada a uma timeline especial não pôde ser congelada em t=0.');
        }
      }

      try {
        await new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );

      // ─────────────────────────────────────────────────────────────
      // CSSOM: propriedades computadas e custom properties
      // ─────────────────────────────────────────────────────────────

      const styleCache = new WeakMap<Element, CSSStyleDeclaration>();
      const animationCache = new WeakMap<Element, unknown[]>();
      const pseudoAnimationCache = new WeakMap<Element, Record<string, unknown[]>>();
      const animationSnapshotByAnimation = new Map(animationSnapshots.map(snapshot => [snapshot.animation, snapshot]));
      const animationsByTarget = new WeakMap<Element, Animation[]>();
      for (const animation of documentAnimations) {
        const effect = animation.effect;
        if (!(effect instanceof KeyframeEffect)) continue;
        const target = effect.target as Element | null;
        if (!target) continue;
        const bucket = animationsByTarget.get(target) ?? [];
        bucket.push(animation);
        animationsByTarget.set(target, bucket);
      }
      const customPropertyNames = new Set<string>();

      const cssNameToJs = (name: string): string => {
        if (name.startsWith('--')) return name;
        const normalized = name.startsWith('-') ? name.slice(1) : name;
        return normalized.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
      };

      const jsNameToCss = (name: string): string => {
        if (name.startsWith('--')) return name;
        return name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
      };

      const collectCustomProperties = (rules: CSSRuleList): void => {
        for (const rule of Array.from(rules)) {
          try {
            const candidate = rule as CSSRule & {
              style?: CSSStyleDeclaration;
              cssRules?: CSSRuleList;
            };

            if (candidate.style) {
              for (let index = 0; index < candidate.style.length; index += 1) {
                const property = candidate.style.item(index);
                if (property.startsWith('--')) customPropertyNames.add(property);
              }
            }

            if (candidate.cssRules) collectCustomProperties(candidate.cssRules);
          } catch {
            warn('Uma ou mais regras CSS não puderam ser inspecionadas, possivelmente por política de mesma origem.');
          }
        }
      };

      for (const sheet of Array.from(document.styleSheets)) {
        try {
          collectCustomProperties(sheet.cssRules);
        } catch {
          warn('Uma folha CSS externa não pôde ser inspecionada. Seus estilos computados ainda podem ser extraídos dos elementos.');
        }
      }

      for (const element of allElements) {
        const inlineStyle = (element as HTMLElement | SVGElement).style;
        if (!inlineStyle) continue;
        for (let index = 0; index < inlineStyle.length; index += 1) {
          const property = inlineStyle.item(index);
          if (property.startsWith('--')) customPropertyNames.add(property);
        }
      }

      const readStyle = (element: Element): CSSStyleDeclaration => {
        const cached = styleCache.get(element);
        if (cached) return cached;

        const style = window.getComputedStyle(element);
        styleCache.set(element, style);
        return style;
      };

      /**
       * Captura todas as propriedades que o CSSOM expõe, não apenas uma lista
       * fixa. Isso inclui flexbox, grid, tipografia, filtros, máscaras,
       * backgrounds, SVG, scroll, motion-path e propriedades adicionadas ao CSS.
       */
      const buildStyleRecord = (
        style: CSSStyleDeclaration,
        extra: Record<string, string> = {}
      ): Record<string, string> => {
        const record: Record<string, string> = {};

        for (let index = 0; index < style.length; index += 1) {
          const property = style.item(index);
          if (!property) continue;
          const value = style.getPropertyValue(property);
          if (value !== '') record[cssNameToJs(property)] = value;
        }

        for (const property of customPropertyNames) {
          const value = style.getPropertyValue(property);
          if (value !== '') record[property] = value;
        }

        return { ...record, ...extra };
      };

      const getStyleValue = (style: CSSStyleDeclaration, property: string): string => {
        const fromCssom = style.getPropertyValue(property);
        if (fromCssom) return fromCssom;
        const jsProperty = cssNameToJs(property);
        return (style as unknown as Record<string, string>)[jsProperty] ?? '';
      };

      // ─────────────────────────────────────────────────────────────
      // Geometria, unidades e border-radius
      // ─────────────────────────────────────────────────────────────

      const parseLength = (token: string, size: number, fallback = 0): number => {
        const value = String(token || '').trim().toLowerCase();
        if (!value || value === 'none' || value === 'auto' || value === 'normal') return fallback;
        if (value === 'center') return size / 2;
        if (value === 'top' || value === 'left') return 0;
        if (value === 'bottom' || value === 'right') return size;
        if (value.endsWith('%')) {
          const amount = Number.parseFloat(value);
          return Number.isFinite(amount) ? size * amount / 100 : fallback;
        }
        const amount = Number.parseFloat(value);
        return Number.isFinite(amount) ? amount : fallback;
      };

      const parseCssAngle = (value: string): number | null => {
        const source = String(value || '').trim().toLowerCase();
        const match = source.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)?$/);
        if (!match) return null;

        const amount = Number(match[1]);
        const unit = match[2] || 'deg';
        if (!Number.isFinite(amount)) return null;
        if (unit === 'rad') return amount * 180 / Math.PI;
        if (unit === 'turn') return amount * 360;
        if (unit === 'grad') return amount * 0.9;
        return amount;
      };

      const parseRadiusPair = (
        token: string,
        width: number,
        height: number
      ): [number, number] => {
        const parts = String(token || '0').trim().split(/\s+/).filter(Boolean);
        const x = parseLength(parts[0] ?? '0', width);
        const y = parseLength(parts[1] ?? parts[0] ?? '0', height);
        return [Math.max(0, x), Math.max(0, y)];
      };

      const extractShape = (
        style: CSSStyleDeclaration,
        boxWidth: number,
        boxHeight: number
      ): {
        tl: [number, number];
        tr: [number, number];
        br: [number, number];
        bl: [number, number];
      } => {
        const radii = {
          tl: parseRadiusPair(style.borderTopLeftRadius, boxWidth, boxHeight),
          tr: parseRadiusPair(style.borderTopRightRadius, boxWidth, boxHeight),
          br: parseRadiusPair(style.borderBottomRightRadius, boxWidth, boxHeight),
          bl: parseRadiusPair(style.borderBottomLeftRadius, boxWidth, boxHeight)
        };

        // Normalização do algoritmo de raios do CSS: impede que os cantos
        // ultrapassem as dimensões do retângulo.
        const ratios = [
          boxWidth / Math.max(1, radii.tl[0] + radii.tr[0]),
          boxWidth / Math.max(1, radii.bl[0] + radii.br[0]),
          boxHeight / Math.max(1, radii.tl[1] + radii.bl[1]),
          boxHeight / Math.max(1, radii.tr[1] + radii.br[1])
        ];
        const factor = Math.min(1, ...ratios.filter(Number.isFinite));

        if (factor < 1) {
          for (const pair of Object.values(radii)) {
            pair[0] *= factor;
            pair[1] *= factor;
          }
        }

        return radii;
      };

      const computeBaseline = (
        top: number,
        rangeHeight: number,
        style: CSSStyleDeclaration
      ): number => {
        const fontSize = Number.parseFloat(style.fontSize) || 16;
        const lineHeightRaw = Number.parseFloat(style.lineHeight);
        const lineHeight = Number.isFinite(lineHeightRaw)
          ? lineHeightRaw
          : Math.max(rangeHeight, fontSize * 1.2);
        const ascent = fontSize * 0.8;
        const looksLikeLineBox = rangeHeight >= lineHeight * 0.9;

        return looksLikeLineBox
          ? top + Math.max(0, (lineHeight - fontSize) / 2) + ascent
          : top + ascent;
      };

      // ─────────────────────────────────────────────────────────────
      // Transformações 2D/3D, incluindo translate/rotate/scale individuais
      // ─────────────────────────────────────────────────────────────

      const parseTranslateValue = (
        value: string,
        widthValue: number,
        heightValue: number
      ): [number, number, number] | null => {
        const source = String(value || '').trim();
        if (!source || source === 'none') return [0, 0, 0];

        const tokens = source.split(/\s+/);
        const x = parseLength(tokens[0] ?? '0', widthValue, Number.NaN);
        const y = parseLength(tokens[1] ?? '0', heightValue, 0);
        const z = Number.parseFloat(tokens[2] ?? '0');
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
        return [x, y, z];
      };

      const applyIndividualRotate = (matrix: DOMMatrix, value: string): DOMMatrix | null => {
        const source = String(value || '').trim();
        if (!source || source === 'none') return matrix;

        const tokens = source.split(/\s+/);
        if (tokens.length === 1) {
          const angle = parseCssAngle(tokens[0]!);
          return angle == null ? null : matrix.rotate(0, 0, angle);
        }

        if (tokens.length === 2 && ['x', 'y', 'z'].includes(tokens[0]!.toLowerCase())) {
          const angle = parseCssAngle(tokens[1]!);
          if (angle == null) return null;
          const axis = tokens[0]!.toLowerCase();
          if (axis === 'x') return matrix.rotateAxisAngle(1, 0, 0, angle);
          if (axis === 'y') return matrix.rotateAxisAngle(0, 1, 0, angle);
          return matrix.rotateAxisAngle(0, 0, 1, angle);
        }

        if (tokens.length === 4) {
          const x = Number.parseFloat(tokens[0]!);
          const y = Number.parseFloat(tokens[1]!);
          const z = Number.parseFloat(tokens[2]!);
          const angle = parseCssAngle(tokens[3]!);
          if (![x, y, z].every(Number.isFinite) || angle == null) return null;
          return matrix.rotateAxisAngle(x, y, z, angle);
        }

        return null;
      };

      const getComposedMatrix = (
        style: CSSStyleDeclaration,
        boxWidth: number,
        boxHeight: number
      ): DOMMatrix | null => {
        try {
          const translate = parseTranslateValue(getStyleValue(style, 'translate'), boxWidth, boxHeight);
          if (!translate) return null;

          const scaleSource = String(getStyleValue(style, 'scale') || 'none').trim();
          const scaleTokens = scaleSource && scaleSource !== 'none'
            ? scaleSource.split(/\s+/).map(token => Number.parseFloat(token))
            : [1, 1, 1];
          const sx = scaleTokens[0] ?? 1;
          const sy = scaleTokens[1] ?? sx;
          const sz = scaleTokens[2] ?? 1;
          if (![sx, sy, sz].every(Number.isFinite)) return null;

          let matrix = new DOMMatrix();
          matrix = matrix.translate(translate[0], translate[1], translate[2]);

          const rotated = applyIndividualRotate(matrix, getStyleValue(style, 'rotate'));
          if (!rotated) return null;
          matrix = rotated.scale(sx, sy, sz);

          const transform = String(style.transform || 'none').trim();
          if (transform && transform !== 'none') {
            matrix = matrix.multiply(new DOMMatrix(transform));
          }

          return matrix;
        } catch {
          return null;
        }
      };

      const hasVisualTransform = (style: CSSStyleDeclaration): boolean => {
        const transform = style.transform;
        const translate = getStyleValue(style, 'translate');
        const rotate = getStyleValue(style, 'rotate');
        const scale = getStyleValue(style, 'scale');
        const offsetPath = getStyleValue(style, 'offset-path');

        return Boolean(
          (transform && transform !== 'none') ||
          (translate && translate !== 'none') ||
          (rotate && rotate !== 'none') ||
          (scale && scale !== 'none') ||
          (offsetPath && offsetPath !== 'none')
        );
      };

      const getTransformOrigin = (
        style: CSSStyleDeclaration,
        boxWidth: number,
        boxHeight: number
      ): { x: number; y: number; z: number } => {
        const parts = String(style.transformOrigin || '50% 50% 0px').trim().split(/\s+/);
        return {
          x: parseLength(parts[0] || '50%', boxWidth, boxWidth / 2),
          y: parseLength(parts[1] || '50%', boxHeight, boxHeight / 2),
          z: Number.parseFloat(parts[2] || '0') || 0
        };
      };

      const getMatrixArray = (matrix: DOMMatrix): number[] => [
        matrix.m11, matrix.m12, matrix.m13, matrix.m14,
        matrix.m21, matrix.m22, matrix.m23, matrix.m24,
        matrix.m31, matrix.m32, matrix.m33, matrix.m34,
        matrix.m41, matrix.m42, matrix.m43, matrix.m44
      ];

      const resolvePercentTranslate = (
        source: string,
        boxWidth: number,
        boxHeight: number
      ): string => {
        // DOMMatrix não aceita porcentagens em translate. Converte as formas
        // simples e mantém intactas expressões complexas que não podem ser
        // avaliadas com segurança sem o parser completo de CSS Values.
        return source.replace(
          /translate(3d|X|Y|Z)?\(\s*([^()]*)\)/gi,
          (whole, axisRaw: string | undefined, valuesRaw: string) => {
            const axis = String(axisRaw || '').toLowerCase();
            const parts = valuesRaw.split(/\s*,\s*|\s+/).filter(Boolean);
            const parseToken = (token: string, size: number): number | null => {
              if (/calc\(|var\(|clamp\(|min\(|max\(/i.test(token)) return null;
              const parsed = parseLength(token, size, Number.NaN);
              return Number.isFinite(parsed) ? parsed : null;
            };

            if (axis === 'x' || axis === 'y' || axis === 'z') {
              const value = parseToken(parts[0] ?? '0', axis === 'y' ? boxHeight : boxWidth);
              if (value == null) return whole;
              return `translate${axis.toUpperCase()}(${value}px)`;
            }

            const x = parseToken(parts[0] ?? '0', boxWidth);
            const y = parseToken(parts[1] ?? '0', boxHeight);
            if (x == null || y == null) return whole;

            if (axis === '3d') {
              const z = Number.parseFloat(parts[2] ?? '0');
              if (!Number.isFinite(z)) return whole;
              return `translate3d(${x}px, ${y}px, ${z}px)`;
            }
            return `translate(${x}px, ${y}px)`;
          }
        );
      };

      const rotationFromMatrix = (matrix: DOMMatrix): number | undefined => {
        if (!matrix.is2D) return undefined;
        return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
      };

      /**
       * Extrai a rotação sem normalizar o ângulo para o intervalo -180..180.
       *
       * DOMMatrix transforma rotate(360deg) em uma matriz equivalente à de
       * rotate(0deg), e rotate(405deg) em uma matriz equivalente à de
       * rotate(45deg). Isso é correto para geometria estática, mas destrói o
       * percurso da animação. Para keyframes, precisamos preservar 360 e 405.
       */
      const extractUnwrappedRotation = (
        transform: string,
        individualRotate: string | null = null
      ): { rotation: number; found: boolean } => {
        let total = 0;
        let found = false;

        const addIndividualRotate = (value: string): void => {
          const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
          let angle: number | null = null;

          if (tokens.length === 1) {
            angle = parseCssAngle(tokens[0]!);
          } else if (tokens.length === 2 && tokens[0] === 'z') {
            angle = parseCssAngle(tokens[1]!);
          } else if (tokens.length === 4) {
            const x = Number.parseFloat(tokens[0]!);
            const y = Number.parseFloat(tokens[1]!);
            const z = Number.parseFloat(tokens[2]!);
            const axisLength = Math.hypot(x, y, z);
            const rawAngle = parseCssAngle(tokens[3]!);
            if (rawAngle != null && axisLength > 1e-8 && Math.abs(x) < 1e-8 && Math.abs(y) < 1e-8) {
              angle = Math.sign(z) * rawAngle;
            }
          }

          if (angle != null) {
            total += angle;
            found = true;
          }
        };

        if (individualRotate) addIndividualRotate(individualRotate);

        const source = String(transform || '').trim();
        const rotatePattern = /\brotate(?:z)?\(\s*([^)]*)\)/gi;
        let match: RegExpExecArray | null;

        while ((match = rotatePattern.exec(source)) !== null) {
          const angle = parseCssAngle(match[1]!);
          if (angle == null) continue;
          total += angle;
          found = true;
        }

        const rotate3dPattern = /\brotate3d\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^)]+)\)/gi;
        while ((match = rotate3dPattern.exec(source)) !== null) {
          const x = Number.parseFloat(match[1]!);
          const y = Number.parseFloat(match[2]!);
          const z = Number.parseFloat(match[3]!);
          const angle = parseCssAngle(match[4]!);
          if (
            angle != null &&
            Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
            Math.abs(x) < 1e-8 && Math.abs(y) < 1e-8 && Math.abs(z) > 1e-8
          ) {
            total += Math.sign(z) * angle;
            found = true;
          }
        }

        return { rotation: total, found };
      };

      // ─────────────────────────────────────────────────────────────
      // Medição sem transforms
      // ─────────────────────────────────────────────────────────────

      const getComposedParent = (element: Element): Element | null => {
        if (element.parentElement) return element.parentElement;
        const root = element.getRootNode();
        return root instanceof ShadowRoot ? root.host : null;
      };

      const measureUntransformed = <T,>(element: Element, callback: () => T): T => {
        type SavedProperty = {
          name: string;
          value: string;
          priority: string;
        };
        type SavedStyle = {
          style: CSSStyleDeclaration;
          properties: SavedProperty[];
        };

        const saved: SavedStyle[] = [];
        const neutralValues: Array<[string, string]> = [
          ['transform', 'none'],
          ['translate', 'none'],
          ['rotate', 'none'],
          ['scale', 'none'],
          ['offset-path', 'none'],
          ['offset-distance', '0px'],
          ['offset-rotate', '0deg'],
          ['perspective', 'none'],
          ['transition', 'none'],
          ['animation', 'none']
        ];

        for (
          let current: Element | null = element;
          current;
          current = getComposedParent(current)
        ) {
          const inlineStyle = (current as HTMLElement | SVGElement).style;
          if (!inlineStyle) continue;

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

          if (current === document.documentElement) break;
        }

        try {
          return callback();
        } finally {
          for (let index = saved.length - 1; index >= 0; index -= 1) {
            const entry = saved[index]!;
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

      const isViewportAnchored = (element: Element): boolean => {
        for (let current: Element | null = element; current; current = getComposedParent(current)) {
          const position = readStyle(current).position;
          if (position === 'fixed' || position === 'sticky') return true;
          if (current === document.documentElement) break;
        }
        return false;
      };

      const getDocumentCoordinates = (
        rect: DOMRect,
        viewportRelative: boolean
      ): { x: number; y: number } => ({
        x: rect.left + (viewportRelative ? 0 : window.scrollX),
        y: rect.top + (viewportRelative ? 0 : window.scrollY)
      });

      // ─────────────────────────────────────────────────────────────
      // Animações CSS e Web Animations API
      // ─────────────────────────────────────────────────────────────

      const toKeyframe = (
        keyframe: Keyframe,
        boxWidth: number,
        boxHeight: number
      ): Record<string, unknown> => {
        const output: Record<string, unknown> = {};
        const source = keyframe as Keyframe & Record<string, unknown>;

        for (const [key, value] of Object.entries(source)) {
          if (value == null) continue;

          if (key === 'transform' && typeof value === 'string') {
            const resolved = resolvePercentTranslate(value, boxWidth, boxHeight);
            output.transform = resolved;

            // Preserva o ângulo original antes de convertê-lo para matriz.
            // A matriz sozinha não distingue 0° de 360°, nem 45° de 405°.
            const rotation = extractUnwrappedRotation(resolved);
            if (rotation.found) output.transformRotation = rotation.rotation;

            try {
              const matrix = new DOMMatrix(resolved);
              if (matrix.is2D) {
                output.transformMatrix = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f];
                if (!rotation.found) output.transformRotation = rotationFromMatrix(matrix);
              } else {
                output.transformMatrix3d = getMatrixArray(matrix);
              }
            } catch {
              // O valor original permanece disponível em output.transform.
            }
            continue;
          }

          if (key === 'rotate' && typeof value === 'string') {
            output.rotate = value;
            const rotation = extractUnwrappedRotation('', value);
            if (rotation.found) output.transformRotation = rotation.rotation;
            continue;
          }

          if (key === 'offset') {
            output.offset = value;
          } else if (key === 'easing') {
            output.easing = value;
          } else if (key === 'composite') {
            output.composite = value;
          } else {
            output[cssNameToJs(jsNameToCss(key))] = value;
          }
        }

        return output;
      };

      const readAnimationsFor = (
        target: Element | null,
        pseudo: string | null,
        boxWidth: number,
        boxHeight: number,
        baseStyle: CSSStyleDeclaration
      ): unknown[] => {
        const result: unknown[] = [];

        for (const animation of (target ? animationsByTarget.get(target) ?? [] : documentAnimations)) {
          const effect = animation.effect;
          if (!(effect instanceof KeyframeEffect)) continue;

          const effectTarget = effect.target as Element | null;
          const effectPseudo = (effect as unknown as { pseudoElement?: string }).pseudoElement || null;
          if (effectTarget !== target || (effectPseudo || null) !== (pseudo || null)) continue;

          try {
            const timing = effect.getTiming();
            const computedTiming = effect.getComputedTiming();
            const frames = effect.getKeyframes();
            const keyframes = frames.map(frame => toKeyframe(frame, boxWidth, boxHeight));
            const animatedProperties = new Set<string>();

            for (const frame of frames) {
              for (const property of Object.keys(frame)) {
                if (!['offset', 'easing', 'composite'].includes(property)) {
                  animatedProperties.add(property);
                }
              }
            }

            const base: Record<string, string> = {};
            for (const property of animatedProperties) {
              const cssProperty = jsNameToCss(property);
              const value = getStyleValue(baseStyle, cssProperty);
              if (value) base[cssNameToJs(cssProperty)] = value;
            }

            const duration = typeof timing.duration === 'number' ? timing.duration : 0;
            const iterations = timing.iterations;
            const iterationsInfinite = iterations === Infinity;
            const currentTime = typeof animation.currentTime === 'number'
              ? animation.currentTime
              : null;
            const startTime = typeof animation.startTime === 'number'
              ? animation.startTime
              : null;

            result.push({
              keyframes,
              duration,
              delay: timing.delay,
              endDelay: timing.endDelay,
              // Mantém o valor original e adiciona uma representação segura
              // para o renderizador quando o contador é infinito.
              iterations,
              iterationsInfinite,
              repeatCount: iterationsInfinite ? 'indefinite' : iterations,
              iterationStart: timing.iterationStart,
              fill: timing.fill,
              direction: timing.direction,
              easing: timing.easing,
              composite: (effect as KeyframeEffect & { composite?: string }).composite ?? 'replace',
              playState: animationSnapshotByAnimation.get(animation)?.playState ?? animation.playState,
              playbackRate: animationSnapshotByAnimation.get(animation)?.playbackRate ?? animation.playbackRate,
              currentTime,
              startTime,
              pending: animation.pending,
              currentIteration: computedTiming.currentIteration,
              progress: computedTiming.progress,
              activeDuration: computedTiming.activeDuration,
              timeline: animation.timeline?.constructor?.name ?? 'DocumentTimeline',
              base
            });
          } catch {
            warn('Uma animação não pôde ser integralmente serializada; as demais animações foram preservadas.');
          }
        }

        return result;
      };

      const readAnimations = (
        element: Element,
        boxWidth: number,
        boxHeight: number,
        style: CSSStyleDeclaration
      ): unknown[] => {
        const cached = animationCache.get(element);
        if (cached) return cached;
        const animations = readAnimationsFor(element, null, boxWidth, boxHeight, style);
        animationCache.set(element, animations);
        return animations;
      };

      const readPseudoAnimations = (
        element: Element,
        pseudo: '::before' | '::after',
        boxWidth: number,
        boxHeight: number,
        style: CSSStyleDeclaration
      ): unknown[] => {
        let bucket = pseudoAnimationCache.get(element);
        if (!bucket) {
          bucket = {};
          pseudoAnimationCache.set(element, bucket);
        }
        if (!bucket[pseudo]) {
          bucket[pseudo] = readAnimationsFor(element, pseudo, boxWidth, boxHeight, style);
        }
        return bucket[pseudo]!;
      };

      // ─────────────────────────────────────────────────────────────
      // Atributos nativos, SVG, controles e elementos substituídos
      // ─────────────────────────────────────────────────────────────

      const collectAttributes = (element: Element): Record<string, string> => {
        const attributes: Record<string, string> = {};

        for (const attribute of Array.from(element.attributes)) {
          const name = attribute.name;
          // Nunca transportar handlers inline para o SVG exportado.
          if (/^on/i.test(name)) continue;
          if (name.toLowerCase() === 'style') continue;
          attributes[name] = attribute.value;
        }

        const xlinkHref = element.getAttributeNS(XLINK_NAMESPACE, 'href');
        if (xlinkHref && !attributes['xlink:href']) attributes['xlink:href'] = xlinkHref;
        return attributes;
      };

      const collectMetadata = (element: Element): Record<string, unknown> => {
        const metadata: Record<string, unknown> = {
          namespaceURI: element.namespaceURI,
          localName: element.localName,
          isConnected: element.isConnected
        };

        if (element instanceof HTMLElement) {
          metadata.scrollWidth = element.scrollWidth;
          metadata.scrollHeight = element.scrollHeight;
          metadata.clientWidth = element.clientWidth;
          metadata.clientHeight = element.clientHeight;
          metadata.contentEditable = element.isContentEditable;
        }

        if (element instanceof HTMLInputElement) {
          metadata.inputType = element.type;
          metadata.checked = element.checked;
          metadata.disabled = element.disabled;
          metadata.readOnly = element.readOnly;
          metadata.placeholder = element.placeholder;

          if (element.type === 'password') {
            metadata.value = '•'.repeat(Math.min(element.value.length, 64));
          } else if (element.type !== 'file' && element.type !== 'hidden') {
            metadata.value = element.value;
          }
        } else if (element instanceof HTMLTextAreaElement) {
          metadata.value = element.value;
          metadata.placeholder = element.placeholder;
          metadata.disabled = element.disabled;
          metadata.readOnly = element.readOnly;
        } else if (element instanceof HTMLSelectElement) {
          metadata.value = element.value;
          metadata.selectedValues = Array.from(element.selectedOptions).map(option => option.value);
          metadata.multiple = element.multiple;
          metadata.disabled = element.disabled;
        } else if (element instanceof HTMLButtonElement) {
          metadata.disabled = element.disabled;
          metadata.buttonType = element.type;
        } else if (element instanceof HTMLImageElement) {
          metadata.naturalWidth = element.naturalWidth;
          metadata.naturalHeight = element.naturalHeight;
          metadata.complete = element.complete;
          metadata.currentSrc = element.currentSrc;
        } else if (element instanceof HTMLVideoElement) {
          metadata.videoWidth = element.videoWidth;
          metadata.videoHeight = element.videoHeight;
          metadata.readyState = element.readyState;
          metadata.currentTime = element.currentTime;
          metadata.poster = element.poster;
        } else if (element instanceof HTMLAudioElement) {
          metadata.duration = Number.isFinite(element.duration) ? element.duration : null;
          metadata.currentTime = element.currentTime;
          metadata.controls = element.controls;
        } else if (element instanceof HTMLCanvasElement) {
          metadata.canvasWidth = element.width;
          metadata.canvasHeight = element.height;
        } else if (element instanceof HTMLDetailsElement) {
          metadata.open = element.open;
        } else if (element instanceof HTMLOptionElement) {
          metadata.selected = element.selected;
          metadata.disabled = element.disabled;
          metadata.value = element.value;
        }

        if (element instanceof HTMLMediaElement) {
          metadata.paused = element.paused;
          metadata.muted = element.muted;
          metadata.volume = element.volume;
          metadata.playbackRate = element.playbackRate;
        }

        return metadata;
      };

      const captureCanvasOrVideo = (element: Element): string | null => {
        try {
          if (element instanceof HTMLCanvasElement) {
            return element.toDataURL('image/png');
          }

          if (element instanceof HTMLVideoElement && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            const sourceWidth = element.videoWidth;
            const sourceHeight = element.videoHeight;
            if (!sourceWidth || !sourceHeight) return null;

            const maxDimension = 2048;
            const ratio = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(sourceWidth * ratio));
            canvas.height = Math.max(1, Math.round(sourceHeight * ratio));
            const context = canvas.getContext('2d');
            if (!context) return null;
            context.drawImage(element, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/png');
          }
        } catch {
          warn('Um canvas ou frame de vídeo não pôde ser rasterizado, geralmente por restrição CORS.');
        }

        return null;
      };

      // ─────────────────────────────────────────────────────────────
      // Texto: fragmentação por linha, sem duplicar um nó em cada linha
      // ─────────────────────────────────────────────────────────────

      let characterRangeMeasurements = 0;

      const applyTextTransform = (text: string, transform: string): string => {
        switch (transform.toLowerCase()) {
          case 'uppercase':
            return text.toUpperCase();
          case 'lowercase':
            return text.toLowerCase();
          case 'capitalize':
            return text.replace(/(^|[\s\u2000-\u206f])([\p{L}])/gu, (_match, separator: string, letter: string) =>
              separator + letter.toUpperCase()
            );
          default:
            return text;
        }
      };

      const measureTextNode = (
        textNode: Text
      ): Array<{ text: string; rect: DOMRect }> => {
        const raw = textNode.nodeValue ?? '';
        if (!raw.length) return [];

        const range = document.createRange();
        range.selectNodeContents(textNode);
        const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 || rect.height > 0);
        if (rects.length === 0) return [];

        if (rects.length === 1) return [{ text: raw, rect: rects[0]! }];

        const lines: TextLine[] = [];
        const codePoints = Array.from(raw);
        let offset = 0;
        let pendingWhitespace = '';

        for (const character of codePoints) {
          const start = offset;
          offset += character.length;

          if (characterRangeMeasurements >= MAX_CHARACTER_RANGE_MEASUREMENTS) {
            warn('O limite de medição caractere a caractere foi atingido; alguns textos multilinha foram agrupados de forma aproximada.');
            const union = range.getBoundingClientRect();
            return [{ text: raw, rect: union }];
          }

          characterRangeMeasurements += 1;
          range.setStart(textNode, start);
          range.setEnd(textNode, offset);
          const charRect = range.getBoundingClientRect();

          if (charRect.width <= 0 && charRect.height <= 0) {
            if (/\s/u.test(character)) pendingWhitespace += character;
            else if (lines.length > 0) lines[lines.length - 1]!.text += pendingWhitespace + character;
            pendingWhitespace = '';
            continue;
          }

          const currentLine = lines[lines.length - 1];
          const sameLine = currentLine && Math.abs(currentLine.top - charRect.top) <= 1.5;

          if (sameLine) {
            currentLine.text += pendingWhitespace + character;
            currentLine.left = Math.min(currentLine.left, charRect.left);
            currentLine.top = Math.min(currentLine.top, charRect.top);
            currentLine.right = Math.max(currentLine.right, charRect.right);
            currentLine.bottom = Math.max(currentLine.bottom, charRect.bottom);
          } else {
            lines.push({
              text: pendingWhitespace + character,
              left: charRect.left,
              top: charRect.top,
              right: charRect.right,
              bottom: charRect.bottom
            });
          }
          pendingWhitespace = '';
        }

        if (pendingWhitespace && lines.length > 0) {
          lines[lines.length - 1]!.text += pendingWhitespace;
        }

        return lines.map(line => ({
          text: line.text,
          rect: new DOMRect(
            line.left,
            line.top,
            Math.max(0, line.right - line.left),
            Math.max(0, line.bottom - line.top)
          )
        }));
      };

      // ─────────────────────────────────────────────────────────────
      // Pseudo-elementos
      // ─────────────────────────────────────────────────────────────

      const getPseudoContent = (style: CSSStyleDeclaration): string | null => {
        const content = style.content;
        if (!content || content === 'none' || content === 'normal' || style.display === 'none') return null;
        return content;
      };

      const decodeCssString = (value: string): string => {
        const trimmed = value.trim();
        if (trimmed.length < 2) return '';
        const quote = trimmed[0];
        if ((quote !== '"' && quote !== "'") || trimmed[trimmed.length - 1] !== quote) return '';
        return trimmed.slice(1, -1)
          .replace(/\\A/gi, '\n')
          .replace(/\\([\\"'])/g, '$1')
          .replace(/\\([0-9a-f]{1,6})\s?/gi, (_match, hex: string) => {
            const point = Number.parseInt(hex, 16);
            return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\uFFFD';
          });
      };

      const pseudoContentToText = (content: string): string => {
        const parts = content.match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g) ?? [];
        return parts.map(decodeCssString).join('');
      };

      const estimateTextWidth = (text: string, style: CSSStyleDeclaration): number => {
        try {
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          if (!context) return text.length * (Number.parseFloat(style.fontSize) || 16) * 0.5;
          context.font = style.font;
          return context.measureText(text).width;
        } catch {
          return text.length * (Number.parseFloat(style.fontSize) || 16) * 0.5;
        }
      };

      const readPseudo = (
        element: Element,
        pseudo: '::before' | '::after'
      ): ExtendedExtractedNode | null => {
        let pseudoStyle: CSSStyleDeclaration;
        try {
          pseudoStyle = window.getComputedStyle(element, pseudo);
        } catch {
          return null;
        }

        const content = getPseudoContent(pseudoStyle);
        if (!content) return null;

        const parentStyle = readStyle(element);
        const parentRect = measureUntransformed(element, () => element.getBoundingClientRect());
        const borderLeft = Number.parseFloat(parentStyle.borderLeftWidth) || 0;
        const borderTop = Number.parseFloat(parentStyle.borderTopWidth) || 0;
        const borderRight = Number.parseFloat(parentStyle.borderRightWidth) || 0;
        const borderBottom = Number.parseFloat(parentStyle.borderBottomWidth) || 0;
        const paddingLeft = Number.parseFloat(parentStyle.paddingLeft) || 0;
        const paddingTop = Number.parseFloat(parentStyle.paddingTop) || 0;
        const paddingRight = Number.parseFloat(parentStyle.paddingRight) || 0;
        const paddingBottom = Number.parseFloat(parentStyle.paddingBottom) || 0;

        const contentX = parentRect.left + borderLeft + paddingLeft;
        const contentY = parentRect.top + borderTop + paddingTop;
        const contentWidth = Math.max(0, parentRect.width - borderLeft - borderRight - paddingLeft - paddingRight);
        const contentHeight = Math.max(0, parentRect.height - borderTop - borderBottom - paddingTop - paddingBottom);

        const contentText = pseudoContentToText(content);
        const fontSize = Number.parseFloat(pseudoStyle.fontSize) || 16;
        const lineHeight = Number.parseFloat(pseudoStyle.lineHeight) || fontSize * 1.2;
        const display = pseudoStyle.display || 'inline';

        let outerWidth = parseLength(pseudoStyle.width, contentWidth, Number.NaN);
        let outerHeight = parseLength(pseudoStyle.height, contentHeight, Number.NaN);

        if (!Number.isFinite(outerWidth)) {
          outerWidth = display === 'block' || display === 'flex' || display === 'grid'
            ? contentWidth
            : estimateTextWidth(contentText, pseudoStyle);
        }
        if (!Number.isFinite(outerHeight)) outerHeight = lineHeight;

        const position = pseudoStyle.position || 'static';
        const left = pseudoStyle.left;
        const right = pseudoStyle.right;
        const top = pseudoStyle.top;
        const bottom = pseudoStyle.bottom;
        let x: number;
        let y: number;

        if (position === 'absolute' || position === 'fixed') {
          const containingX = position === 'fixed' ? 0 : contentX;
          const containingY = position === 'fixed' ? 0 : contentY;
          if (left && left !== 'auto') x = containingX + parseLength(left, contentWidth);
          else if (right && right !== 'auto') x = containingX + contentWidth - outerWidth - parseLength(right, contentWidth);
          else x = containingX;

          if (top && top !== 'auto') y = containingY + parseLength(top, contentHeight);
          else if (bottom && bottom !== 'auto') y = containingY + contentHeight - outerHeight - parseLength(bottom, contentHeight);
          else y = containingY;
        } else if (pseudo === '::before') {
          x = contentX;
          y = contentY;
        } else {
          x = contentX + Math.max(0, contentWidth - outerWidth);
          y = contentY + Math.max(0, contentHeight - outerHeight);
        }

        const boxSizing = pseudoStyle.boxSizing || 'content-box';
        if (boxSizing === 'content-box') {
          outerWidth += (Number.parseFloat(pseudoStyle.paddingLeft) || 0)
            + (Number.parseFloat(pseudoStyle.paddingRight) || 0)
            + (Number.parseFloat(pseudoStyle.borderLeftWidth) || 0)
            + (Number.parseFloat(pseudoStyle.borderRightWidth) || 0);
          outerHeight += (Number.parseFloat(pseudoStyle.paddingTop) || 0)
            + (Number.parseFloat(pseudoStyle.paddingBottom) || 0)
            + (Number.parseFloat(pseudoStyle.borderTopWidth) || 0)
            + (Number.parseFloat(pseudoStyle.borderBottomWidth) || 0);
        }

        const fixed = position === 'fixed';
        const parentViewportRelative = isViewportAnchored(element);
        const documentX = x + (fixed || parentViewportRelative ? 0 : window.scrollX);
        const documentY = y + (fixed || parentViewportRelative ? 0 : window.scrollY);
        const origin = getTransformOrigin(pseudoStyle, outerWidth, outerHeight);
        const hasTransform = hasVisualTransform(pseudoStyle);
        const matrix = hasTransform ? getComposedMatrix(pseudoStyle, outerWidth, outerHeight) : null;
        const radii = extractShape(pseudoStyle, outerWidth, outerHeight);

        const node: ExtendedExtractedNode = {
          tag: pseudo === '::before' ? 'before' : 'after',
          x: documentX,
          y: documentY,
          width: outerWidth,
          height: outerHeight,
          display,
          style: buildStyleRecord(pseudoStyle),
          shape: {
            x: documentX,
            y: documentY,
            width: outerWidth,
            height: outerHeight,
            radii
          },
          transformMatrix: matrix?.is2D
            ? [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]
            : undefined,
          transformOrigin: [origin.x, origin.y],
          animations: readPseudoAnimations(element, pseudo, outerWidth, outerHeight, pseudoStyle) as ExtractedNode['animations'],
          metadata: { pseudo, rawContent: content, estimatedGeometry: true }
        };

        if (matrix && !matrix.is2D) node.transformMatrix3d = getMatrixArray(matrix);
        node.transformOrigin3d = [origin.x, origin.y, origin.z];

        if (contentText) {
          const baseline = documentY + (outerHeight - lineHeight) / 2 + lineHeight * 0.8;
          node.text = [{
            text: applyTextTransform(contentText, pseudoStyle.textTransform),
            x: documentX,
            y: documentY,
            baseline,
            width: outerWidth,
            style: buildStyleRecord(pseudoStyle)
          }];
        }

        const urlMatch = content.match(/^url\(["']?(.*?)["']?\)$/i);
        if (urlMatch?.[1]) node.src = urlMatch[1];

        warn(`A geometria de ${pseudo} foi estimada a partir do elemento pai; pseudo-elementos inline complexos podem exigir ajuste no renderizador.`);
        return node;
      };

      // ─────────────────────────────────────────────────────────────
      // Percurso da árvore renderizada
      // ─────────────────────────────────────────────────────────────

      const walk = (element: Element): ExtendedExtractedNode | null => {
        const style = readStyle(element);
        const display = style.display;
        if (display === 'none') return null;

        // Snapshot dos estilos antes de neutralizar transforms para medir a
        // geometria local. CSSStyleDeclaration pode refletir mudanças do DOM.
        const styleRecord = buildStyleRecord(style);
        const rectStylePosition = style.position;
        const hasTransform = hasVisualTransform(style);

        const sourceChildren = getRenderedChildNodes(element);
        let rect!: DOMRect;
        const textRectsByNode = new Map<Text, Array<{ text: string; rect: DOMRect }>>();

        const measureAll = (): void => {
          rect = element.getBoundingClientRect();
          for (const child of sourceChildren) {
            if (child.nodeType !== Node.TEXT_NODE) continue;
            const textNode = child as Text;
            const measured = measureTextNode(textNode);
            if (measured.length > 0) textRectsByNode.set(textNode, measured);
          }
        };

        measureUntransformed(element, measureAll);

        const animations = readAnimations(element, rect.width, rect.height, style);
        const viewportRelative = isViewportAnchored(element);
        const coordinates = getDocumentCoordinates(rect, viewportRelative);
        const boxWidth = Math.max(0, rect.width);
        const boxHeight = Math.max(0, rect.height);
        const resolvedOrigin = getTransformOrigin(style, boxWidth, boxHeight);
        const matrix = hasTransform ? getComposedMatrix(style, boxWidth, boxHeight) : null;
        const radii = extractShape(style, boxWidth, boxHeight);
        const svgElement = element.namespaceURI === SVG_NAMESPACE;
        const tag = svgElement ? element.localName : element.tagName.toLowerCase();

        const node: ExtendedExtractedNode = {
          tag,
          x: coordinates.x,
          y: coordinates.y,
          width: boxWidth,
          height: boxHeight,
          display,
          style: styleRecord,
          shape: {
            x: coordinates.x,
            y: coordinates.y,
            width: boxWidth,
            height: boxHeight,
            radii
          },
          transformMatrix: matrix?.is2D
            ? [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]
            : undefined,
          transformOrigin: [resolvedOrigin.x, resolvedOrigin.y],
          transformRotation: matrix ? rotationFromMatrix(matrix) : undefined,
          animations: animations as ExtractedNode['animations'],
          attributes: collectAttributes(element),
          namespaceURI: element.namespaceURI ?? undefined,
          metadata: collectMetadata(element)
        };

        node.transformOrigin3d = [resolvedOrigin.x, resolvedOrigin.y, resolvedOrigin.z];
        if (matrix && !matrix.is2D) node.transformMatrix3d = getMatrixArray(matrix);

        if (style.position !== 'static') {
          node.metadata = { ...node.metadata, positionMode: rectStylePosition };
        }

        if (display === 'contents') {
          node.metadata = { ...node.metadata, displayContents: true };
        }

        if (style.writingMode && style.writingMode !== 'horizontal-tb') {
          warn(`O elemento <${tag}> usa writing-mode="${style.writingMode}"; sua geometria é preservada, mas a linha de base do texto é aproximada.`);
        }

        if (getStyleValue(style, 'offset-path') && getStyleValue(style, 'offset-path') !== 'none') {
          warn(`O elemento <${tag}> usa CSS Motion Path; as propriedades foram preservadas, mas o deslocamento precisa ser interpretado pelo renderizador.`);
        }

        // Elementos HTML e SVG com atributos geométricos: d, points, viewBox,
        // cx/cy/r, x/y, href, preserveAspectRatio, clip-rule, fill-rule etc.
        // são mantidos em node.attributes para a etapa de geração SVG.
        if (element instanceof HTMLImageElement) {
          const source = element.currentSrc || element.src;
          if (source) node.src = source;
        } else if (element instanceof HTMLVideoElement) {
          const capturedFrame = captureCanvasOrVideo(element);
          if (capturedFrame) node.src = capturedFrame;
          else if (element.poster) node.src = element.poster;
        } else if (element instanceof HTMLCanvasElement) {
          const capturedCanvas = captureCanvasOrVideo(element);
          if (capturedCanvas) node.src = capturedCanvas;
        } else if (element instanceof HTMLInputElement && element.type === 'image') {
          if (element.src) node.src = element.src;
        }

        if (element instanceof HTMLIFrameElement) {
          warn('Conteúdo interno de iframe não é percorrido por este extrator. O elemento e seus atributos são preservados; a captura do frame exige uma etapa específica por Page/Frame.');
        }

        const textFragments: NonNullable<ExtractedNode['text']> = [];
        const childNodes: ExtractedNode[] = [];

        for (const child of sourceChildren) {
          if (child.nodeType === Node.TEXT_NODE) {
            const textNode = child as Text;
            const measured = textRectsByNode.get(textNode);
            if (!measured) continue;

            for (const fragment of measured) {
              const line = fragment.text;
              if (fragment.rect.width <= 0 && fragment.rect.height <= 0) continue;

              const baseline = computeBaseline(
                fragment.rect.top,
                fragment.rect.height,
                style
              ) + (viewportRelative ? 0 : window.scrollY);

              textFragments.push({
                text: applyTextTransform(line, style.textTransform),
                x: fragment.rect.left + (viewportRelative ? 0 : window.scrollX),
                y: fragment.rect.top + (viewportRelative ? 0 : window.scrollY),
                baseline,
                width: fragment.rect.width,
                style: styleRecord
              });
            }
          } else if (isElement(child)) {
            const childNode = walk(child);
            if (childNode) childNodes.push(childNode);
          }
        }

        if (textFragments.length > 0) node.text = textFragments;
        if (childNodes.length > 0) node.children = childNodes;

        const before = readPseudo(element, '::before');
        if (before) node.before = before;
        const after = readPseudo(element, '::after');
        if (after) node.after = after;

        // Não descarta elementos de dimensões zero: display:contents, BR,
        // elementos SVG de definição (defs/clipPath/mask/filter/gradient),
        // containers e nós referenciados por <use> podem ser essenciais.
        return node;
      };

      const bodyElement = document.body;
      if (!bodyElement) throw new Error('O documento não possui <body>.');

      const body = walk(bodyElement);
      if (!body) throw new Error('Nada visível para exportar.');

      // ─────────────────────────────────────────────────────────────
      // Background do viewport (CSS Backgrounds and Borders)
      // ─────────────────────────────────────────────────────────────

      const readBackground = (element: Element): BackgroundValue => {
        const style = window.getComputedStyle(element);
        const color = style.backgroundColor;
        const image = style.backgroundImage;
        const transparent = !color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)';

        return {
          color: transparent ? undefined : color,
          image: image && image !== 'none' ? image : undefined,
          size: style.backgroundSize,
          position: style.backgroundPosition,
          repeat: style.backgroundRepeat,
          origin: style.backgroundOrigin,
          clip: style.backgroundClip,
          attachment: style.backgroundAttachment,
          blendMode: style.backgroundBlendMode
        };
      };

      const backgroundIsVisible = (background: BackgroundValue): boolean =>
        Boolean(background.color || background.image);

      const htmlBackground = readBackground(document.documentElement);
      const bodyBackground = readBackground(bodyElement);
      let viewportBackground: BackgroundValue | null = null;
      let bodyKeepsOwnBackground = true;

      if (backgroundIsVisible(htmlBackground)) {
        viewportBackground = htmlBackground;
      } else if (backgroundIsVisible(bodyBackground)) {
        viewportBackground = bodyBackground;
        bodyKeepsOwnBackground = false;
      }

      const viewportStyle: Record<string, string> = {
        color: window.getComputedStyle(document.documentElement).color || '#000'
      };

      if (viewportBackground?.color) viewportStyle.backgroundColor = viewportBackground.color;
      if (viewportBackground?.image) {
        viewportStyle.backgroundImage = viewportBackground.image;
        viewportStyle.backgroundSize = viewportBackground.size;
        viewportStyle.backgroundPosition = viewportBackground.position;
        viewportStyle.backgroundRepeat = viewportBackground.repeat;
        viewportStyle.backgroundOrigin = viewportBackground.origin;
        viewportStyle.backgroundClip = viewportBackground.clip;
        viewportStyle.backgroundAttachment = viewportBackground.attachment;
        viewportStyle.backgroundBlendMode = viewportBackground.blendMode;
      }

      if (!bodyKeepsOwnBackground && body) {
        body.style = { ...body.style };
        delete body.style.backgroundColor;
        delete body.style.backgroundImage;
        delete body.style.backgroundSize;
        delete body.style.backgroundPosition;
        delete body.style.backgroundRepeat;
        delete body.style.backgroundOrigin;
        delete body.style.backgroundClip;
        delete body.style.backgroundAttachment;
        delete body.style.backgroundBlendMode;
      }

      const root: ExtendedExtractedNode = {
        tag: 'html',
        x: 0,
        y: 0,
        width,
        height,
        display: 'block',
        style: viewportStyle,
        shape: {
          x: 0,
          y: 0,
          width,
          height,
          radii: { tl: [0, 0], tr: [0, 0], br: [0, 0], bl: [0, 0] }
        },
        children: [body],
        metadata: {
          scrollX: window.scrollX,
          scrollY: window.scrollY,
          devicePixelRatio: window.devicePixelRatio,
          viewportWidth: width,
          viewportHeight: height,
          elementCount: allElements.length,
          textCharacters: totalTextChars
        }
      };

      return { root, warnings: Array.from(localWarnings) };
      } finally {
        for (const snapshot of animationSnapshots) {
          try {
            const { animation, playState, currentTime, playbackRate } = snapshot;
            animation.playbackRate = playbackRate;

            if (playState === 'idle') {
              animation.cancel();
              continue;
            }

            if (currentTime != null) animation.currentTime = currentTime;

            if (playState === 'paused') {
              animation.pause();
            } else if (playState === 'finished') {
              animation.finish();
              if (currentTime != null) animation.currentTime = currentTime;
            } else if (playState === 'running' || playState === 'pending') {
              animation.play();
            }
          } catch {
            // A captura já terminou; uma animação que não aceite restauração
            // não deve invalidar o SVG exportado.
          }
        }
      }
    },
    {
      width,
      height,
      limits: {
        elements: 10_000,
        textChars: 250_000
      }
    }
  );

  for (const message of result.warnings) warnings.add(message);
  return result.root;
}
