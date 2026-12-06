import { ForumError } from './errors.js';

export type Config = {
  requestIntervalMs: number;
  timeoutMs: number;
  cacheTtlMs: number;
  maxRetries: number;
  maxResponseBytes: number;
  maxCacheEntries: number;
  userAgent: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  function integer(name: string, fallback: number, min: number, max: number): number {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (!/^\d+$/.test(raw)) throw new ForumError('INVALID_CONFIG', name + ' must be an integer.', { setting: name, min, max });
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new ForumError('INVALID_CONFIG', name + ' is outside the supported range.', { setting: name, min, max });
    return value;
  }
  const userAgent = env.BBF_USER_AGENT?.trim() || 'bugbounty-forum-mcp/0.1.0 (read-only public research)';
  if (userAgent.length > 256 || /[\x00-\x1f\x7f]/.test(userAgent)) throw new ForumError('INVALID_CONFIG', 'BBF_USER_AGENT must be at most 256 characters without control characters.', { setting: 'BBF_USER_AGENT' });
  return {
    requestIntervalMs: integer('BBF_REQUEST_INTERVAL_MS', 1000, 100, 60_000),
    timeoutMs: integer('BBF_TIMEOUT_MS', 20_000, 1000, 120_000),
    cacheTtlMs: integer('BBF_CACHE_TTL_MS', 30_000, 0, 300_000),
    maxRetries: integer('BBF_MAX_RETRIES', 2, 0, 3),
    maxResponseBytes: integer('BBF_MAX_RESPONSE_BYTES', 4 * 1024 * 1024, 65_536, 16 * 1024 * 1024),
    maxCacheEntries: integer('BBF_MAX_CACHE_ENTRIES', 100, 0, 500),
    userAgent,
  };
}
