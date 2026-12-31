import { parsePublishRequest } from "./publishRequest"
import { resolvePrice } from "../offerRules"
import { roundPrice } from "./pricing"
import type { EldoradoItem } from "../destinations/eldorado/destination"
import type { EldoradoGame, OfferAttribute } from "../destinations/eldorado/library"
import { DEFAULT_ELDORADO_DELIVERY, isEldoradoDelivery } from "../destinations/eldorado/offer"
import type { EldoradoSettings } from "../destinations/eldorado/destination"

/**
 * POST /api/auto/eldorado body: the SAME items/settings as /api/auto/publish (same server checks: images, banned words,
 * price), plus per item the FunPay category + parameters (for the Eldorado game and details) and the user's Eldorado
 * game picks { [categoryId]: { gameId, name } }.
 */
export function parseEldoradoRequest(body: unknown): { error: string } | { items: EldoradoItem[]; settings: EldoradoSettings; picks: Record<string, EldoradoGame> } {
  // Eldorado does not need the GameBoost game: a placeholder passes the shared checks (images, banned words, price).
  const withGame = body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)
    ? { ...(body as object), items: ((body as { items: Record<string, unknown>[] }).items).map(forSharedChecks) }
    : body
  const base = parsePublishRequest(withGame)
  if ("error" in base) return base
  const raw = ((body as { items?: Record<string, unknown>[] }).items || []) as Record<string, unknown>[]
  const byRef = new Map(raw.map(r => [String(r.ref), r]))
  const items: EldoradoItem[] = []
  for (const it of base.items) {
    const r = byRef.get(it.ref) || {}
    const resolved = resolvePrice(it.priceInput, it.sourcePrice !== undefined ? String(it.sourcePrice) : undefined)
    if (resolved.error) return { error: `${it.title.slice(0, 40)}: ${resolved.error}` }
    const params: Record<string, string> = {}
    if (r.params && typeof r.params === "object") for (const [k, v] of Object.entries(r.params as Record<string, unknown>)) if (typeof v === "string") params[k.slice(0, 100)] = v.slice(0, 300)
    items.push({
      ref: it.ref, link: it.link, seller: it.seller, title: it.title, description: it.description,
      images: Array.isArray(r.images) ? (r.images as unknown[]).filter((u): u is string => typeof u === "string" && /^https:\/\//i.test(u)).slice(0, 10) : it.images,
      price: roundPrice(resolved.value!).value, priceInput: it.priceInput,
      categoryId: typeof r.categoryId === "string" ? r.categoryId : undefined,
      category: typeof r.category === "string" ? r.category : undefined,
      gameNames: it.game.id > 0 ? [it.game.name] : [],
      params,
      eldorado: reviewedDetails(r.eldorado),
    })
  }
  const picks: Record<string, EldoradoGame> = {}
  const p = (body as { eldoradoPicks?: Record<string, { gameId?: unknown; name?: unknown }> }).eldoradoPicks
  if (p && typeof p === "object") for (const [cat, g] of Object.entries(p)) if (g && typeof g.gameId === "string" && g.gameId) picks[cat] = { gameId: g.gameId, name: String(g.name || g.gameId) }
  const d = (body as { settings?: { eldoradoDelivery?: unknown } }).settings?.eldoradoDelivery
  if (d !== undefined && !isEldoradoDelivery(d)) return { error: "Eldorado delivery time must be 20 minutes or 1 day" }
  return { items, settings: { ...base.settings, eldoradoDelivery: isEldoradoDelivery(d) ? d : DEFAULT_ELDORADO_DELIVERY }, picks }
}

function reviewedDetails(x: unknown): EldoradoItem["eldorado"] {
  const e = x as { gameId?: unknown; attributes?: unknown; tradeEnvironmentId?: unknown } | undefined
  if (!e || typeof e.gameId !== "string" || !Array.isArray(e.attributes)) return undefined
  const attributes = (e.attributes as Record<string, unknown>[]).slice(0, 60).flatMap((a): OfferAttribute[] => {
    if (typeof a?.id !== "string") return []
    if (a.type === "Numeric" && typeof a.value === "number") return [{ id: a.id, type: "Numeric" as const, value: a.value }]
    if (a.type === "Select" && Array.isArray(a.values)) return [{ id: a.id, type: "Select" as const, values: (a.values as unknown[]).map(String).slice(0, 50) }]
    return []
  })
  return { gameId: e.gameId, attributes, ...(typeof e.tradeEnvironmentId === "string" && e.tradeEnvironmentId ? { tradeEnvironmentId: e.tradeEnvironmentId.slice(0, 40) } : {}) }
}

/** Eldorado differs from GameBoost in two shared checks: no GameBoost game needed, imgur screenshots allowed (uploaded). */
function forSharedChecks(it: Record<string, unknown>) {
  if (!it || typeof it !== "object") return it
  const out: Record<string, unknown> = { ...it }
  if (!out.game) out.game = { id: -1, slug: "eldorado-only", name: String(it.category || "") }
  if (Array.isArray(it.images)) out.images = (it.images as unknown[]).map(u => (typeof u === "string" && /^https:\/\/([\w-]+\.)*imgur\.com\//i.test(u) ? "https://eldorado-upload.invalid/imgur.png" : u))
  return out
}
