/** A source-preserving prefix bounded in UTF-16 code units, never inside a pair. */
export function unicodePrefix(text: string, maxUnits: number): string {
  let end = Math.max(0, Math.min(text.length, Math.floor(maxUnits)));
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!)) end--;
  return text.slice(0, end);
}
