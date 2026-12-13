/**
 * Eldorado seller API login (https://support.eldorado.gg/en/articles/16127288-how-the-seller-api-works):
 *   POST https://www.eldorado.gg/api/authentication/seller/token   JSON { clientId, clientSecret }
 *   -> a short-lived access token (15 min), sent as "Authorization: Bearer <token>".
 * Checked against the live endpoint without real credentials: {} -> 400 "invalid values: ClientId, ClientSecret";
 * { clientId, clientSecret } with fake values -> 401 "Authentication failed." (so the body shape is right).
 *
 * The Client ID / Client secret live ONLY in env (ELDORADO_CLIENT_ID / ELDORADO_CLIENT_SECRET). Never logged or returned.
 * There is NO test environment at Eldorado: everything except reads changes the live account.
 */

export const ELDORADO_BASE = "https://www.eldorado.gg"
export const TOKEN_PATH = "/api/authentication/seller/token"
const TOKEN_LIFETIME_MS = 15 * 60_000
const REFRESH_MARGIN_MS = 60_000

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

export class EldoradoAuthError extends Error {}

export function eldoradoCredentials(env: Record<string, string | undefined> = process.env) {
  const clientId = env.ELDORADO_CLIENT_ID?.trim()
  const clientSecret = env.ELDORADO_CLIENT_SECRET?.trim()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

/** The token from the response, whatever Eldorado calls the field. */
export function tokenFromResponse(body: unknown): { token: string; expiresInMs?: number } | null {
  if (!body || typeof body !== "object") return null
  const b = body as Record<string, unknown>
  const inner = (b.data && typeof b.data === "object" ? b.data : b) as Record<string, unknown>
  const token = [inner.accessToken, inner.access_token, inner.token, inner.idToken].find(t => typeof t === "string" && t.length > 10) as string | undefined
  if (!token) return null
  const exp = Number(inner.expiresIn ?? inner.expires_in)
  return { token, expiresInMs: Number.isFinite(exp) && exp > 0 ? exp * 1000 : undefined }
}

/** Token cache per server instance (a token only lives 15 minutes, so losing it on a cold start costs one login). */
export class EldoradoAuth {
  private cached: { token: string; until: number } | null = null
  constructor(
    private creds: { clientId: string; clientSecret: string },
    private fetcher: FetchLike = (u, i) => fetch(u, i) as unknown as ReturnType<FetchLike>,
    private now: () => number = Date.now
  ) {}

  async token(): Promise<string> {
    if (this.cached && this.cached.until - REFRESH_MARGIN_MS > this.now()) return this.cached.token
    const res = await this.fetcher(`${ELDORADO_BASE}${TOKEN_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ clientId: this.creds.clientId, clientSecret: this.creds.clientSecret }),
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try {
        const j = JSON.parse(text) as { messages?: string[] }
        if (j.messages?.length) msg = `${msg}: ${j.messages.join("; ")}`
      } catch {
        /* not JSON */
      }
      throw new EldoradoAuthError(res.status === 401 ? `Eldorado refused the credentials (${msg}). Check ELDORADO_CLIENT_ID / ELDORADO_CLIENT_SECRET and that they have not expired or been revoked.` : `Eldorado login failed (${msg})`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text.trim().length > 10 && !text.includes("<") ? { token: text.trim().replace(/^"|"$/g, "") } : null
    }
    const t = tokenFromResponse(parsed)
    if (!t) throw new EldoradoAuthError("Eldorado login answered, but no access token was found in the response")
    this.cached = { token: t.token, until: this.now() + (t.expiresInMs ?? TOKEN_LIFETIME_MS) }
    return t.token
  }
}
