import { buildAccountOffer, DEFAULT_ELDORADO_DELIVERY, ELDORADO_LIMITS, eldoradoImagePlan, type EldoradoDelivery, type EldoradoImage } from "./offer"
import { fillAttributes, matchEldoradoGame, matchServer, serverOptions, validateAttributes, type AttrSpec, type EldoradoGame, type LibraryGame, type OfferAttribute, type ServerOption, type TradeEnv } from "./library"
import type { PublishSettings } from "../types"

/** GameBoost settings + Eldorado's own delivery time (account offers: 20 minutes or 1 day). */
export type EldoradoSettings = PublishSettings & { eldoradoDelivery?: EldoradoDelivery }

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
  /** Details reviewed (and maybe edited) on the page after Prepare. Used when they are for the same game; checked first. */
  eldorado?: { gameId: string; attributes: OfferAttribute[]; tradeEnvironmentId?: string }
}

/** Prepared for Eldorado during Prepare: the game, its details (spec) and the values filled from the page. */
export type EldoradoPrep =
  | {
      ref: string; status: "ok"; game: EldoradoGame; specs: AttrSpec[]; attributes: OfferAttribute[]; defaulted: string[]; found: string[]; images?: ImageCheck[]
      /** The game's servers on Eldorado (empty = none) and the one chosen from the FunPay "Server" ("EU West" -> "Europe West"). */
      servers?: ServerOption[]; tradeEnvironmentId?: string
    }
  | { ref: string; status: "needs_game"; message: string }
  | { ref: string; status: "error"; message: string }

/** Can this image be downloaded and is it a type Eldorado takes? Checked during Prepare, before anything is created. */
export type ImageCheck = { url: string; ok: boolean; problem?: string }

export async function prepareForEldorado(
  item: Pick<EldoradoItem, "ref" | "categoryId" | "category" | "gameNames" | "params"> & { images?: string[]; text?: string },
  deps: Pick<EldoradoDeps, "library" | "attributes" | "servers" | "savedGame" | "saveGame"> & { checkImage?: (url: string) => Promise<ImageCheck> },
  picks: Record<string, EldoradoGame> = {}
): Promise<EldoradoPrep> {
  try {
    const game = await resolveEldoradoGame(item as EldoradoItem, deps, picks)
    if (!game) return { ref: item.ref, status: "needs_game", message: `Pick the Eldorado game for "${item.category || item.gameNames[0] || "this category"}" (asked once, then remembered)` }
    const specs = await deps.attributes(game.gameId)
    const f = fillAttributes(specs, item.params, item.text)
    const tree = await deps.servers(game.gameId)
    const servers = serverOptions(tree)
    const tradeEnvironmentId = matchServer(tree, item.params)
    const images = deps.checkImage && item.images?.length ? await Promise.all(item.images.slice(0, ELDORADO_LIMITS.images).map(u => deps.checkImage!(u))) : undefined
    return { ref: item.ref, status: "ok", game, specs, attributes: f.attributes, defaulted: [...new Set(f.defaulted)], found: f.found, images, servers, tradeEnvironmentId }
  } catch (e) {
    return { ref: item.ref, status: "error", message: `Eldorado details could not be loaded: ${e instanceof Error ? e.message : e}` }
  }
}

export type EldoradoResult = {
  ref: string
  status: "created" | "duplicate" | "failed" | "needs_game"
  offerId?: string
  paused?: boolean
  /** Created and left on sale ("List immediately"). */
  listed?: boolean
  game?: EldoradoGame
  error?: string
  warnings?: string[]
  defaulted?: string[]
}

export type EldoradoDeps = {
  library: () => Promise<LibraryGame[]>
  attributes: (gameId: string) => Promise<AttrSpec[]>
  /** The game's servers ("trade environments"); [] when it has none. */
  servers: (gameId: string) => Promise<TradeEnv[]>
  savedGame: (categoryId: string) => Promise<EldoradoGame | null>
  saveGame: (categoryId: string, game: EldoradoGame, by: "user" | "auto") => Promise<void>
  /** An offer of ours with this title already on Eldorado (any state). */
  findByTitle: (title: string) => Promise<{ id: string; state?: string } | null>
  /** Download the image and upload it to Eldorado; returns Eldorado's stored image or an error text. */
  uploadImage: (url: string) => Promise<{ image?: EldoradoImage; error?: string }>
  /** Download these screenshots, combine them into ONE grid picture and upload it (Eldorado's 5-picture limit, option A). */
  uploadCollage: (urls: string[]) => Promise<{ image?: EldoradoImage; error?: string; used: number }>
  /** Create; `pause` = draft (paused at once). `paused` tells whether that pause worked. */
  create: (body: Record<string, unknown>, pause: boolean) => Promise<{ status: number; messages: string[]; id?: string; paused?: boolean; pauseError?: string }>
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

export async function publishToEldorado(items: EldoradoItem[], settings: EldoradoSettings, deps: EldoradoDeps, picks: Record<string, EldoradoGame> = {}): Promise<EldoradoResult[]> {
  const results: EldoradoResult[] = []
  for (const item of items) {
    const r = await publishOne(item, settings, deps, picks).catch((e): EldoradoResult => ({ ref: item.ref, status: "failed", error: e instanceof Error ? e.message : String(e) }))
    if (r.status === "created" || r.status === "duplicate") await deps.log(item, r).catch(e => r.warnings = [...(r.warnings || []), `not logged to the sheet: ${e instanceof Error ? e.message : e}`])
    results.push(r)
  }
  return results
}

async function publishOne(item: EldoradoItem, settings: EldoradoSettings, deps: EldoradoDeps, picks: Record<string, EldoradoGame>): Promise<EldoradoResult> {
  const fail = (error: string, extra: Partial<EldoradoResult> = {}): EldoradoResult => ({ ref: item.ref, status: "failed", error, ...extra })
  const game = await resolveEldoradoGame(item, deps, picks)
  if (!game) return { ref: item.ref, status: "needs_game", error: `Pick the Eldorado game for "${item.category || item.gameNames[0] || "this category"}" (asked once, then remembered)` }

  const existing = await deps.findByTitle(item.title)
  if (existing) return { ref: item.ref, status: "duplicate", offerId: existing.id, game, error: `Already on Eldorado (${existing.state || "offer"} with the same title): not created again` }

  const specs = await deps.attributes(game.gameId)
  const tree = await deps.servers(game.gameId)
  const servers = serverOptions(tree)
  const reviewedServer = item.eldorado && item.eldorado.gameId === game.gameId ? item.eldorado.tradeEnvironmentId : undefined
  const tradeEnvironmentId = reviewedServer ?? matchServer(tree, item.params)
  if (servers.length && (!tradeEnvironmentId || !servers.some(s => s.id === tradeEnvironmentId)))
    return fail(`Pick the Eldorado server for this offer (FunPay says "${item.params.Server ?? item.params.Region ?? "nothing"}")`, { game })
  let attributes: OfferAttribute[]
  let defaulted: string[]
  if (item.eldorado && item.eldorado.gameId === game.gameId) {
    // reviewed on the page: checked against Eldorado's current spec, never sent broken
    const problems = validateAttributes(specs, item.eldorado.attributes)
    if (problems.length) return fail(`Eldorado game details: ${problems.join("; ")}`, { game })
    attributes = item.eldorado.attributes
    defaulted = []
  } else {
    const filled = fillAttributes(specs, item.params, `${item.title}\n${item.description}`)
    attributes = filled.attributes
    defaulted = [...new Set(filled.defaulted)]
  }

  const images: EldoradoImage[] = []
  const imageErrors: string[] = []
  const plan = eldoradoImagePlan(item.images)
  for (const url of plan.singles) {
    const up = await deps.uploadImage(url)
    if (up.image) images.push(up.image)
    else imageErrors.push(up.error || "upload failed")
  }
  let collageNote: string | undefined
  if (plan.collage.length) {
    const c = await deps.uploadCollage(plan.collage)
    if (c.image) {
      images.push(c.image)
      collageNote = `picture ${images.length} is a collage of ${c.used} screenshot(s)`
    } else imageErrors.push(`collage: ${c.error || "upload failed"}`)
  }
  if (!images.length) return fail(`No image could be uploaded to Eldorado: ${imageErrors[0] || "the offer has no images"}`, { game, defaulted })

  const built = buildAccountOffer({
    title: item.title, description: item.description, images: [], imageObjects: images, seller: item.seller, link: item.link, price: item.price,
    deliveryDuration: settings.deliveryDuration, deliveryUnit: settings.deliveryUnit, deliveryCode: settings.eldoradoDelivery ?? DEFAULT_ELDORADO_DELIVERY,
    game: { gameId: game.gameId, rawAttributes: attributes, tradeEnvironmentId: servers.length ? tradeEnvironmentId : undefined },
  })
  if (!built.ok) return fail(built.error, { game, defaulted })
  const warnings = [...built.warnings]
  if (collageNote) warnings.push(collageNote)
  if (plan.dropped > 0) warnings.push(`${plan.dropped} image(s) left out (Eldorado: 4 pictures + 1 collage of up to 9)`)
  if (imageErrors.length) warnings.push(`${imageErrors.length} image(s) could not be uploaded`)
  if (defaulted.length) warnings.push(`set to the lowest value (not on the page): ${defaulted.join(", ")}`)

  const draft = settings.listNow !== true
  const c = await deps.create(built.body, draft)
  if (!c.id) return fail(`Eldorado refused the offer (HTTP ${c.status}): ${c.messages.join("; ") || "no reason given"}`, { game, defaulted })
  if (draft && !c.paused) warnings.push(`⚠ created but NOT paused (${c.pauseError || "pause failed"}): it is ON SALE, pause it on Eldorado`)
  return { ref: item.ref, status: "created", offerId: c.id, paused: draft && !!c.paused, listed: !draft, game, defaulted, warnings }
}
