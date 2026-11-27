/** Exponential backoff + jitter for SSE reconnect — caps storms after outages. */
export function sseReconnectDelayMs(attempt: number, jitter = Math.random()) {
  const base = Math.min(15_000, 700 * 2 ** Math.max(0, attempt));
  const j = Math.min(1, Math.max(0, jitter));
  return base + Math.floor(j * 600);
}
