import type { Browser } from 'playwright-core';
import { extractScene } from './extractor/index.js';
import { renderNode } from './svg/node.js';
import { validateInput } from './validator.js';
import { Semaphore } from './utils/queue.js';
import { LIMITS, MAX_CONCURRENT_JOBS } from './limits.js';
import { escapeXml } from './utils/xml.js';
import type { CompileInput, CompileResult, RenderState } from './types/index.js';



const semaphore = new Semaphore(MAX_CONCURRENT_JOBS);

let sharedBrowser: Browser | null = null;
let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (sharedBrowser && sharedBrowser.isConnected()) {
    return sharedBrowser;
  }

  if (browserPromise) {
    return browserPromise;
  }

  const launch = async (): Promise<Browser> => {
    if (process.env.VERCEL === '1') {
      const [{ chromium }, sparticuz] = await Promise.all([
        import('playwright-core'),
        import('@sparticuz/chromium')
      ]);

      return chromium.launch({
        args: sparticuz.default.args,
        executablePath: await sparticuz.default.executablePath(),
        headless: true
      });
    }

    const { chromium } = await import('playwright-core');

   return chromium.launch({ headless: true });
  };

  const pending = launch();
  browserPromise = pending;

  try {
    const browser = await pending;
    sharedBrowser = browser;
    return browser;
  } finally {
    if (browserPromise === pending) {
      browserPromise = null;
    }
  }
}



  export async function compileHtmlCssToSvg(input: Partial<CompileInput> = {}): Promise<CompileResult> {
    const validated = validateInput(input);
    await semaphore.acquire();

    try {
      const browser = await getBrowser();
      const context = await browser.newContext({
        viewport: { width: validated.width, height: validated.height },
        deviceScaleFactor: 1
      });

      try {
        const page = await context.newPage();
        const warnings = new Set<string>();

        const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; }
        body { margin: 0; font-family: system-ui, sans-serif; }
        ${validated.css}
      </style></head><body>${validated.html}</body></html>`;

        await page.setContent(html, {
          waitUntil: 'networkidle',
          timeout: LIMITS.timeout
        });

        await page.evaluate(async () => {
          await document.fonts.ready;
        });

        const root = await extractScene(page, validated.width, validated.height, warnings);

        const state: RenderState = {
          nextId: 1,
          defs: [],
          warnings,
          viewport: { width: validated.width, height: validated.height }
        };

        const content = renderNode(root, state);

        const svg =
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<svg xmlns="http://www.w3.org/2000/svg" ` +
          `xmlns:xlink="http://www.w3.org/1999/xlink" ` +
          `width="${validated.width}" height="${validated.height}" ` +
          `viewBox="0 0 ${validated.width} ${validated.height}">` +
          `<defs>${state.defs.join('')}</defs>` +
          content +
          `</svg>`;

        if (Buffer.byteLength(svg) > LIMITS.outputBytes) {
          warnings.add('SVG gerado excede o limite de saída e pode ter sido truncado.');
        }

        return {
          svg,
          warnings: [...warnings],
          width: validated.width,
          height: validated.height
        };
      } finally {
        await context.close();
      }
    } finally {
      semaphore.release();
    }
  }

  export { escapeXml };