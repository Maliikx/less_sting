import { buildAccountOffer, ELDORADO_LIMITS, type EldoradoImage } from "./offer"
import { fillAttributes, matchEldoradoGame, type AttrSpec, type EldoradoGame, type LibraryGame } from "./library"
import type { PublishSettings } from "../types"

/**
 * Publish prepared offers to Eldorado (same input as GameBoost: link + price + seller, the rest is automatic):
 *  game (remembered pick > remembered/auto match by name) -> duplicate check by title on our Eldorado offers ->
 *  game details from the FunPay parameters -> up to 5 images uploaded to Eldorado -> create -> PAUSE (testing phase)
 *  -> logged. Every step's dependency is injected (tests run offline).
 */

export type EldoradoItem = {
  ref: string
  link: string
  seller: string
  title: string
  description: string
  images: string[]
  /** Final USD price (already resolved and rounded, same as GameBoost). */
  price: number
  priceInput: string
  /** FunPay category id + name, and the game name (GameBoost's), for matching / remembering the Eldorado game. */
  categoryId?: string
  category?: string
  gameNames: string[]
  params: Record<string, string>
}

export type EldoradoResult = {
  ref: string
  status: "created" | "duplicate" | "failed" | "needs_game"
  offerId?: string
  paused?: boolean
  game?: EldoradoGame
  error?: string
  warnings?: string[]
  defaulted?: string[]
}

export type EldoradoDeps = {
  library: () => Promise<LibraryGame[]>
  attributes: (gameId: string) => Promise<AttrSpec[]>
  savedGame: (categoryId: string) => Promise<EldoradoGame | null>
  saveGame: (categoryId: string, game: EldoradoGame, by: "user" | "auto") => Promise<void>
  /** An offer of ours with this title already on Eldorado (any state). */
  findByTitle: (title: string) => Promise<{ id: string; state?: string } | null>
  /** Download the image and upload it to Eldorado; returns Eldorado's stored image or an error text. */
  uploadImage: (url: string) => Promise<{ image?: EldoradoImage; error?: string }>
  createPaused: (body: Record<string, unknown>) => Promise<{ status: number; messages: string[]; id?: string; paused?: boolean; pauseError?: string }>
  log: (item: EldoradoItem, r: EldoradoResult) => Promise<void>
}

export async function resolveEldoradoGame(item: EldoradoItem, deps: Pick<EldoradoDeps, "library" | "savedGame" | "saveGame">, picks: Record<string, EldoradoGame> = {}) {
  const cat = item.categoryId
  if (cat && picks[cat]?.gameId) {
    await deps.saveGame(cat, picks[cat], "user")
    return picks[cat]
  }
  if (cat) {
    const saved = await deps.savedGame(cat)
    if (saved?.gameId) return saved
  }
  const m = matchEldoradoGame([...item.gameNames, item.category?.replace(/^accounts? for\s+|\s+accounts?$/gi, "")], await deps.library())
  if (m && cat) await deps.saveGame(cat, m, "auto")
  return m
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ")
export { sameTitle as sameEldoradoTitle }

export async function publishToEldorado(items: EldoradoItem[], settings: PublishSettings, deps: EldoradoDeps, picks: Record<string, EldoradoGame> = {}): Promise<EldoradoResult[]> {
  const results: EldoradoResult[] = []
  for (const item of items) {
    const r = await publishOne(item, settings, deps, picks).catch((e): EldoradoResult => ({ ref: item.ref, status: "failed", error: e instanceof Error ? e.message : String(e) }))
    if (r.status === "created" || r.status === "duplicate") await deps.log(item, r).catch(e => r.warnings = [...(r.warnings || []), `not logged to the sheet: ${e instanceof Error ? e.message : e}`])
    results.push(r)
  }
  return results
}

async function publishOne(item: EldoradoItem, settings: PublishSettings, deps: EldoradoDeps, picks: Record<string, EldoradoGame>): Promise<EldoradoResult> {
  const fail = (error: string, extra: Partial<EldoradoResult> = {}): EldoradoResult => ({ ref: item.ref, status: "failed", error, ...extra })
  const game = await resolveEldoradoGame(item, deps, picks)
  if (!game) return { ref: item.ref, status: "needs_game", error: `Pick the Eldorado game for "${item.category || item.gameNames[0] || "this category"}" (asked once, then remembered)` }

  const existing = await deps.findByTitle(item.title)
  if (existing) return { ref: item.ref, status: "duplicate", offerId: existing.id, game, error: `Already on Eldorado (${existing.state || "offer"} with the same title): not created again` }

  const filled = fillAttributes(await deps.attributes(game.gameId), item.params)
  const defaulted = [...new Set(filled.defaulted)]

  const images: EldoradoImage[] = []
  const imageErrors: string[] = []
  for (const url of item.images) {
    if (images.length >= ELDORADO_LIMITS.images) break
    const up = await deps.uploadImage(url)
    if (up.image) images.push(up.image)
    else imageErrors.push(up.error || "upload failed")
  }
  if (!images.length) return fail(`No image could be uploaded to Eldorado: ${imageErrors[0] || "the offer has no images"}`, { game, defaulted })

  const built = buildAccountOffer({
    title: item.title, description: item.description, images: [], imageObjects: images, seller: item.seller, link: item.link, price: item.price,
    deliveryDuration: settings.deliveryDuration, deliveryUnit: settings.deliveryUnit,
    game: { gameId: game.gameId, rawAttributes: filled.attributes },
  })
  if (!built.ok) return fail(built.error, { game, defaulted })
  const warnings = [...built.warnings]
  const skipped = item.images.length - images.length - imageErrors.length
  if (skipped > 0) warnings.push(`${skipped} image(s) left out (Eldorado allows ${ELDORADO_LIMITS.images})`)
  if (imageErrors.length) warnings.push(`${imageErrors.length} image(s) could not be uploaded`)
  if (defaulted.length) warnings.push(`set to the lowest value (not on the page): ${defaulted.join(", ")}`)

  const c = await deps.createPaused(built.body)
  if (!c.id) return fail(`Eldorado refused the offer (HTTP ${c.status}): ${c.messages.join("; ") || "no reason given"}`, { game, defaulted })
  if (!c.paused) warnings.push(`⚠ created but NOT paused (${c.pauseError || "pause failed"}): it is ON SALE, pause it on Eldorado`)
  return { ref: item.ref, status: "created", offerId: c.id, paused: !!c.paused, game, defaulted, warnings }
}
