import { ELDORADO_BASE, type EldoradoAuth, type FetchLike } from "./auth"

/**
 * Small Eldorado Seller API client (paths from the OpenAPI description, v1 only).
 * The spec marks a `swagger: "Swager request"` header as required; calls go without it first and are retried once
 * with it only if Eldorado's 400 mentions it. Never logs the token.
 * Draft = created then PAUSED straight away (Eldorado has no draft state); "List immediately" = created and left active
 * (user 2026-12-03; until then every offer was paused while testing).
 */

export const OFFERS = "/api/v1/account-management/me/offers"
export type ApiReply = { status: number; ok: boolean; json?: unknown; text: string; messages: string[] }

export function messagesOf(json: unknown, text: string): string[] {
  const j = json as { messages?: unknown; title?: unknown; detail?: unknown; errors?: Record<string, unknown> } | undefined
  const out: string[] = []
  if (Array.isArray(j?.messages)) out.push(...j!.messages.map(String))
  if (j?.errors && typeof j.errors === "object") for (const [k, v] of Object.entries(j.errors)) out.push(`${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
  if (!out.length && typeof j?.detail === "string") out.push(j.detail)
  if (!out.length && typeof j?.title === "string") out.push(j.title)
  if (!out.length && text && !text.trimStart().startsWith("<")) out.push(text.slice(0, 300))
  return out
}

export class EldoradoClient {
  constructor(private auth: EldoradoAuth, private fetcher: FetchLike) {}

  async call(method: string, path: string, body?: unknown): Promise<ApiReply> {
    const send = async (withSwagger: boolean) => {
      const headers: Record<string, string> = { authorization: `Bearer ${await this.auth.token()}`, accept: "application/json" }
      if (body !== undefined) headers["content-type"] = "application/json"
      if (withSwagger) headers.swagger = "Swager request"
      const res = await this.fetcher(`${ELDORADO_BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
      const text = await res.text()
      let json: unknown
      try {
        json = text ? JSON.parse(text) : undefined
      } catch {
        /* not JSON */
      }
      return { status: res.status, ok: res.ok, json, text, messages: res.ok ? [] : messagesOf(json, text) }
    }
    const first = await send(false)
    if (first.status === 400 && /swagger/i.test(first.text)) return send(true)
    return first
  }

  getMyOffer = (id: string) => this.call("GET", `${OFFERS}/${encodeURIComponent(id)}`)
  pause = (id: string) => this.call("PUT", `${OFFERS}/${encodeURIComponent(id)}/pause`)

  resume = (id: string) => this.call("PUT", `${OFFERS}/${encodeURIComponent(id)}/resume`)

  /** Create; with `pause` also pause at once (= draft). If that pause fails the caller MUST show it loudly: the offer is on sale. */
  async create(body: Record<string, unknown>, pause: boolean) {
    const created = await this.call("POST", OFFERS, body)
    const id = (created.json as { id?: string } | undefined)?.id
    if (!created.ok || !id) return { created, id: undefined, paused: undefined }
    if (!pause) return { created, id, paused: undefined }
    const paused = await this.pause(id)
    return { created, id, paused }
  }

  /** Create + pause (used by the /eldorado test form). */
  createPaused = (body: Record<string, unknown>) => this.create(body, true)
}
