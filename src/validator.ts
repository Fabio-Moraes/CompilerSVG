import { CompileError } from './errors.js';
import { LIMITS } from './limits.js';
import type { CompileInput, ValidatedInput } from './types/index.js';

export function validateInput(input: Partial<CompileInput> = {}): ValidatedInput {
  const html = String(input.html || '');
  const css = String(input.css || '');
  const width = Math.round(Number(input.width) || 800);
  const height = Math.round(Number(input.height) || 600);
  const requestedOrigins = input.allowedOrigins == null ? [] : input.allowedOrigins;

  if (!Array.isArray(requestedOrigins) || requestedOrigins.length > 20) {
    throw new CompileError('allowedOrigins deve ser uma lista com no máximo 20 origens.');
  }

  const allowedOrigins = [...new Set(requestedOrigins.map(value => {
    try {
      const url = new URL(String(value));
      if (!['http:', 'https:'].includes(url.protocol)) {
        throw new CompileError('Protocolo não permitido.');
      }
      return url.origin;
    } catch {
      throw new CompileError(`Origem externa inválida em allowedOrigins: ${String(value)}`);
    }
  }))];

  if (!html.trim()) {
    throw new CompileError('Informe o HTML para compilar.');
  }

  if (Buffer.byteLength(html) > LIMITS.htmlBytes) {
    throw new CompileError('O HTML excede o limite do compilador.');
  }

  if (Buffer.byteLength(css) > LIMITS.cssBytes) {
    throw new CompileError('O CSS excede o limite do compilador.');
  }

  if (
    width < 1 || height < 1 ||
    width > LIMITS.width || height > LIMITS.height
  ) {
    throw new CompileError('Largura ou altura fora do limite.');
  }

  const embedImages = input.embedImages == null ? true : Boolean(input.embedImages);

  return { html, css, width, height, allowedOrigins, embedImages };
}
