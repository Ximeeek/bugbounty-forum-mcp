import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { ForumHttpClient, MAX_CACHE_BYTES } from '../src/http.js';
import { ForumError, errorDetails } from '../src/errors.js';
import { loadConfig, type Config } from '../src/config.js';

const config = (overrides: Partial<Config> = {}): Config => ({ ...loadConfig({}), requestIntervalMs: 0, maxRetries: 0, timeoutMs: 1000, ...overrides });
const json = (data: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', ...init.headers } });
const fetcher = (handler: (url: URL, init?: RequestInit) => Response | Promise<Response>): typeof fetch => (async (input, init) => handler(new URL(String(input)), init)) as typeof fetch;
const code = (expected: string) => (error: unknown) => error instanceof ForumError && error.code === expected;
const id = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';

test('only fixed-origin GET read routes can reach the network', async () => {
  const seen: string[] = [];
  const client = new ForumHttpClient(config(), fetcher((url, init) => {
    seen.push(url.href);
    assert.equal(url.origin, 'https://api.bugbounty.forum');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal((init?.headers as Record<string, string>).Accept, 'application/json');
    assert(!('Authorization' in (init?.headers as Record<string, string>)));
    return json([]);
  }));
  for (const route of ['/posts', '/posts/' + id, '/posts/' + id + '/comments', '/flairs', '/users/a1b2c3d4', '/users/a1b2c3d4/posts', '/users/a1b2c3d4/comments']) await client.get(route);
  for (const route of ['https://evil.example', '//evil.example/posts', '/posts/../admin', '/posts?x=y', '/posts#fragment', '/posts/%2e%2e/admin', '/users/me', '/posts/' + id + '/vote', '/posts/' + id + '/comments/']) await assert.rejects(client.get(route), code('INVALID_URL'));
  await assert.rejects(client.get('/posts', { api_key: 'secret' }), code('INVALID_ARGUMENT'));
  await assert.rejects(client.get('/posts', { page: Number.NaN }), code('INVALID_ARGUMENT'));
  assert.equal(seen.length, 7);
});

test('queries are encoded once and cache keys normalize argument order', async () => {
  let count = 0;
  const client = new ForumHttpClient(config(), fetcher(url => {
    count++;
    assert.equal(url.searchParams.get('search'), 'xss & a=b # fragment');
    assert.equal(url.searchParams.get('page'), '1');
    return json({ posts: [] });
  }));
  await client.get('/posts', { search: 'xss & a=b # fragment', page: 1 });
  const cached = await client.get('/posts', { page: 1, search: 'xss & a=b # fragment' });
  assert.equal(cached.cacheHit, true);
  assert.equal(count, 1);
});

test('memory cache keeps original fetchedAt, clones records, expires and supports fresh', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ cacheTtlMs: 30 }), fetcher(() => json({ ordinal: ++count, nested: { untouched: true } })));
  const first = await client.get('/posts');
  (first.data as { nested: { untouched: boolean } }).nested.untouched = false;
  const second = await client.get('/posts');
  assert.equal(second.cacheHit, true);
  assert.equal(second.fetchedAt, first.fetchedAt);
  assert.equal((second.data as { nested: { untouched: boolean } }).nested.untouched, true);
  assert.equal((await client.get('/posts', {}, { fresh: true })).cacheHit, false);
  assert.equal(count, 2);
  await delay(40);
  assert.equal((await client.get('/posts')).cacheHit, false);
  assert.equal(count, 3);
});

test('LRU cache stays bounded, disabled cache remains empty, clear does not repopulate pending work', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ maxCacheEntries: 2 }), fetcher(() => json({ ordinal: ++count })));
  await client.get('/posts'); await client.get('/flairs'); await client.get('/posts'); await client.get('/users/a1b2c3d4');
  await client.get('/flairs');
  assert.equal(count, 4);
  assert.equal(client.status().cacheEntries, 2);
  assert.equal(client.clearCache().clearedEntries, 2);
  assert.equal(client.status().cacheEntries, 0);
  const disabled = new ForumHttpClient(config({ cacheTtlMs: 0 }), fetcher(() => json({})));
  await disabled.get('/posts'); await disabled.get('/posts');
  assert.equal(disabled.status().networkRequests, 2);
  assert.equal(disabled.status().cacheEntries, 0);
  let release!: () => void;
  const pendingClient = new ForumHttpClient(config(), fetcher(async () => { await new Promise<void>(resolve => { release = resolve; }); return json({}); }));
  const pending = pendingClient.get('/posts');
  await delay(0); pendingClient.clearCache(); release(); await pending;
  assert.equal(pendingClient.status().cacheEntries, 0);
});

test('concurrent duplicate reads share one request and distinct reads are serially paced', async () => {
  const starts: number[] = [];
  let active = 0;
  let maxActive = 0;
  const client = new ForumHttpClient(config({ requestIntervalMs: 25 }), fetcher(async () => {
    starts.push(Date.now()); active++; maxActive = Math.max(maxActive, active);
    await delay(10); active--; return json({});
  }));
  await Promise.all([client.get('/posts'), client.get('/posts'), client.get('/flairs'), client.get('/users/a1b2c3d4')]);
  assert.equal(starts.length, 3);
  assert.equal(client.status().deduplicatedRequests, 1);
  assert.equal(maxActive, 1);
  for (let i = 1; i < starts.length; i++) assert(starts[i]! - starts[i - 1]! >= 22);
});

test('HTTP errors have distinct stable codes without exposing response bodies', async () => {
  for (const [status, expected] of [[404, 'NOT_FOUND'], [401, 'LOGIN_REQUIRED'], [403, 'ACCESS_DENIED'], [422, 'HTTP_ERROR'], [500, 'UPSTREAM_UNAVAILABLE']] as const) {
    const client = new ForumHttpClient(config(), fetcher(() => json({ secret: 'private-response-data' }, { status })));
    try { await client.get('/posts'); assert.fail('expected failure'); }
    catch (error) { assert(code(expected)(error)); assert(!JSON.stringify(errorDetails(error)).includes('private-response-data')); }
  }
});

test('redirects are rejected instead of following arbitrary destinations', async () => {
  const client = new ForumHttpClient(config(), fetcher(() => new Response('', { status: 302, headers: { location: 'https://evil.example/credentials' } })));
  await assert.rejects(client.get('/posts'), code('UNSAFE_REDIRECT'));
  assert.equal(client.status().networkRequests, 1);
});

test('HTML challenges, invalid JSON and invalid UTF-8 are never successful data', async () => {
  for (const response of [new Response('<html>Just a moment</html>', { headers: { 'content-type': 'text/html' } }), new Response('{}')]) {
    const client = new ForumHttpClient(config(), fetcher(() => response));
    await assert.rejects(client.get('/posts'), code('UNEXPECTED_CONTENT'));
  }
  const malformed = new ForumHttpClient(config(), fetcher(() => new Response('{oops', { headers: { 'content-type': 'application/json' } })));
  await assert.rejects(malformed.get('/posts'), code('INVALID_JSON'));
  const invalidUtf8 = new ForumHttpClient(config(), fetcher(() => new Response(new Uint8Array([0xff]), { headers: { 'content-type': 'application/json' } })));
  await assert.rejects(invalidUtf8.get('/posts'), code('INVALID_JSON'));
});

test('response byte limits cover declared lengths and streamed content', async () => {
  const declared = new ForumHttpClient(config({ maxResponseBytes: 10 }), fetcher(() => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '100' } })));
  await assert.rejects(declared.get('/posts'), code('RESPONSE_TOO_LARGE'));
  const encoder = new TextEncoder();
  const streamed = new ForumHttpClient(config({ maxResponseBytes: 10 }), fetcher(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('{"long":')); controller.enqueue(encoder.encode('"123456789012345"}')); controller.close(); } }), { headers: { 'content-type': 'application/json' } })));
  await assert.rejects(streamed.get('/posts'), code('RESPONSE_TOO_LARGE'));
});

test('timeout bounds both fetch and a stalled body and releases the queue', async () => {
  const fetchTimeout = new ForumHttpClient(config({ timeoutMs: 25 }), fetcher(() => new Promise<Response>(() => {})));
  await assert.rejects(fetchTimeout.get('/posts'), code('TIMEOUT'));
  let first = true;
  const bodyTimeout = new ForumHttpClient(config({ timeoutMs: 25 }), fetcher(() => {
    if (!first) return json({ recovered: true });
    first = false;
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); } }), { headers: { 'content-type': 'application/json' } });
  }));
  await assert.rejects(bodyTimeout.get('/posts'), code('TIMEOUT'));
  const recovered = await bodyTimeout.get('/flairs');
  assert.deepEqual(recovered.data, { recovered: true });
});

test('retryable 5xx respects short Retry-After and keeps retry count bounded', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ maxRetries: 2 }), fetcher(() => ++count < 3 ? json({}, { status: 503, headers: { 'retry-after': '0.001' } }) : json({ ok: true })));
  assert.deepEqual((await client.get('/posts')).data, { ok: true });
  assert.equal(count, 3);
  assert.equal(client.status().retries, 2);
  let failures = 0;
  const failing = new ForumHttpClient(config({ maxRetries: 1 }), fetcher(() => { failures++; return json({}, { status: 503, headers: { 'retry-after': '0' } }); }));
  await assert.rejects(failing.get('/posts'), code('UPSTREAM_UNAVAILABLE'));
  assert.equal(failures, 2);
});

test('network failures are retried without exposing fetch errors', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ maxRetries: 1, timeoutMs: 2000 }), fetcher(() => { if (++count === 1) throw new Error('secret-at-network-layer'); return json([]); }));
  assert.deepEqual((await client.get('/posts')).data, []);
  assert.equal(count, 2);
});

test('429 honors short Retry-After and a long Retry-After becomes an immediate shared cooldown', async () => {
  let count = 0;
  const short = new ForumHttpClient(config({ maxRetries: 1 }), fetcher(() => ++count === 1 ? json({}, { status: 429, headers: { 'retry-after': '0.01' } }) : json([])));
  assert.deepEqual((await short.get('/posts')).data, []);
  assert.equal(count, 2);
  const long = new ForumHttpClient(config({ maxRetries: 3 }), fetcher(() => json({}, { status: 429, headers: { 'retry-after': '120' } })));
  const start = Date.now();
  await assert.rejects(long.get('/posts'), (error: unknown) => error instanceof ForumError && error.code === 'RATE_LIMITED' && error.details?.retryAfterMs === 120000);
  await assert.rejects(long.get('/flairs'), code('RATE_LIMITED'));
  assert.equal(long.status().networkRequests, 1);
  assert(Date.now() - start < 1000);
});

test('non-retryable responses are never repeated and failed results are not cached', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ maxRetries: 3 }), fetcher(() => { count++; return json({}, { status: 403 }); }));
  await assert.rejects(client.get('/posts'), code('ACCESS_DENIED'));
  await assert.rejects(client.get('/posts'), code('ACCESS_DENIED'));
  assert.equal(count, 2);
  assert.equal(client.status().cacheEntries, 0);
});

test('503 Retry-After protects subsequent tool requests with a shared upstream cooldown', async () => {
  const client = new ForumHttpClient(config({ maxRetries: 3 }), fetcher(() => json({}, { status: 503, headers: { 'retry-after': '60' } })));
  await assert.rejects(client.get('/posts'), (error: unknown) => error instanceof ForumError && error.code === 'UPSTREAM_UNAVAILABLE' && error.details?.retryAfterMs === 60_000);
  await assert.rejects(client.get('/flairs'), code('UPSTREAM_UNAVAILABLE'));
  assert.equal(client.status().networkRequests, 1);
  assert(client.status().retryAfterMs > 59_000);
});


test('429 typed JSON retry_after supplies seconds without leaking message/action', async () => {
  const long = new ForumHttpClient(config({ maxRetries: 3 }), fetcher(() => json({ detail: { retry_after: 120.5, message: 'private-rate-message', action: 'private-rate-action' } }, { status: 429 })));
  const start = Date.now();
  try { await long.get('/posts'); assert.fail('expected rate limit'); }
  catch (error) {
    assert(error instanceof ForumError);
    assert.equal(error.code, 'RATE_LIMITED');
    assert.equal(error.details?.retryAfterMs, 120500);
    assert(!JSON.stringify(errorDetails(error)).includes('private-rate-'));
  }
  await assert.rejects(long.get('/flairs'), code('RATE_LIMITED'));
  assert.equal(long.status().networkRequests, 1);
  assert(Date.now() - start < 1000);
  let count = 0;
  const short = new ForumHttpClient(config({ maxRetries: 1 }), fetcher(() => ++count === 1 ? json({ detail: { retry_after: 0.01, message: 'secret' } }, { status: 429 }) : json({ ok: true })));
  assert.deepEqual((await short.get('/posts')).data, { ok: true });
  assert.equal(count, 2);
});

test('429 Retry-After header wins over JSON body and invalid typed values use bounded defaults', async () => {
  let count = 0;
  const header = new ForumHttpClient(config({ maxRetries: 1 }), fetcher(() => ++count === 1 ? json({ detail: { retry_after: 120 } }, { status: 429, headers: { 'retry-after': '0' } }) : json([])));
  assert.deepEqual((await header.get('/posts')).data, []);
  assert.equal(count, 2);
  for (const value of ['120', -1, null, { value: 120 }]) {
    const invalid = new ForumHttpClient(config(), fetcher(() => json({ detail: { retry_after: value } }, { status: 429 })));
    await assert.rejects(invalid.get('/posts'), (error: unknown) => error instanceof ForumError && error.code === 'RATE_LIMITED' && error.details?.retryAfterMs === 1000);
  }
});

test('429 JSON body remains subject to byte limits and complete-request timeout', async () => {
  const huge = new ForumHttpClient(config({ maxResponseBytes: 10 }), fetcher(() => json({ detail: { retry_after: 120, message: 'do-not-return-this' } }, { status: 429 })));
  await assert.rejects(huge.get('/posts'), (error: unknown) => error instanceof ForumError && error.code === 'RATE_LIMITED' && error.details?.retryAfterMs === 1000 && !JSON.stringify(errorDetails(error)).includes('do-not-return-this'));
  const stalled = new ForumHttpClient(config({ timeoutMs: 25 }), fetcher(() => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"detail":')); } }), { status: 429, headers: { 'content-type': 'application/json' } })));
  await assert.rejects(stalled.get('/posts'), code('TIMEOUT'));
  assert.equal(stalled.status().cacheEntries, 0);
});

test('32 MiB aggregate serialized-byte cache budget evicts LRU and releases accounting', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ maxCacheEntries: 100 }), fetcher(() => { count++; return json({ text: 'λ'.repeat(200) }); }));
  assert.equal(MAX_CACHE_BYTES, 32 * 1024 * 1024);
  assert.equal(client.status().maxCacheBytes, MAX_CACHE_BYTES);
  await client.get('/posts', { page: 1 });
  const firstBytes = client.status().cacheBytes;
  assert(firstBytes > 400);
  // Lower only the private test bound; production remains fixed at 32 MiB.
  (client as unknown as { maxCacheBytes: number }).maxCacheBytes = firstBytes * 2;
  await client.get('/posts', { page: 2 });
  assert.equal(client.status().cacheEntries, 2);
  await client.get('/posts', { page: 3 });
  assert.equal(client.status().cacheEntries, 2);
  assert(client.status().cacheBytes <= firstBytes * 2);
  await client.get('/posts', { page: 1 });
  assert.equal(count, 4);
  await client.get('/posts', { page: 1 });
  assert.equal(count, 4);
  client.clearCache();
  assert.equal(client.status().cacheBytes, 0);
});

test('single responses exceeding cache byte budget are returned live and never retained', async () => {
  let count = 0;
  const client = new ForumHttpClient(config(), fetcher(() => { count++; return json({ text: 'public result' }); }));
  (client as unknown as { maxCacheBytes: number }).maxCacheBytes = 10;
  assert.deepEqual((await client.get('/posts')).data, { text: 'public result' });
  assert.equal(client.status().cacheEntries, 0);
  assert.equal(client.status().cacheBytes, 0);
  await client.get('/posts');
  assert.equal(count, 2);
});

test('expired byte-accounted cache entries are removed before failed refreshes', async () => {
  let count = 0;
  const client = new ForumHttpClient(config({ cacheTtlMs: 1 }), fetcher(() => ++count === 1 ? json({ ok: true }) : json({}, { status: 403 })));
  await client.get('/posts');
  assert(client.status().cacheBytes > 0);
  await delay(5);
  await assert.rejects(client.get('/posts'), code('ACCESS_DENIED'));
  assert.equal(client.status().cacheBytes, 0);
  assert.equal(client.status().cacheEntries, 0);
});
