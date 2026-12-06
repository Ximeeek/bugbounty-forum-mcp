import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTextReferences } from '../src/references.js';
import { toolResult } from '../src/server.js';
import { ForumError } from '../src/errors.js';

test('extracts cited HTTP links and fenced code as inert text with no network', () => {
  const tick = String.fromCharCode(96).repeat(3);
  const input = '[Docs](https://owasp.org/test) and https://example.com/resource.\n' + tick + 'javascript\nfetch("https://example.com/inert");\n' + tick + '\n\n~~~python\nprint(42)\n~~~';
  const result = extractTextReferences(input);
  assert.deepEqual(result.urls, ['https://owasp.org/test', 'https://example.com/resource', 'https://example.com/inert']);
  assert.deepEqual(result.code, [{ language: 'javascript', text: 'fetch("https://example.com/inert");' }, { language: 'python', text: 'print(42)' }]);
});

test('reference extraction ignores credential URLs, other schemes and duplicates', () => {
  const result = extractTextReferences('javascript:alert(1) file:///secret https://user:secret@example.com/ https://example.com/a https://example.com/a');
  assert.deepEqual(result.urls, ['https://example.com/a']);
  assert.deepEqual(result.code, []);
});

test('reference extraction preserves balanced parentheses in real URLs', () => {
  assert.deepEqual(extractTextReferences('[Article](https://example.com/wiki/Test_(security))').urls, ['https://example.com/wiki/Test_(security)']);
  assert.deepEqual(extractTextReferences("curl 'https://example.com/path'").urls, ['https://example.com/path']);
});

test('MCP result envelope separates success, errors, and oversized output', async () => {
  const success = await toolResult(() => ({ value: 3 }));
  assert.deepEqual(success.structuredContent, { ok: true, data: { value: 3 } });
  const failure = await toolResult(() => { throw new ForumError('NOT_FOUND', 'No public record.'); });
  assert.equal(failure.isError, true);
  assert.equal((failure.structuredContent as { error: { code: string } }).error.code, 'NOT_FOUND');
  const huge = await toolResult(() => ({ body: 'x'.repeat(250_001) }));
  assert.equal(huge.isError, true);
  assert.equal((huge.structuredContent as { error: { code: string } }).error.code, 'OUTPUT_TOO_LARGE');
});
