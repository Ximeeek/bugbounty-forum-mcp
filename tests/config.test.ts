import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { errorDetails, ForumError } from '../src/errors.js';

test('config defaults are anonymous, paced and bounded', () => {
  assert.deepEqual(loadConfig({}), {
    requestIntervalMs: 1000, timeoutMs: 20000, cacheTtlMs: 30000, maxRetries: 2,
    maxResponseBytes: 4 * 1024 * 1024, maxCacheEntries: 100,
    userAgent: 'bugbounty-forum-mcp/0.1.0 (read-only public research)',
  });
});
test('supported settings parse without leaking unrelated environment', () => {
  const config = loadConfig({ BBF_REQUEST_INTERVAL_MS: '250', BBF_TIMEOUT_MS: '5000', BBF_CACHE_TTL_MS: '0', BBF_MAX_RETRIES: '0', BBF_MAX_RESPONSE_BYTES: '65536', BBF_MAX_CACHE_ENTRIES: '0', BBF_USER_AGENT: 'research-reader/1', BBF_API_URL: 'https://example.com', SECRET_TOKEN: 'do-not-return' });
  assert.equal(config.requestIntervalMs, 250);
  assert.equal(config.timeoutMs, 5000);
  assert.equal(config.cacheTtlMs, 0);
  assert.equal(config.maxRetries, 0);
  assert.equal(config.maxResponseBytes, 65536);
  assert.equal(config.maxCacheEntries, 0);
  assert.equal(config.userAgent, 'research-reader/1');
  assert(!JSON.stringify(config).includes('example.com'));
  assert(!JSON.stringify(config).includes('do-not-return'));
});
test('invalid, fractional, unsafe and out-of-range config is rejected', () => {
  for (const [key, value] of [['BBF_REQUEST_INTERVAL_MS', '0'], ['BBF_TIMEOUT_MS', '-1'], ['BBF_MAX_RETRIES', '4'], ['BBF_MAX_RETRIES', '1.5'], ['BBF_MAX_RESPONSE_BYTES', '9007199254740993'], ['BBF_CACHE_TTL_MS', 'nan'], ['BBF_MAX_CACHE_ENTRIES', '501'], ['BBF_USER_AGENT', 'agent\r\nAuthorization: secret']]) {
    assert.throws(() => loadConfig({ [key!]: value }), (error: unknown) => error instanceof ForumError && error.code === 'INVALID_CONFIG');
  }
});
test('errors expose stable safe details and redact unexpected exceptions', () => {
  assert.deepEqual(errorDetails(new ForumError('NOT_FOUND', 'Missing', { status: 404 })), { code: 'NOT_FOUND', message: 'Missing', details: { status: 404 } });
  assert(!JSON.stringify(errorDetails(new Error('secret-token'))).includes('secret-token'));
});
