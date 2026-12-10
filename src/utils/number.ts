export function cleanNumber(value: number | string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return Number(n.toFixed(4)).toString();
}
export function parseCssNumber(value: string | number | null | undefined, fallback = 0): number {
  const n = Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : fallback;
}
