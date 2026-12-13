import { ELDORADO_BASE, type EldoradoAuth, type FetchLike } from "./auth"

/**
 * Find and download Eldorado's seller API description (Swagger / OpenAPI JSON) with the seller's access token.
 * READ-ONLY: only GET requests. Used once to learn the exact offer fields before any offer code is written.
 * The Swagger page is at /swagger/seller/index.html; the JSON's address is read from that page (or its
 * swagger-initializer.js), with common locations as a fallback.
 */

export const SPEC_CANDIDATES = [
  "/swagger/seller/swagger.json",
  "/swagger/seller/v1/swagger.json",
  "/swagger/seller/v2/swagger.json",
  "/swagger/v1/swagger.json",
  "/swagger/seller-api/swagger.json",
]

export type SpecAttempt = { url: string; status: number | string; note?: string }

/** Seller endpoints from Eldorado's 2026-11-27 newsletter that are about API access/docs (new v1 path first, old as fallback). */
export const DOCS_ENDPOINTS = [
  "/api/v1/orders/me/seller-api-eligibility",
  "/api/orders/me/sellerApiEligibility",
  "/api/v1/orders/me/seller-api-docs",
  "/api/orders/me/sellerApiDocs",
]

/** Short, single-line preview of an answer for the page (no secrets are expected in these answers). */
export const preview = (text: string, max = 400) => text.replace(/\s+/g, " ").trim().slice(0, max)

/** JSON addresses mentioned in a Swagger UI page or its initializer script. */
export function specUrlsIn(text: string, pageUrl: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/["'(]([^"'()\s]*?\.json(?:\?[^"'()\s]*)?)["')]/g)) {
    try {
      const u = new URL(m[1], pageUrl)
      if (/eldorado\.gg$/i.test(u.hostname) && !out.includes(u.href)) out.push(u.href)
    } catch {
      /* not a URL */
    }
  }
  return out
}

const isSpec = (j: unknown) => !!j && typeof j === "object" && ("openapi" in (j as object) || "swagger" in (j as object)) && "paths" in (j as object)

export async function fetchSellerSpec(auth: EldoradoAuth, fetcher: FetchLike): Promise<{ url?: string; spec?: unknown; attempts: SpecAttempt[] }> {
  const token = await auth.token()
  const headers = { authorization: `Bearer ${token}`, accept: "application/json, text/html;q=0.9, */*;q=0.8" }
  const attempts: SpecAttempt[] = []
  const get = async (url: string) => {
    try {
      const res = await fetcher(url, { method: "GET", headers })
      const text = await res.text()
      attempts.push({ url, status: res.status })
      return { ok: res.ok, text }
    } catch (e) {
      attempts.push({ url, status: "error", note: e instanceof Error ? e.message.slice(0, 100) : "error" })
      return { ok: false, text: "" }
    }
  }

  // 0. the seller API's own eligibility / docs endpoints (may return the description, or where it is)
  const candidates: string[] = []
  for (const p of DOCS_ENDPOINTS) {
    const url = `${ELDORADO_BASE}${p}`
    const r = await get(url)
    const a = attempts[attempts.length - 1]
    if (!r.text) continue
    a.note = preview(r.text)
    if (!r.ok) continue
    try {
      const j = JSON.parse(r.text)
      if (isSpec(j)) return { url, spec: j, attempts }
    } catch {
      /* not JSON: may be a page or a link */
    }
    candidates.push(...specUrlsIn(r.text, url))
    for (const m of r.text.matchAll(/https:\/\/[^\s"'<>]*eldorado\.gg[^\s"'<>]*/g)) if (!candidates.includes(m[0])) candidates.push(m[0])
  }

  // 1. read the Swagger UI page (and its initializer) for the real JSON address
  const page = `${ELDORADO_BASE}/swagger/seller/index.html`
  const ui = await get(page)
  if (ui.ok) {
    candidates.push(...specUrlsIn(ui.text, page))
    for (const m of ui.text.matchAll(/src=["']([^"']*swagger-initializer[^"']*\.js)["']/g)) {
      const js = new URL(m[1], page).href
      const init = await get(js)
      if (init.ok) candidates.push(...specUrlsIn(init.text, js))
    }
  }
  // 2. the usual places
  for (const p of SPEC_CANDIDATES) {
    const u = `${ELDORADO_BASE}${p}`
    if (!candidates.includes(u)) candidates.push(u)
  }

  for (const url of candidates) {
    const r = await get(url)
    if (!r.ok) continue
    try {
      const j = JSON.parse(r.text)
      if (isSpec(j)) return { url, spec: j, attempts }
      attempts[attempts.length - 1].note = "JSON but not an API description"
    } catch {
      attempts[attempts.length - 1].note = "not JSON"
    }
  }
  return { attempts }
}

/** A short, readable list of the API's operations (for the page), e.g. "POST /api/v1/offers/accounts". */
export function specSummary(spec: unknown): { title?: string; version?: string; operations: string[] } {
  const s = (spec || {}) as { info?: { title?: string; version?: string }; paths?: Record<string, Record<string, { summary?: string }>> }
  const operations: string[] = []
  for (const [path, ops] of Object.entries(s.paths || {})) {
    for (const [method, op] of Object.entries(ops || {})) {
      if (!/^(get|post|put|patch|delete)$/i.test(method)) continue
      operations.push(`${method.toUpperCase()} ${path}${op?.summary ? ` — ${op.summary}` : ""}`)
    }
  }
  return { title: s.info?.title, version: s.info?.version, operations }
}
