import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ForumHttpClient, MAX_PENDING_READS } from '../src/http.js';
import { ForumError } from '../src/errors.js';
import { loadConfig } from '../src/config.js';
import { createServer } from '../src/server.js';

const config = (timeoutMs = 2000) => ({ ...loadConfig({}), requestIntervalMs: 0, maxRetries: 0, timeoutMs });
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const code = (expected: string) => (error: unknown) => error instanceof ForumError && error.code === expected;

test('128 offered reads admit only 32; duplicates coalesce at capacity and overload recovers', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  const http = new ForumHttpClient(config(), (async () => { count++; await gate; return json({ ok: true }); }) as typeof fetch);
  const offered = Array.from({ length: 128 }, (_, n) => http.get('/posts', { page: n + 1 }));
  const outcomes = Promise.allSettled(offered);
  await delay(0);
  assert.equal(http.status().inFlightRequests, MAX_PENDING_READS);
  assert.equal(http.status().maxPendingReads, 32);
  assert.equal(http.status().queuedRequests, 31);
  assert.equal(http.status().activeRequests, 1);
  const duplicate = http.get('/posts', { page: 1 });
  assert.equal(http.status().deduplicatedRequests, 1);
  release();
  const settled = await outcomes;
  await duplicate;
  assert.equal(settled.filter(item => item.status === 'fulfilled').length, 32);
  const rejected = settled.filter(item => item.status === 'rejected');
  assert.equal(rejected.length, 96);
  for (const result of rejected) { assert.equal(result.status, 'rejected'); assert(code('CLIENT_BUSY')(result.reason)); }
  assert.equal(count, 32);
  assert.equal(http.status().queuedRequests, 0);
  assert.equal(http.status().inFlightRequests, 0);
  assert.equal(http.status().overloadedRequests, 96);
  await http.get('/flairs');
  assert.equal(count, 33);
});

test('cancelled queued jobs are physically removed before the active fetch finishes', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  const http = new ForumHttpClient(config(), (async input => { seen.push(String(input)); await gate; return json({ ok: true }); }) as typeof fetch);
  const first = http.get('/posts');
  await delay(0);
  const controller = new AbortController();
  const pending = http.get('/flairs', {}, { signal: controller.signal });
  const rejected = assert.rejects(pending, code('CANCELLED'));
  assert.equal(http.status().queuedRequests, 1);
  controller.abort(new Error('PRIVATE_CALLER_REASON'));
  await rejected;
  assert.equal(http.status().queuedRequests, 0);
  assert.equal(http.status().inFlightRequests, 1);
  assert.equal((http as unknown as { queue: unknown[] }).queue.length, 0);
  release(); await first;
  assert.equal(seen.length, 1);
  assert(!seen.some(url => url.endsWith('/flairs')));
});

test('queue deadlines remove retained jobs and never execute expired closures', async () => {
  const settings = config(1000);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  const http = new ForumHttpClient(settings, (async () => { count++; await gate; return json({ ok: true }); }) as typeof fetch);
  const first = http.get('/posts');
  await delay(0);
  // Isolated injection gives the second job a shorter deadline than the active job.
  settings.timeoutMs = 25;
  const second = http.get('/flairs');
  await assert.rejects(second, (error: unknown) => code('TIMEOUT')(error) && (error as ForumError).details?.phase === 'queue');
  assert.equal(http.status().queuedRequests, 0);
  assert.equal((http as unknown as { queue: unknown[] }).queue.length, 0);
  assert.equal(http.status().inFlightRequests, 1);
  assert.equal(count, 1);
  release(); await first;
  assert.equal(count, 1);
  assert.equal(http.status().timedOutReads, 1);
});

test('one duplicate caller can cancel while another receives the shared read', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  let networkSignal!: AbortSignal;
  const http = new ForumHttpClient(config(), (async (_input, init) => { count++; networkSignal = init!.signal!; await gate; return json({ ok: true }); }) as typeof fetch);
  const controller = new AbortController();
  const cancelled = http.get('/posts', {}, { signal: controller.signal });
  const rejected = assert.rejects(cancelled, code('CANCELLED'));
  const surviving = http.get('/posts');
  await delay(0); controller.abort(); await rejected;
  assert.equal(networkSignal.aborted, false);
  assert.equal(http.status().inFlightRequests, 1);
  release();
  assert.deepEqual((await surviving).data, { ok: true });
  assert.equal(count, 1);
  assert.equal(http.status().cancelledWaiters, 1);
});

test('total deadlines cover retry backoff and pacing, and leave no late network starts', async () => {
  let count = 0;
  const retries = new ForumHttpClient({ ...config(25), maxRetries: 3 }, (async () => { count++; return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } }); }) as typeof fetch);
  await assert.rejects(retries.get('/posts'), code('TIMEOUT'));
  await delay(40);
  assert.equal(count, 1);
  assert.equal(retries.status().queuedRequests, 0);
  assert.equal(retries.status().inFlightRequests, 0);
  const paced = new ForumHttpClient({ ...config(25), requestIntervalMs: 500 }, (async () => json({ ok: true })) as typeof fetch);
  await paced.get('/posts');
  await assert.rejects(paced.get('/flairs'), code('TIMEOUT'));
  assert.equal(paced.status().networkRequests, 1);
});

test('MCP cancellation reaches the active HTTP read and releases its queue slot', async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let signal!: AbortSignal;
  const settings = config();
  const http = new ForumHttpClient(settings, (async (_input, init) => {
    signal = init!.signal!; started();
    return new Promise<Response>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  }) as typeof fetch);
  const { server } = createServer(settings, { http });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'read-cancellation-test', version: '1.0.0' });
  await server.connect(serverTransport); await client.connect(clientTransport);
  try {
    const controller = new AbortController();
    const read = client.callTool({ name: 'list_flairs', arguments: {} }, undefined, { signal: controller.signal });
    const rejected = assert.rejects(read);
    await ready; controller.abort(); await rejected; await delay(0);
    assert.equal(signal.aborted, true);
    assert.equal(http.status().inFlightRequests, 0);
    assert.equal(http.status().queuedRequests, 0);
    assert.equal(http.status().activeRequests, 0);
  } finally { await client.close(); await server.close(); }
});
