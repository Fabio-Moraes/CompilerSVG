export function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  for (const char of String(value ?? '')) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current.trim()); current = ''; }
    else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export interface CssFunction { name: string; args: string; }

export function parseCssFunctionList(source: string): CssFunction[] | null {
  const input = String(source ?? '').trim();
  const functions: CssFunction[] = [];
  let index = 0;
  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index]!)) index += 1;
    if (index >= input.length) break;
    const nameMatch = input.slice(index).match(/^([a-z-]+)\s*\(/i);
    if (!nameMatch) return null;
    const name = nameMatch[1]!.toLowerCase();
    index += nameMatch[0].length;
    const start = index;
    let depth = 1;
    let quote: string | null = null;
    while (index < input.length && depth > 0) {
      const char = input[index]!;
      if (quote) { if (char === quote && input[index - 1] !== '\\') quote = null; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      index += 1;
    }
    if (depth !== 0) return null;
    functions.push({ name, args: input.slice(start, index - 1).trim() });
  }
  return functions;
}
