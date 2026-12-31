import { findViolations } from "../cleaning/clean"
import { imagePageProblem } from "./imageLinks"
import { descriptionTag, listingProblems, resolvePrice } from "../offerRules"
import { roundPrice, roundingNote } from "./pricing"
import { CREDENTIALS_MAX, DEFAULT_CREDENTIALS_TEMPLATE, renderCredentials } from "./credentials"
import type { PublishItem, PublishSettings } from "../destinations/types"

export const PUBLISH_MAX_ITEMS = 20
const UNITS = ["minutes", "hours", "days"] as const

/**
 * Validate POST /api/auto/publish on the SERVER (the browser's checks are only a convenience):
 * shapes, sizes, at least one usable image, and no banned words left (server knows BLOCKLIST_EXTRA).
 * `settings.listNow` = the user's "List immediately" choice; anything but `true` creates drafts.
 */
export function parsePublishRequest(body: unknown): { error: string } | { items: PublishItem[]; settings: PublishSettings } {
  const b = (body || {}) as { items?: unknown; settings?: Record<string, unknown> }
  if (!Array.isArray(b.items) || !b.items.length) return { error: "No offers selected" }
  if (b.items.length > PUBLISH_MAX_ITEMS) return { error: `At most ${PUBLISH_MAX_ITEMS} offers per publish` }

  const s = b.settings || {}
  const duration = Number(s.deliveryDuration)
  const unit = String(s.deliveryUnit || "")
  if (!Number.isInteger(duration) || duration <= 0) return { error: "Delivery time must be a whole number" }
  if (!(UNITS as readonly string[]).includes(unit)) return { error: "Delivery unit must be minutes, hours or days" }
  const instructions = typeof s.deliveryInstructions === "string" ? s.deliveryInstructions.trim() : ""
  if (instructions.length > 2048) return { error: "Delivery instructions: max 2048 characters" }
  const template = typeof s.credentialsTemplate === "string" ? s.credentialsTemplate : DEFAULT_CREDENTIALS_TEMPLATE
  const credentials = renderCredentials(template, duration, unit as PublishSettings["deliveryUnit"])
  if (credentials.length > CREDENTIALS_MAX) return { error: `Credentials message: max ${CREDENTIALS_MAX} characters` }
  const settings: PublishSettings = {
    listNow: s.listNow === true,
    credentials: credentials || undefined,
    deliveryInstructions: instructions || undefined,
    deliveryDuration: duration,
    deliveryUnit: unit as PublishSettings["deliveryUnit"],
    defaultDescription: typeof s.defaultDescription === "string" ? s.defaultDescription.slice(0, 2000) : undefined,
  }

  const items: PublishItem[] = []
  const seen = new Set<string>()
  for (const [i, raw] of (b.items as Record<string, unknown>[]).entries()) {
    const it = raw || {}
    const str = (k: string) => (typeof it[k] === "string" ? (it[k] as string) : "")
    const game = it.game as PublishItem["game"] | undefined
    const images = Array.isArray(it.images) ? (it.images as unknown[]).filter((u): u is string => typeof u === "string") : []
    const where = `Offer ${i + 1}`
    if (!str("ref") || seen.has(str("ref"))) return { error: `${where}: missing or repeated id` }
    seen.add(str("ref"))
    if (!/^https?:\/\//.test(str("link"))) return { error: `${where}: bad link` }
    if (!str("seller").trim()) return { error: `${where}: no seller code` }
    if (!str("priceInput").trim()) return { error: `${where}: no price` }
    if (!game || typeof game.id !== "number" || !game.slug) return { error: `${where}: no game` }
    const description = str("description").trim() || settings.defaultDescription?.trim() || descriptionTag(str("seller"), str("link"))
    const problems = listingProblems({ title: str("title"), description, imageUrls: images })
    // web pages instead of pictures: GameBoost creates the offer but then refuses to list it (live 2026-12-17)
    const pages = images.map(imagePageProblem).filter((x): x is string => !!x)
    if (images.length && pages.length === images.length) problems.push(`no real picture (${pages[0]})`)
    if (problems.length) return { error: `${where} (${str("title").slice(0, 40)}): ${problems.join("; ")}` }
    const left = [...findViolations(str("title")), ...findViolations(str("description"))]
    if (left.length) return { error: `${where} (${str("title").slice(0, 40)}): still contains ${[...new Set(left.map(v => v.text))].join(", ")}` }
    // Final price: the server resolves it (number or multiplier x source price) and applies the rounding rule.
    const sourcePrice = typeof it.sourcePrice === "number" ? it.sourcePrice : undefined
    const resolved = resolvePrice(str("priceInput").trim(), sourcePrice !== undefined ? String(sourcePrice) : undefined)
    if (resolved.error) return { error: `${where} (${str("title").slice(0, 40)}): ${resolved.error}` }
    const r = roundPrice(resolved.value!)
    const notes = Array.isArray(it.notes) ? (it.notes as unknown[]).map(String) : []
    if (r.rounded) notes.push(roundingNote(r, str("priceInput").trim()))
    items.push({
      ref: str("ref"),
      link: str("link"),
      seller: str("seller").trim(),
      title: str("title"),
      description,
      images,
      // rounded -> send the final number (POST /api/offers then uses it as-is); the input is kept in the sheet NOTE
      priceInput: r.rounded ? String(r.value) : str("priceInput").trim(),
      sourcePrice,
      accountData: it.accountData && typeof it.accountData === "object" ? (it.accountData as Record<string, unknown>) : {},
      defaulted: Array.isArray(it.defaulted) ? (it.defaulted as unknown[]).map(String) : [],
      notes,
      game: { id: game.id, slug: String(game.slug), name: String(game.name || game.slug) },
    })
  }
  return { items, settings }
}
