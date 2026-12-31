/**
 * Google Sheets allows about 60 READ requests per minute per service account (live error 2026-12-17 while preparing 50
 * offers: "Quota exceeded for quota metric 'Read requests' ... per minute per user"). The quota refills every minute, so
 * a 429 is waited out instead of failing the whole batch. Used as the googleapis (gaxios) retryConfig of the sheets client.
 *  - 429 (quota): retried for every method (the request was refused, nothing was written), waits 5, 10, 20, 30 s.
 *  - 5xx / no answer: retried only for reads (GET), so a write that may have landed is never sent twice.
 */
export const QUOTA_WAITS_MS = [5_000, 10_000, 20_000, 30_000]

type RetryErr = {
  response?: { status?: number }
  config?: { method?: string; retryConfig?: { currentRetryAttempt?: number } }
  code?: string
}

export function sheetsShouldRetry(err: RetryErr, waits: number[] = QUOTA_WAITS_MS): boolean {
  const attempt = err.config?.retryConfig?.currentRetryAttempt ?? 0
  if (attempt >= waits.length) return false
  const status = err.response?.status
  const method = (err.config?.method || "GET").toUpperCase()
  if (status === 429) return true
  if (method !== "GET") return false
  if (status && status >= 500) return attempt < 2
  return !err.response && attempt < 2 // network error on a read
}

/** gaxios retryConfig; `waits` is injectable for tests. */
export function makeSheetsRetryConfig(waits: number[] = QUOTA_WAITS_MS) {
  return {
    retry: waits.length,
    shouldRetry: (err: unknown) => sheetsShouldRetry(err as RetryErr, waits),
    retryBackoff: (err: unknown) => {
      const attempt = (err as RetryErr).config?.retryConfig?.currentRetryAttempt ?? 0
      const ms = waits[Math.min(attempt, waits.length - 1)]
      console.warn(`sheets: ${(err as RetryErr).response?.status ?? "no answer"}, retrying in ${ms / 1000}s`)
      return new Promise<void>(resolve => setTimeout(resolve, ms))
    },
  }
}

export const sheetsRetryConfig = makeSheetsRetryConfig()
