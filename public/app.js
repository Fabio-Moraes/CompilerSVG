const EXAMPLE_HTML = `<div class="ring">Órbita
  <span></span>
</div>`;

const EXAMPLE_CSS = `body
{
  margin:0;
  padding:0;
  background:#262626;
}
.ring
{
  position:absolute;
  top:50%;
  left:50%;
  transform:translate(-50%,-50%);
  width:150px;
  height:150px;
  background:transparent;
  border:3px solid #3c3c3c;
  border-radius:50%;
  text-align:center;
  line-height:150px;
  font-family:sans-serif;
  font-size:20px;
  color:#fff000;
  letter-spacing:4px;
  text-transform:uppercase;
  text-shadow:0 0 10px #fff000;
  box-shadow:0 0 20px rgba(0,0,0,.5);
}
.ring:before
{
  content:'';
  position:absolute;
  top:-3px;
  left:-3px;
  width:100%;
  height:100%;
  border:3px solid transparent;
  border-top:3px solid #fff000;
  border-right:3px solid #fff000;
  border-radius:50%;
  animation:animateC 2s linear infinite;
}
span
{
  display:block;
  position:absolute;
  top:calc(50% - 2px);
  left:50%;
  width:50%;
  height:4px;
  background:transparent;
  transform-origin:left;
  animation:animate 2s linear infinite;
}
span:before
{
  content:'';
  position:absolute;
  width:16px;
  height:16px;
  border-radius:50%;
  background:#fff000;
  top:-6px;
  right:-8px;
  box-shadow:0 0 20px #fff000;
}
@keyframes animateC
{
  0%
  {
    transform:rotate(0deg);
  }
  100%
  {
    transform:rotate(360deg);
  }
}
@keyframes animate
{
  0%
  {
    transform:rotate(45deg);
  }
  100%
  {
    transform:rotate(405deg);
  }
}`;

const $ = (id) => document.getElementById(id);

const els = {
  html: $('htmlInput'),
  css: $('cssInput'),
  widthInput: $('widthInput'),
  heightInput: $('heightInput'),
  widthMode: $('widthMode'),
  heightMode: $('heightMode'),
  preview: $('previewFrame'),
  previewStage: $('previewStage'),
  previewViewport: $('previewViewport'),
  colorPicker: $('colorPickerPopover'),
  colorInput: $('inlineColorInput'),
  colorValue: $('inlineColorValue'),
  closeColorPicker: $('closeColorPicker'),
  status: $('statusMessage'),
  dimensions: $('dimensionsLabel'),
  convert: $('convertButton'),
  output: $('outputCard'),
  outputDetails: $('outputDetails'),
  outputSize: $('outputSize'),
  diagnostics: $('diagnostics'),
  diagnosticsContent: $('diagnosticsContent'),
  download: $('downloadButton'),
  copy: $('copyButton'),
  clear: $('clearButton'),
  example: $('loadExample'),
  zoomIn: $('zoomIn'),
  zoomOut: $('zoomOut'),
  zoomLabel: $('zoomLabel'),
  openInTab: $('openInTab'),
  htmlCounter: $('htmlCounter'),
  cssCounter: $('cssCounter'),
  editorPanes: document.querySelector('.editor-panes'),
  editorTabs: document.querySelector('.editor-tabs'),
  editorLayoutToggle: document.querySelector('[data-editor-layout-toggle]'),
  editorTabButtons: [...document.querySelectorAll('[data-editor-tab]')],
  htmlPane: $('htmlPane'),
  cssPane: $('cssPane'),
};

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const LS_KEYS = { zoom: 'compilersvg.zoom', bg: 'compilersvg.bg', editorMode: 'compilersvg.editorMode', activeEditorTab: 'compilersvg.activeEditorTab' };

const state = {
  compiledSvg: '',
  previewUrl: null,
  zoom: readNumber(LS_KEYS.zoom, 1),
  background: localStorage.getItem(LS_KEYS.bg) || 'checker',
  controller: null,
  loading: false,
  contentSize: null,
  autoContentSize: null,
  livePreviewTimer: null,
  activeColorPicker: null,
  editorMode: localStorage.getItem(LS_KEYS.editorMode) === 'tabs' ? 'tabs' : 'split',
  activeEditorTab: localStorage.getItem(LS_KEYS.activeEditorTab) === 'css' ? 'css' : 'html',
};

// CodeMirror mantém o textarea original como fonte de compatibilidade com o app.
const editors = { html: null, css: null };
const colorMarks = { html: [], css: [] };
const colorDecorationFrames = { html: 0, css: 0 };

function initializeCodeEditors() {
  if (!window.CodeMirror) {
    showStatus('O editor avançado não carregou. Verifique a conexão com a CDN.', 'error');
    return;
  }

  editors.html = CodeMirror.fromTextArea(els.html, {
    mode: 'htmlmixed',
    theme: 'material-darker',
    lineNumbers: true,
    lineWrapping: false,
    tabSize: 2,
    indentUnit: 2,
    indentWithTabs: false,
    autoCloseBrackets: true,
    matchBrackets: true,
    viewportMargin: 20,
  });

  editors.css = CodeMirror.fromTextArea(els.css, {
    mode: 'css',
    theme: 'material-darker',
    lineNumbers: true,
    lineWrapping: false,
    tabSize: 2,
    indentUnit: 2,
    indentWithTabs: false,
    autoCloseBrackets: true,
    matchBrackets: true,
    viewportMargin: 20,
  });

  for (const [kind, editor] of Object.entries(editors)) {
    editor.on('change', () => {
      editor.save();
      updateCounters();
      scheduleColorDecorations(kind);
    });
    editor.on('renderLine', (_instance, _line, element) => paintColorSwatches(element));
    editor.getWrapperElement().addEventListener('mousedown', (event) => {
      handleColorTokenMouseDown(editor, event);
    }, true);
  }

  // Ajusta o cálculo do layout após o CodeMirror substituir os textareas.
  requestAnimationFrame(() => {
    for (const [kind, editor] of Object.entries(editors)) {
      editor.refresh();
      scheduleColorDecorations(kind);
    }
  });
}

function refreshCodeEditors() {
  requestAnimationFrame(() => {
    Object.values(editors).forEach((editor) => editor && editor.refresh());
  });
}

function setEditorMode(mode) {
  state.editorMode = mode === 'tabs' ? 'tabs' : 'split';
  localStorage.setItem(LS_KEYS.editorMode, state.editorMode);

  const isTabs = state.editorMode === 'tabs';
  els.editorPanes.classList.toggle('is-tabs', isTabs);
  els.editorPanes.classList.toggle('is-split', !isTabs);
  els.editorTabs.hidden = !isTabs;
  els.htmlPane.hidden = isTabs && state.activeEditorTab !== 'html';
  els.cssPane.hidden = isTabs && state.activeEditorTab !== 'css';

  const isSplit = state.editorMode === 'split';
  els.editorLayoutToggle.classList.toggle('is-active', isSplit);
  els.editorLayoutToggle.setAttribute('aria-pressed', String(isSplit));
  els.editorLayoutToggle.setAttribute(
    'aria-label',
    isSplit ? 'Alternar para modo em abas' : 'Alternar para modo lado a lado',
  );
  els.editorLayoutToggle.title = isSplit
    ? 'Alternar para modo em abas'
    : 'Alternar para modo lado a lado';

  els.editorTabButtons.forEach((button) => {
    const active = button.dataset.editorTab === state.activeEditorTab;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });

  refreshCodeEditors();
}

function setActiveEditorTab(tab) {
  state.activeEditorTab = tab === 'css' ? 'css' : 'html';
  localStorage.setItem(LS_KEYS.activeEditorTab, state.activeEditorTab);
  if (state.editorMode === 'tabs') setEditorMode('tabs');
}

function setEditorValue(kind, value) {
  const editor = editors[kind];
  if (editor) {
    editor.setValue(value);
    editor.save();
  } else {
    els[kind].value = value;
  }
}

// ───────────────────────── helpers ─────────────────────────

function readNumber(key, fallback) {
  const raw = Number(localStorage.getItem(key));
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function parseSvgLength(value) {
  if (!value) return null;
  const match = String(value).trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(px|pt|pc|in|cm|mm)?$/i);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const factors = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
  return amount * (factors[(match[2] || 'px').toLowerCase()] || 1);
}

function getSvgContentSize(svg) {
  const fallback = { x: 0, y: 0, width: 300, height: 150 };
  let root;
  try {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    root = doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
      throw new Error('SVG inválido');
    }

    // Mede a geometria efetiva exportada, incluindo dimensões definidas pelo CSS
    // que o conversor tenha materializado no SVG. O elemento fica fora da tela.
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;';
    const mountedSvg = document.importNode(root, true);
    probe.appendChild(mountedSvg);
    document.body.appendChild(probe);

    let bounds = null;
    try {
      const box = mountedSvg.getBBox();
      if ([box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0) {
        bounds = { x: box.x, y: box.y, width: box.width, height: box.height };
      }
    } catch { /* Alguns SVGs não possuem geometria mensurável. */ }
    probe.remove();

    if (bounds) return bounds;

    const viewBox = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const hasViewBox = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0;
    const width = parseSvgLength(root.getAttribute('width')) || (hasViewBox ? viewBox[2] : 300);
    const height = parseSvgLength(root.getAttribute('height')) || (hasViewBox ? viewBox[3] : 150);
    return { x: hasViewBox ? viewBox[0] : 0, y: hasViewBox ? viewBox[1] : 0, width, height };
  } catch {
    return fallback;
  }
}

function getManualDimension(input) {
  const value = input.value.trim();
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

function applyCanvasDimensions() {
  if (!state.compiledSvg || !state.autoContentSize) return;
  const width = getManualDimension(els.widthInput) || Math.max(1, Math.round(state.autoContentSize.width));
  const height = getManualDimension(els.heightInput) || Math.max(1, Math.round(state.autoContentSize.height));
  const doc = new DOMParser().parseFromString(state.compiledSvg, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg') return;

  const bounds = state.autoContentSize;
  root.setAttribute('viewBox', `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`);
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  state.compiledSvg = new XMLSerializer().serializeToString(root);
  state.contentSize = { width, height };

  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = URL.createObjectURL(new Blob([state.compiledSvg], { type: 'image/svg+xml;charset=utf-8' }));
  if (state.previewUrl) {
  els.preview.src = state.previewUrl;
}
}

function scheduleColorDecorations(kind) {
  if (colorDecorationFrames[kind]) cancelAnimationFrame(colorDecorationFrames[kind]);
  colorDecorationFrames[kind] = requestAnimationFrame(() => {
    colorDecorationFrames[kind] = 0;
    refreshColorDecorations(kind);
  });
}

function isColorLiteral(editor, line, start, tokenType) {
  const type = tokenType || '';
  if (type.split(/\s+/).includes('atom')) return true;

  // Suporta também cores em atributos SVG/HTML e em style="...".
  const prefix = editor.getLine(line).slice(0, start).toLowerCase();
  const colorAttribute = /(?:fill|stroke|color|stop-color|flood-color|lighting-color)\s*=\s*["'][^"']*$/.test(prefix);
  const styleAttribute = /style\s*=\s*["'][^"']*$/.test(prefix);
  return type.split(/\s+/).includes('string') && (colorAttribute || styleAttribute);
}

function refreshColorDecorations(kind) {
  const editor = editors[kind];
  if (!editor) return;

  colorMarks[kind].forEach((mark) => mark.clear());
  colorMarks[kind] = [];

  const hexPattern = /#(?:[\da-fA-F]{8}|[\da-fA-F]{6}|[\da-fA-F]{4}|[\da-fA-F]{3})(?![\da-fA-F])/g;
  for (let line = 0; line < editor.lineCount(); line += 1) {
    const text = editor.getLine(line);
    let match;
    while ((match = hexPattern.exec(text))) {
      const position = { line, ch: match.index + 1 };
      const tokenStyle = editor.getTokenTypeAt(position) || editor.getTokenAt(position).type;
      if (!isColorLiteral(editor, line, match.index, tokenStyle)) continue;

      colorMarks[kind].push(editor.markText(
        { line, ch: match.index },
        { line, ch: match.index + match[0].length },
        { className: 'cm-color-token', inclusiveLeft: false, inclusiveRight: false }
      ));
    }
  }

  paintColorSwatches(editor.getWrapperElement());
}

function paintColorSwatches(container) {
  if (!container) return;
  const tokens = [];
  if (container.matches && container.matches('.cm-color-token')) tokens.push(container);
  tokens.push(...container.querySelectorAll('.cm-color-token'));
  tokens.forEach((element) => {
    const value = element.textContent.trim();
    if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) {
      element.style.setProperty('--cm-color-swatch', value);
      element.setAttribute('title', `Editar cor ${value}`);
    }
  });
}

function findHexToken(editor, line, ch) {
  const text = editor.getLine(line);
  const hexPattern = /#(?:[\da-fA-F]{8}|[\da-fA-F]{6}|[\da-fA-F]{4}|[\da-fA-F]{3})(?![\da-fA-F])/g;
  let match;
  while ((match = hexPattern.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    if (ch < start || ch > end) continue;

    const position = { line, ch: start + 1 };
    const tokenStyle = editor.getTokenTypeAt(position) || editor.getTokenAt(position).type;
    if (!isColorLiteral(editor, line, start, tokenStyle)) return null;
    return { from: { line, ch: start }, to: { line, ch: end }, value: match[0] };
  }
  return null;
}

function parseColorToken(value) {
  const raw = value.slice(1);
  let rgb;
  let alpha = '';
  if (raw.length === 3 || raw.length === 4) {
    rgb = raw.slice(0, 3).split('').map((channel) => channel + channel).join('');
    if (raw.length === 4) alpha = raw[3].repeat(2);
  } else {
    rgb = raw.slice(0, 6);
    if (raw.length === 8) alpha = raw.slice(6, 8);
  }
  return { color: `#${rgb.toLowerCase()}`, alpha: alpha.toLowerCase() };
}

function positionColorPicker(editor, from) {
  const coords = editor.charCoords(from, 'window');
  const popup = els.colorPicker;
  popup.hidden = false;

  const width = popup.offsetWidth || 190;
  const height = popup.offsetHeight || 52;
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, coords.left));
  const top = coords.bottom + height + 8 <= window.innerHeight
    ? coords.bottom + 8
    : Math.max(8, coords.top - height - 8);

  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
}

function openColorPicker(editor, token) {
  const parsed = parseColorToken(token.value);
  state.activeColorPicker = {
    editor,
    from: token.from,
    to: token.to,
    alpha: parsed.alpha,
  };

  els.colorInput.value = parsed.color;
  els.colorValue.textContent = token.value;
  positionColorPicker(editor, token.from);

  // Em navegadores compatíveis, abre o seletor nativo no mesmo gesto do clique no token.
  if (typeof els.colorInput.showPicker === 'function') {
    try { els.colorInput.showPicker(); } catch { /* O popover customizado continua disponível. */ }
  }
}

function closeColorPicker() {
  state.activeColorPicker = null;
  els.colorPicker.hidden = true;
}

function updateColorFromPicker() {
  const active = state.activeColorPicker;
  if (!active) return;

  const nextValue = `${els.colorInput.value.toLowerCase()}${active.alpha}`;
  active.editor.replaceRange(nextValue, active.from, active.to, '+inline-color');
  active.to = { line: active.from.line, ch: active.from.ch + nextValue.length };
  els.colorValue.textContent = nextValue;
  scheduleLivePreview();
}

function handleColorTokenMouseDown(editor, event) {
  if (event.button !== 0) return;
  const coords = editor.coordsChar({ left: event.clientX, top: event.clientY }, 'window');
  const token = findHexToken(editor, coords.line, coords.ch);
  if (!token) return;
  event.preventDefault();
  event.stopPropagation();
  openColorPicker(editor, token);
}

function scheduleLivePreview() {
  if (state.livePreviewTimer) clearTimeout(state.livePreviewTimer);
  state.livePreviewTimer = setTimeout(() => {
    state.livePreviewTimer = null;
    convert();
  }, 250);
}

function toast(message, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast toast--${type}`;
  node.textContent = message;
  document.body.appendChild(node);
  requestAnimationFrame(() => node.classList.add('toast--visible'));
  setTimeout(() => {
    node.classList.remove('toast--visible');
    setTimeout(() => node.remove(), 300);
  }, 2200);
}

// ───────────────────────── ui state ─────────────────────────

function setLoading(loading) {
  state.loading = loading;
  els.convert.disabled = loading;
  els.convert.classList.toggle('is-loading', loading);
  const label = els.convert.querySelector('.button-label');
  if (label) label.textContent = loading ? 'Compilando…' : 'Compilar SVG';
}

function updateDimensions() {
  const dimensions = state.contentSize;
  if (!dimensions) {
    els.dimensions.textContent = 'Aguardando renderização';
    els.widthMode.textContent = getManualDimension(els.widthInput) ? 'MANUAL' : 'AUTO';
    els.heightMode.textContent = getManualDimension(els.heightInput) ? 'MANUAL' : 'AUTO';
    return;
  }
  els.widthMode.textContent = getManualDimension(els.widthInput) ? 'MANUAL' : 'AUTO';
  els.heightMode.textContent = getManualDimension(els.heightInput) ? 'MANUAL' : 'AUTO';
  els.dimensions.textContent = `${dimensions.width} × ${dimensions.height} px`;
  applyZoom();
}

function updateCounters() {
  els.htmlCounter.textContent = `${els.html.value.length.toLocaleString('pt-BR')} caracteres`;
  els.cssCounter.textContent = `${els.css.value.length.toLocaleString('pt-BR')} caracteres`;
}

function showStatus(message = '', type = '') {
  els.status.textContent = message;
  els.status.className = `status-message ${type}`.trim();
}

// ───────────────────────── stats ─────────────────────────

function computeStats(svg) {
  try {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const elements = doc.querySelectorAll('*').length - 1; // exclui <svg>
    const gradients = doc.querySelectorAll('linearGradient, radialGradient, pattern').length;
    const animations = doc.querySelectorAll('animate, animateTransform, animateMotion, set').length;
    const bytes = new Blob([svg]).size;
    return { elements, gradients, animations, bytes };
  } catch {
    return { elements: 0, gradients: 0, animations: 0, bytes: new Blob([svg]).size };
  }
}

function renderStats(stats) {
  els.outputSize.textContent = formatBytes(stats.bytes);
  els.outputDetails.textContent = `${formatBytes(stats.bytes)} · ${stats.elements} elementos · ${stats.animations} animações`;
}

function renderDiagnostics(warnings, stats) {
  const rows = [];

  if (stats) {
    rows.push(
      `<div class="diagnostic-summary">
        <span class="diagnostic-chip">${stats.elements} elementos</span>
        <span class="diagnostic-chip">${stats.gradients} gradientes</span>
        <span class="diagnostic-chip">${stats.animations} animações</span>
        <span class="diagnostic-chip">${formatBytes(stats.bytes)}</span>
      </div>`
    );
  }

  if (warnings.length) {
    rows.push(`<ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`);
  } else {
    rows.push('<p class="no-warnings">Nenhum aviso. As propriedades reconhecidas foram compiladas.</p>');
  }

  els.diagnosticsContent.innerHTML = rows.join('');
  els.diagnostics.hidden = false;
}

// ───────────────────────── preview ─────────────────────────

function applyZoom() {
  if (!state.compiledSvg) return;
  const dimensions = state.contentSize || { width: 300, height: 150 };
  const width = Math.max(1, Math.round(dimensions.width * state.zoom));
  const height = Math.max(1, Math.round(dimensions.height * state.zoom));

  els.preview.width = width;
  els.preview.height = height;
  els.preview.style.width = `${width}px`;
  els.preview.style.height = `${height}px`;
  els.previewStage.style.width = `${width}px`;
  els.previewStage.style.height = `${height}px`;
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

function setZoom(value) {
  const clamped = Math.min(2, Math.max(0.25, value));
  state.zoom = clamped;
  localStorage.setItem(LS_KEYS.zoom, String(clamped));
  applyZoom();
}

function setBackground(bg) {
  const allowedBackgrounds = new Set(['checker', 'dark', 'light']);
  const selectedBackground = allowedBackgrounds.has(bg) ? bg : 'checker';
  const backgroundClasses = ['stage--checker', 'stage--dark', 'stage--light'];

  state.background = selectedBackground;
  localStorage.setItem(LS_KEYS.bg, selectedBackground);

  // O fundo precisa estar no canvas, no iframe e no viewport. O iframe é
  // um contexto de renderização separado e pode cobrir o fundo do elemento pai.
  [els.previewViewport, els.previewStage, els.preview].forEach((element) => {
    element.classList.remove(...backgroundClasses);
    element.classList.add(`stage--${selectedBackground}`);
  });

  document.querySelectorAll('.bg-group [data-bg]').forEach((button) => {
    const active = button.dataset.bg === selectedBackground;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function validateSvg(svg) {
  if (typeof svg !== 'string' || !svg.trim()) {
    throw new Error('O compilador não retornou um SVG válido.');
  }

  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');

  if (
    doc.querySelector('parsererror') ||
    doc.documentElement?.nodeName.toLowerCase() !== 'svg'
  ) {
    throw new Error('O compilador retornou um SVG inválido.');
  }

  return svg;
}

function showSvg(svg) {
  state.compiledSvg = svg;

  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }

  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  state.previewUrl = url;

  state.autoContentSize = getSvgContentSize(svg);
  // applyCanvasDimensions cria a URL definitiva após ajustar width/height/viewBox.
  // Não sobrescreva o src com a URL original, que já foi revogada nessa etapa.
  applyCanvasDimensions();
  updateDimensions();
  els.preview.hidden = false;
  els.previewViewport.hidden = false;
  els.output.hidden = false;

  applyZoom();

  const stats = computeStats(svg);
  renderStats(stats);
  return stats;
}

// ───────────────────────── actions ─────────────────────────

async function convert() {
  if (state.livePreviewTimer) {
    clearTimeout(state.livePreviewTimer);
    state.livePreviewTimer = null;
  }

  if (!els.html.value.trim()) {
    showStatus('Cole o código HTML antes de compilar.', 'error');
    return;
  }

  if (state.controller) state.controller.abort();
  const controller = new AbortController();
  state.controller = controller;
  const timeout = setTimeout(() => controller.abort(), 30_000);

  setLoading(true);
  els.output.hidden = true;
  showStatus('Interpretando HTML e CSS e construindo o SVG…');

  const started = performance.now();

  try {
    const response = await fetch('/api/convert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: els.html.value,
        css: els.css.value,
      }),
      signal: controller.signal,
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || `Erro HTTP ${response.status}`);
    }

    const svg = validateSvg(result.svg);
    const stats = showSvg(svg);
    renderDiagnostics(result.warnings || [], stats);
    showStatus(
      `SVG compilado em ${Math.round(performance.now() - started)} ms.`,
      'success'
    );
  } catch (error) {
    if (error.name === 'AbortError') return;
    showStatus(error.message || 'Não foi possível compilar o SVG.', 'error');
  } finally {
    clearTimeout(timeout);
    // Uma conversão abortada não pode reabilitar a UI enquanto outra está em andamento.
    if (state.controller === controller) {
      state.controller = null;
      setLoading(false);
    }
  }
}

function downloadSvg() {
  if (!state.compiledSvg) return;
  const blob = new Blob([state.compiledSvg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'animacao-compilersvg.svg';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('SVG baixado.', 'success');
}

async function copySvg() {
  if (!state.compiledSvg) return;
  try {
    await navigator.clipboard.writeText(state.compiledSvg);
    toast('SVG copiado para a área de transferência.', 'success');
  } catch {
    toast('Não foi possível copiar.', 'error');
  }
}

function openInNewTab() {
  if (!state.previewUrl) return;
  window.open(state.previewUrl, '_blank', 'noopener');
}

function clearAll() {
  if (state.livePreviewTimer) {
    clearTimeout(state.livePreviewTimer);
    state.livePreviewTimer = null;
  }
  if (state.controller) state.controller.abort();

  setEditorValue('html', '');
  setEditorValue('css', '');
  updateCounters();
  els.output.hidden = true;
  els.preview.hidden = true;
  els.previewViewport.hidden = true;
  els.previewStage.style.width = '0px';
  els.previewStage.style.height = '0px';
  els.diagnostics.hidden = true;
  state.compiledSvg = '';
  state.contentSize = null;
  state.autoContentSize = null;
  closeColorPicker();
  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  showStatus('');
}

async function loadExample() {
  setEditorValue('html', EXAMPLE_HTML);
  setEditorValue('css', EXAMPLE_CSS);
  state.contentSize = null;
  state.autoContentSize = null;
  updateDimensions();
  updateCounters();
  updateDimensions();
  await convert();
}

// ───────────────────────── init ─────────────────────────

async function init() {
  initializeCodeEditors();
  els.editorLayoutToggle.addEventListener('click', () => {
    setEditorMode(state.editorMode === 'split' ? 'tabs' : 'split');
  });
  els.editorTabButtons.forEach((button) => {
    button.addEventListener('click', () => setActiveEditorTab(button.dataset.editorTab));
  });
  setEditorMode(state.editorMode);
  setBackground(state.background);
  setZoom(state.zoom);

  els.convert.addEventListener('click', convert);
  els.download.addEventListener('click', downloadSvg);
  els.copy.addEventListener('click', copySvg);
  els.clear.addEventListener('click', clearAll);
  els.example.addEventListener('click', loadExample);
  els.openInTab.addEventListener('click', openInNewTab);
  els.colorInput.addEventListener('input', updateColorFromPicker);
  els.colorInput.addEventListener('change', updateColorFromPicker);
  els.closeColorPicker.addEventListener('click', closeColorPicker);
  document.addEventListener('mousedown', (event) => {
    if (els.colorPicker.hidden) return;
    if (els.colorPicker.contains(event.target)) return;
    if (event.target.closest && event.target.closest('.cm-color-token')) return;
    closeColorPicker();
  }, true);
  els.zoomIn.addEventListener('click', () => setZoom(state.zoom + 0.25));
  els.zoomOut.addEventListener('click', () => setZoom(state.zoom - 0.25));

  [els.widthInput, els.heightInput].forEach((input) => {
    input.addEventListener('input', () => {
      if (input.value && (!Number.isFinite(Number(input.value)) || Number(input.value) <= 0)) {
        input.setCustomValidity('Informe um valor maior que zero.');
      } else {
        input.setCustomValidity('');
      }
      if (state.compiledSvg && (!input.value || !input.validity.valid)) {
        // Não aplica valores inválidos; mantém o último SVG válido.
        if (input.value) return;
      }
      if (state.compiledSvg) {
        applyCanvasDimensions();
        updateDimensions();
      } else {
        updateDimensions();
      }
    });
  });

  document.querySelectorAll('[data-bg]').forEach((btn) => {
    btn.addEventListener('click', () => setBackground(btn.dataset.bg));
  });

  // Fallback para o caso de a biblioteca externa não estar disponível.
  if (!editors.html || !editors.css) {
    [els.html, els.css].forEach((input) => input.addEventListener('input', updateCounters));
  }

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      convert();
    }
    if (event.key === 'Escape' && !els.colorPicker.hidden) {
      closeColorPicker();
    }
    if (event.key === 'Escape' && state.loading && state.controller) {
      state.controller.abort();
      showStatus('Compilação cancelada.', 'error');
    }
  });

  setEditorValue('html', EXAMPLE_HTML);
  setEditorValue('css', EXAMPLE_CSS);

  updateCounters();
  updateDimensions();

  await convert();
}

init();