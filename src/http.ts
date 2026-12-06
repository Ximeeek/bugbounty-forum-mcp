import { setTimeout as delay } from 'node:timers/promises';
import type { Config } from './config.js';
import { ForumError } from './errors.js';

export type HttpResult = { data: unknown; sourceUrl: string; fetchedAt: string; cacheHit: boolean };
type Cached = { result: HttpResult; expiresAt: number; bytes: number };
/** Aggregate serialized UTF-8 cache payload budget; object heap overhead is additional. */
export const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const ORIGIN = 'https://api.bugbounty.forum';
const PREFIX = '/api';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const READ_PATH = new RegExp('^(?:/flairs|/posts(?:/' + UUID + '(?:/comments)?)?|/users/[0-9a-f]{8}(?:/(?:posts|comments))?)$', 'i');
const QUERY_KEYS = new Set(['sort', 'page', 'page_size', 'search', 'search_type', 'exclude_flair_ids']);
const MAX_RETRY_WAIT_MS = 10_000;

/** Anonymous GET-only client for the same public read routes used by the site. */
export class ForumHttpClient {
  private readonly cache = new Map<string, Cached>();
  private readonly maxCacheBytes = MAX_CACHE_BYTES;
  private cacheBytes = 0;
  private readonly inFlight = new Map<string, Promise<HttpResult>>();
  private tail: Promise<void> = Promise.resolve();
  private lastStarted = 0;
  private rateLimitedUntil = 0;
  private cooldownCode: 'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE' = 'RATE_LIMITED';
  private cacheGeneration = 0;
  private requests = 0;
  private retries = 0;
  private hits = 0;
  private deduplicated = 0;
  private lastSuccessAt: string | null = null;
  constructor(private readonly config: Config, private readonly fetchImpl: typeof fetch = fetch) {}

  async get(path: string, params: Record<string, string | number | undefined> = {}, options: { fresh?: boolean } = {}): Promise<HttpResult> {
    const url = this.url(path, params);
    const key = url.href;
    const old = this.cache.get(key);
    if (!options.fresh && old && old.expiresAt > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, old);
      this.hits++;
      return { ...structuredClone(old.result), cacheHit: true };
    }
    if (old && old.expiresAt <= Date.now()) this.removeCached(key);
    const pending = this.inFlight.get(key);
    if (pending) {
      this.deduplicated++;
      return structuredClone(await pending);
    }
    const generation = this.cacheGeneration;
    const task = this.enqueue(async () => {
      const result = await this.perform(url);
      if (generation === this.cacheGeneration) {
        this.removeCached(key);
        const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
        if (this.config.cacheTtlMs > 0 && this.config.maxCacheEntries > 0 && bytes <= this.maxCacheBytes) {
          this.cache.set(key, { result, expiresAt: Date.now() + this.config.cacheTtlMs, bytes });
          this.cacheBytes += bytes;
          while (this.cache.size > this.config.maxCacheEntries || this.cacheBytes > this.maxCacheBytes) {
            const oldest = this.cache.keys().next().value;
            if (oldest === undefined) break;
            this.removeCached(oldest);
          }
        }
      }
      return result;
    });
    this.inFlight.set(key, task);
    try { return structuredClone(await task); }
    finally { if (this.inFlight.get(key) === task) this.inFlight.delete(key); }
  }

  status() {
    let validEntries = 0;
    for (const item of this.cache.values()) if (item.expiresAt > Date.now()) validEntries++;
    return {
      apiOrigin: ORIGIN, authentication: 'anonymous', transport: 'public_read_api',
      networkRequests: this.requests, retries: this.retries, cacheHits: this.hits,
      deduplicatedRequests: this.deduplicated, inFlightRequests: this.inFlight.size,
      cacheEntries: this.cache.size, validCacheEntries: validEntries,
      cacheBytes: this.cacheBytes, maxCacheBytes: this.maxCacheBytes,
      cacheTtlMs: this.config.cacheTtlMs, maxCacheEntries: this.config.maxCacheEntries,
      requestIntervalMs: this.config.requestIntervalMs, timeoutMs: this.config.timeoutMs,
      maxResponseBytes: this.config.maxResponseBytes, maxRetries: this.config.maxRetries,
      retryAfterMs: Math.max(0, this.rateLimitedUntil - Date.now()),
      lastSuccessAt: this.lastSuccessAt, persistentStorage: false,
    };
  }

  clearCache() {
    const clearedEntries = this.cache.size;
    this.cache.clear();
    this.cacheBytes = 0;
    this.cacheGeneration++;
    return { clearedEntries, cacheEntries: 0, cacheBytes: 0, persistentStorage: false };
  }

  private removeCached(key: string): void {
    const old = this.cache.get(key);
    if (old) { this.cacheBytes -= old.bytes; this.cache.delete(key); }
  }

  private url(path: string, params: Record<string, string | number | undefined>): URL {
    if (!READ_PATH.test(path)) throw new ForumError('INVALID_URL', 'Only supported public forum read routes are allowed.');
    const url = new URL(PREFIX + path, ORIGIN);
    for (const key of Object.keys(params).sort()) {
      const value = params[key];
      if (value === undefined) continue;
      if (!QUERY_KEYS.has(key) || (typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isFinite(value)) || String(value).length > 4096) {
        throw new ForumError('INVALID_ARGUMENT', 'An unsupported or oversized API query parameter was supplied.');
      }
      url.searchParams.set(key, String(value));
    }
    return url;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.tail.then(operation, operation);
    this.tail = task.then(() => undefined, () => undefined);
    return task;
  }

  private async perform(url: URL): Promise<HttpResult> {
    if (this.rateLimitedUntil > Date.now()) throw new ForumError(this.cooldownCode, 'The forum requested a pause before another request.', { retryAfterMs: this.rateLimitedUntil - Date.now() });
    for (let attempt = 0; ; attempt++) {
      const pacingWait = Math.max(0, this.lastStarted + this.config.requestIntervalMs - Date.now());
      if (pacingWait) await delay(pacingWait);
      this.lastStarted = Date.now();
      this.requests++;
      try {
        const data = await this.attempt(url, attempt);
        const fetchedAt = new Date().toISOString();
        this.lastSuccessAt = fetchedAt;
        return { data, sourceUrl: url.href, fetchedAt, cacheHit: false };
      } catch (error) {
        const failure = error instanceof ForumError ? error : new ForumError('NETWORK_ERROR', 'The public forum API could not be reached.');
        const retryable = ['NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM_UNAVAILABLE'].includes(failure.code);
        const suppliedWait = failure.details?.retryAfterMs;
        const waitMs = typeof suppliedWait === 'number' ? suppliedWait : Math.min(1000 * 2 ** attempt, MAX_RETRY_WAIT_MS);
        if (!retryable || attempt >= this.config.maxRetries || waitMs > MAX_RETRY_WAIT_MS) throw failure;
        this.retries++;
        if (waitMs > 0) await delay(Math.ceil(waitMs));
      }
    }
  }

  private async attempt(url: URL, attempt: number): Promise<unknown> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ForumError('TIMEOUT', 'The public forum API did not complete within the configured timeout.', { timeoutMs: this.config.timeoutMs }));
      }, this.config.timeoutMs);
    });
    const operation = (async () => {
      const response = await this.fetchImpl(url, {
        method: 'GET', headers: { Accept: 'application/json', 'User-Agent': this.config.userAgent },
        redirect: 'manual', signal: controller.signal,
      });
      if (controller.signal.aborted) {
        void response.body?.cancel().catch(() => undefined);
        throw new ForumError('TIMEOUT', 'The public forum API request timed out.');
      }
      if (!response.ok) {
        const status = response.status;
        if (status === 429) {
          this.cooldownCode = 'RATE_LIMITED';
          const header = response.headers.get('retry-after');
          let retryAfterMs = this.retryAfter(header, attempt);
          // Establish a conservative cooldown before reading an optional error body.
          this.rateLimitedUntil = Math.max(this.rateLimitedUntil, Date.now() + retryAfterMs);
          if (header === null && /^application\/(?:[\w.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) {
            try {
              const payload = await this.readJson(response, controller.signal);
              if (payload && typeof payload === 'object' && 'detail' in payload) {
                const detail = payload.detail;
                if (detail && typeof detail === 'object' && 'retry_after' in detail) {
                  const seconds = detail.retry_after;
                  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) retryAfterMs = Math.min(seconds * 1000, 7 * 24 * 60 * 60 * 1000);
                }
              }
            } catch (error) {
              // Malformed/oversized error bodies cannot erase the known HTTP limit.
              if (error instanceof ForumError && error.code === 'TIMEOUT') throw error;
            }
          } else { void response.body?.cancel().catch(() => undefined); }
          // The typed field can be shorter than the conservative default.
          this.rateLimitedUntil = Date.now() + retryAfterMs;
          throw new ForumError('RATE_LIMITED', 'The forum rate limit was reached.', { status, retryAfterMs });
        }
        void response.body?.cancel().catch(() => undefined);
        if (status >= 300 && status < 400) throw new ForumError('UNSAFE_REDIRECT', 'The public API attempted an unexpected redirect.', { status });
        if (status === 404) throw new ForumError('NOT_FOUND', 'The requested public forum record was not found.', { status });
        if (status === 401) throw new ForumError('LOGIN_REQUIRED', 'The forum requires authentication for this resource.', { status });
        if (status === 403) throw new ForumError('ACCESS_DENIED', 'The forum denied this public read request.', { status });
        if (status >= 500) {
          const header = response.headers.get('retry-after');
          const retryAfterMs = this.retryAfter(header, attempt);
          if (header !== null) {
            this.rateLimitedUntil = Math.max(this.rateLimitedUntil, Date.now() + retryAfterMs);
            this.cooldownCode = 'UPSTREAM_UNAVAILABLE';
          }
          throw new ForumError('UPSTREAM_UNAVAILABLE', 'The public forum API is temporarily unavailable.', { status, retryAfterMs });
        }
        throw new ForumError('HTTP_ERROR', 'The public forum API returned an unsuccessful response.', { status });
      }
      if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) {
        void response.body?.cancel().catch(() => undefined);
        throw new ForumError('UNEXPECTED_CONTENT', 'Expected JSON from the public API; received another content type. HTML application shells and verification pages are not forum data.', { status: response.status });
      }
      return this.readJson(response, controller.signal);
    })();
    try { return await Promise.race([operation, timeout]); }
    catch (error) {
      if (error instanceof ForumError) throw error;
      if (controller.signal.aborted) throw new ForumError('TIMEOUT', 'The public forum API did not complete within the configured timeout.', { timeoutMs: this.config.timeoutMs });
      throw new ForumError('NETWORK_ERROR', 'The public forum API could not be reached.');
    } finally { if (timer) clearTimeout(timer); }
  }

  private retryAfter(header: string | null, attempt: number): number {
    if (header !== null) {
      const trimmed = header.trim();
      if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
        const ms = Number(trimmed) * 1000;
        if (Number.isFinite(ms)) return Math.min(ms, 7 * 24 * 60 * 60 * 1000);
      }
      const date = Date.parse(trimmed);
      if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), 7 * 24 * 60 * 60 * 1000);
    }
    return Math.min(1000 * 2 ** attempt, MAX_RETRY_WAIT_MS);
  }

  private async readJson(response: Response, signal: AbortSignal): Promise<unknown> {
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > this.config.maxResponseBytes) {
      void response.body?.cancel().catch(() => undefined);
      throw new ForumError('RESPONSE_TOO_LARGE', 'The API response exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ForumError('INVALID_JSON', 'The public API returned an empty JSON response.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const abort = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (signal.aborted) throw new ForumError('TIMEOUT', 'The public forum API timed out while reading its response.');
        if (done) break;
        size += value.byteLength;
        if (size > this.config.maxResponseBytes) {
          await reader.cancel();
          throw new ForumError('RESPONSE_TOO_LARGE', 'The API response exceeds the configured byte limit.', { maxResponseBytes: this.config.maxResponseBytes });
        }
        chunks.push(value);
      }
    } finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new ForumError('INVALID_JSON', 'The public forum API returned malformed JSON.'); }
  }
}
