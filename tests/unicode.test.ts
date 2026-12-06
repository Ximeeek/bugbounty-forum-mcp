import test from 'node:test';
import assert from 'node:assert/strict';
import { unicodePrefix } from '../src/unicode.js';
import { TextBudget, normalizePost, normalizeComment, parse, PostSchema, CommentSchema } from '../src/schema.js';
import { extractTextReferences } from '../src/references.js';
import { toolResult } from '../src/server.js';

const POST = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';
const STAMP = '2026-12-06T10:00:00Z';
const valid = (text: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);

test('source prefixes preserve scalar boundaries and exact UTF-16 accounting', () => {
  const original = 'x'.repeat(99) + '😀Z';
  for (let limit = 0; limit <= original.length + 1; limit++) {
    const prefix = unicodePrefix(original, limit);
    assert(valid(prefix));
    assert(prefix.length <= limit);
    assert.equal(original.slice(0, prefix.length), prefix);
    assert.equal(prefix + original.slice(prefix.length), original);
  }
  assert.equal(unicodePrefix(original, 100).length, 99);
  assert.equal(unicodePrefix(original, 101).length, 101);
  assert.equal(unicodePrefix('😀', 1), '');
  assert.equal(unicodePrefix('', 10), '');
});

test('both per-item and aggregate budgets leave whole astral characters intact', () => {
  const perItem = new TextBudget(100);
  const source = 'x'.repeat(99) + '😀Z';
  assert.deepEqual(perItem.take(source), { content: 'x'.repeat(99), contentLength: 102, contentTruncated: true });
  const aggregate = new TextBudget(100, 102);
  aggregate.take('a'.repeat(99));
  assert.deepEqual(aggregate.take('b😀Z'), { content: 'b😀', contentLength: 4, contentTruncated: true });
  assert.equal(aggregate.remaining, 0);
  const split = new TextBudget(100, 100);
  split.take('a'.repeat(99));
  assert.equal(split.take('😀').content, '');
  assert.equal(split.remaining, 1);
  assert.equal(split.take('Z').content, 'Z');
});

test('post, comment and poll budgets serialize well-formed source prefixes', async () => {
  const source = 'x'.repeat(99) + '😀Z';
  const post = normalizePost(parse(PostSchema, { id: POST, title: 'title', content: source, author: null, created_at: STAMP, comment_count: 0, poll_options: [{ id: POST, option_text: source, votes: 0 }] }, 'post'), new TextBudget(100));
  const comment = normalizeComment(parse(CommentSchema, { id: POST, post_id: POST, content: source, author: null, created_at: STAMP }, 'comment'), new TextBudget(100));
  for (const text of [post.content, post.pollOptions[0]!.text, comment.content]) {
    assert(valid(text));
    assert.equal(text, 'x'.repeat(99));
  }
  const result = await toolResult(() => ({ post, comment }));
  const wire = result.content[0]!.text;
  assert(valid(wire));
  assert.deepEqual(JSON.parse(wire), result.structuredContent);
});

test('fenced code language labels use the same source-preserving boundary', () => {
  const label = 'x'.repeat(79) + '😀';
  assert.equal(extractTextReferences('~~~' + label + '\ncode\n~~~').code[0]?.language, 'x'.repeat(79));
});
