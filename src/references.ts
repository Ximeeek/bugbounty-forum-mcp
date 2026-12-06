import { safeHttpUrl } from './schema.js';
import { unicodePrefix } from './unicode.js';

export function extractTextReferences(content: string) {
  const urls = new Set<string>();
  for (const match of content.matchAll(/https?:\/\/[^\s<>"'\x60]+/g)) {
    let raw = match[0].replace(/[.,;:!?]+$/, '');
    for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
      while (raw.endsWith(close!) && raw.split(close!).length > raw.split(open!).length) raw = raw.slice(0, -1);
    }
    const url = safeHttpUrl(raw);
    if (url) urls.add(url);
  }
  const code: { language: string | null; text: string }[] = [];
  const fenced = /(?:^|\n)(\x60{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\1(?=\s*(?:\n|$))/g;
  for (const match of content.matchAll(fenced)) code.push({ language: unicodePrefix(match[2]?.trim() ?? '', 80) || null, text: match[3] ?? '' });
  return { urls: [...urls], code };
}
