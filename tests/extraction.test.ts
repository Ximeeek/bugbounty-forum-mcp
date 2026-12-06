import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import { ForumClient } from '../src/forum.js';
import { ForumHttpClient } from '../src/http.js';
import { loadConfig } from '../src/config.js';

const POST = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';
const STAMP = '2026-12-06T10:00:00Z';
const id = (n: number) => n.toString(16).padStart(8, '0') + '-1111-4111-8111-111111111111';
type Next = { commentOffset: number; referenceOffset: number; maxComments: number; maxItems: number; fresh: boolean } | null;
type Extraction = { links: { url: string; sourceUrls: string[] }[]; codeBlocks: { sourceUrl: string; text: string; truncated: boolean }[]; coverage: { offset: number }; extraction: { next: Next; nextReferenceOffset: number | null; returned: number; postIncluded: boolean; snapshotAtomic: boolean; contentRecovery: string } };

async function fixture(content: string, commentBodies: string[]) {
  const config = { ...loadConfig({}), requestIntervalMs: 0, maxRetries: 0 };
  const http = new ForumHttpClient(config, (async input => {
    const comments = commentBodies.map((body, n) => ({ id: id(n + 1), post_id: POST, content: body, author: null, created_at: STAMP, replies: [] }));
    const value = String(input).endsWith('/comments') ? comments : { id: POST, title: 'post', content, author: null, created_at: STAMP, comment_count: comments.length };
    return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);
  const { server } = createServer(config, { forum: new ForumClient(http), http });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'extraction-continuation-test', version: '1.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

test('MCP extraction cursors recover links after comment 200 and every capped item exactly once', async () => {
  const bodies = Array.from({ length: 205 }, (_, n) => 'https://example.com/comment/' + (n + 1));
  const { client, server } = await fixture('https://example.com/post', bodies);
  try {
    const tools = await client.listTools();
    const schema = tools.tools.find(tool => tool.name === 'extract_references')!.inputSchema;
    assert(schema.properties?.commentOffset);
    assert(schema.properties?.referenceOffset);
    const found: string[] = [];
    let next: Next = { commentOffset: 0, referenceOffset: 0, maxComments: 200, maxItems: 7, fresh: false };
    let calls = 0;
    while (next) {
      assert(calls++ < 40);
      const result = await client.callTool({ name: 'extract_references', arguments: { post: POST, ...next } });
      assert.equal(result.isError, undefined);
      const data = (result.structuredContent as { data: Extraction }).data;
      assert.equal(data.coverage.offset, next.commentOffset);
      assert.equal(data.extraction.postIncluded, next.commentOffset === 0);
      assert.equal(data.extraction.snapshotAtomic, false);
      for (const link of data.links) { found.push(link.url); assert.equal(link.sourceUrls.length, 1); }
      next = data.extraction.next;
    }
    assert.deepEqual(found, ['https://example.com/post', ...bodies]);
    assert.equal(new Set(found).size, 206);
  } finally { await client.close(); await server.close(); }
});

test('combined item cursor crosses links and code while preserving attribution and source Unicode', async () => {
  const text = 'x'.repeat(3999) + '😀Z';
  const code = Array.from({ length: 25 }, (_, n) => '~~~js\n' + (n === 0 ? text : String(n)) + '\n~~~').join('\n');
  const { client, server } = await fixture('https://example.com/shared\n' + code, ['https://example.com/shared']);
  try {
    const all: Extraction[] = [];
    let next: Next = { commentOffset: 0, referenceOffset: 0, maxComments: 200, maxItems: 100, fresh: false };
    while (next) {
      const result = await client.callTool({ name: 'extract_references', arguments: { post: POST, ...next } });
      assert.equal(result.isError, undefined);
      const data = (result.structuredContent as { data: Extraction }).data;
      all.push(data); next = data.extraction.next;
    }
    assert.equal(all.length, 2);
    assert.equal(all[0]!.links[0]!.sourceUrls.length, 2);
    const blocks = all.flatMap(item => item.codeBlocks);
    assert.equal(blocks.length, 25);
    assert.equal(blocks[0]!.text, 'x'.repeat(3999));
    assert.equal(blocks[0]!.truncated, true);
    assert.equal(blocks[0]!.sourceUrl, 'https://bugbounty.forum/post/' + POST);
    assert.deepEqual(blocks.slice(1).map(block => block.text), Array.from({ length: 24 }, (_, n) => String(n + 1)));
    assert.match(all[0]!.extraction.contentRecovery, /read_comment/);
  } finally { await client.close(); await server.close(); }
});
