const AMP = '&';
export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replaceAll(AMP, AMP + 'amp;')
    .replaceAll('<', AMP + 'lt;')
    .replaceAll('>', AMP + 'gt;')
    .replaceAll('"', AMP + 'quot;')
    .replaceAll("'", AMP + 'apos;');
}
