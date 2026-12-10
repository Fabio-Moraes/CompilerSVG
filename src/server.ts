import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { compileHtmlCssToSvg } from './compiler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    compiler: 'Compilersvg direct-vector',
    capturesScreenshots: false,
    embedsPngFrames: false
  });
});

app.post('/api/convert', async (req, res) => {
  try {
    const result = await compileHtmlCssToSvg(req.body || {});
    return res.json(result);
  } catch (error) {
    console.error('[Compilersvg]', error);
    return res.status(400).json({
      error: error instanceof Error ? error.message : 'Falha na compilação.'
    });
  }
});

app.listen(PORT, '127.0.0.1', () => {
  console.log('\nCompilersvg — compilador direto HTML/CSS → SVG');
  console.log(`Local: http://127.0.0.1:${PORT}`);
  console.log('Sem Chromium, screenshots ou quadros PNG.\n');
});
