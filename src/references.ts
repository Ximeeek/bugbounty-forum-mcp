import { safeHttpUrl } from './schema.js';
import { unicodePrefix } from './unicode.js';
import type { ForumClient } from './forum.js';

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

/** Offsets index the bounded input window, not an atomic snapshot of the forum. */
export function extractThreadReferences(thread: Awaited<ReturnType<ForumClient['readThread']>>, options: { referenceOffset?: number; maxItems?: number; maxComments?: number } = {}) {
  const offset = options.referenceOffset ?? 0;
  const limit = options.maxItems ?? 30;
  const links = new Map<string, { url: string; sourceUrls: string[] }>();
  const blocks: { sourceUrl: string; language: string | null; text: string; originalLength: number; truncated: boolean }[] = [];
  // The opening post belongs to the first comment window only. Item continuation
  // within that window repeats its extraction, while later windows omit it.
  const entries = thread.coverage.offset === 0 ? [thread.post, ...thread.comments] : thread.comments;
  for (const entry of entries) {
    const extracted = extractTextReferences(entry.content);
    for (const url of extracted.urls) {
      const old = links.get(url);
      if (old) { if (!old.sourceUrls.includes(entry.url)) old.sourceUrls.push(entry.url); }
      else links.set(url, { url, sourceUrls: [entry.url] });
    }
    for (const block of extracted.code) {
      const text = unicodePrefix(block.text, 4000);
      blocks.push({ sourceUrl: entry.url, language: block.language, text, originalLength: block.text.length, truncated: text.length < block.text.length });
    }
  }
  // One shared, deterministic item cursor avoids independently capped arrays
  // silently stranding code blocks behind a shorter links array.
  const allLinks = [...links.values()];
  const total = allLinks.length + blocks.length;
  const end = Math.min(total, offset + limit, Math.max(offset, allLinks.length) + 20);
  const selectedLinks = allLinks.slice(offset, end);
  const selectedBlocks = blocks.slice(Math.max(0, offset - allLinks.length), Math.max(0, end - allLinks.length));
  const returned = selectedLinks.length + selectedBlocks.length;
  const nextReferenceOffset = offset + returned < total ? offset + returned : null;
  const next = nextReferenceOffset !== null
    ? { commentOffset: thread.coverage.offset, referenceOffset: nextReferenceOffset, maxComments: options.maxComments ?? 200, maxItems: limit, fresh: false }
    : thread.coverage.nextOffset !== null
      ? { commentOffset: thread.coverage.nextOffset, referenceOffset: 0, maxComments: options.maxComments ?? 200, maxItems: limit, fresh: false }
      : null;
  return {
    postUrl: thread.post.url, links: selectedLinks, codeBlocks: selectedBlocks,
    coverage: thread.coverage, source: thread.source, commentSource: thread.commentSource,
    extraction: {
      inputContentTruncated: thread.coverage.contentTruncated, totalLinksFound: links.size, totalCodeBlocksFound: blocks.length,
      linksOmitted: links.size - selectedLinks.length, codeBlocksOmitted: blocks.length - selectedBlocks.length,
      referenceOffset: offset, returned, totalItemsFound: total, nextReferenceOffset, next,
      ordering: 'links_then_fenced_code_in_source_order', deduplicationScope: 'selected_comment_window', postIncluded: thread.coverage.offset === 0,
      snapshotAtomic: false,
      continuationNotice: 'Follow extraction.next in extract_references, retaining post. Finish item windows before advancing comments. fresh:false can reuse the bounded cache but does not freeze a snapshot; compare source and commentSource fetch times across calls. Links repeated across comment windows retain their separate source attribution.',
      contentRecovery: 'Input bodies and code text are bounded. When inputContentTruncated is true, read the affected post with read_post or comment with read_comment using a larger maxContentChars (up to 80000). A truncated code block can be recovered from its sourceUrl through those same tools. Item offsets do not continue clipped body text.',
      externalUrlsFetched: false, codeExecuted: false, codeFormat: 'fenced_markdown_only',
    },
  };
}
