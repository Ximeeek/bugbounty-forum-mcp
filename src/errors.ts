/** Stable, JSON-safe failures; upstream bodies and credentials are never exposed. */
export class ForumError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ForumError';
    this.code = code;
    this.details = details;
  }
}

export function errorDetails(error: unknown): { code: string; message: string; details?: Record<string, unknown> } {
  if (error instanceof ForumError) return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  // Unexpected library errors can include headers, tokens, local paths or response bodies.
  return { code: 'INTERNAL_ERROR', message: 'An unexpected internal error occurred. Check the server installation and retry.' };
}
