import { descriptionTag } from "@/lib/offerRules"
import { roundPrice } from "@/lib/auto/pricing"

/**
 * Eldorado account offer body, built from the Seller API description (OpenAPI 3.0.1, received 2026-12-01):
 *   POST /api/v1/account-management/me/offers   body AccountOfferCreatePrivateDTO -> 201 FlexibleOfferPrivateDTO
 *   { details: { offerTitle, mainOfferImage, offerImages, description, guaranteedDeliveryTime,
 *                pricing: { quantity, minQuantity, pricePerUnit: { amount, currency } }, hasOriginalEmail },
 *     augmentedGame: { gameId, category: "Account", tradeEnvironmentId?, offerAttributes?: [{ id }] },
 *     accountDeliveryDetails?: [...] }   <- auto-delivery data; we deliver by hand, so never sent
 * PURE: no network. Nothing here has been sent to Eldorado yet (no test environment there).
 */

export const ELDORADO_LIMITS = { title: 160, description: 2000, images: 5 } as const

/** GuaranteedDeliveryTime values that are a real time span, in minutes ("Instant"/"Automated" are never used: manual delivery). */
export const DELIVERY_TIMES: [string, number][] = [
  ["Minute5", 5], ["Minute20", 20], ["Hour1", 60], ["Hour2", 120], ["Hour3", 180], ["Hour5", 300], ["Hour8", 480], ["Hour12", 720],
  ["Day1", 1440], ["Day2", 2880], ["Day3", 4320], ["Day5", 7200], ["Day7", 10080], ["Day10", 14400], ["Day14", 20160],
  ["Day28", 40320], ["Day45", 64800], ["Day60", 86400], ["Day80", 115200], ["Day100", 144000],
]

/** Delivery times Eldorado offers for ACCOUNT offers (user, 2026-12-02: only 20 minutes or 1 day). */
export const ELDORADO_ACCOUNT_DELIVERY = [
  ["Minute20", "20 minutes"],
  ["Day1", "1 day"],
] as const
export type EldoradoDelivery = (typeof ELDORADO_ACCOUNT_DELIVERY)[number][0]
export const DEFAULT_ELDORADO_DELIVERY: EldoradoDelivery = "Day1"
export const isEldoradoDelivery = (x: unknown): x is EldoradoDelivery => ELDORADO_ACCOUNT_DELIVERY.some(([c]) => c === x)

/** The shortest Eldorado delivery time that is NOT shorter than ours (never promise faster than the employee chose). */
export function eldoradoDeliveryTime(duration: number, unit: "minutes" | "hours" | "days"): string | null {
  const mins = duration * (unit === "days" ? 1440 : unit === "hours" ? 60 : 1)
  if (!Number.isFinite(mins) || mins <= 0) return null
  return DELIVERY_TIMES.find(([, m]) => m >= mins)?.[0] ?? null
}

/** Cut at a word boundary so it fits. */
export function fitTitle(title: string, max: number = ELDORADO_LIMITS.title): string {
  const t = String(title || "").replace(/\s+/g, " ").trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max + 1)
  const sp = cut.lastIndexOf(" ")
  return (sp > max * 0.6 ? cut.slice(0, sp) : t.slice(0, max)).replace(/[\s,;:|/\-–—]+$/, "")
}

/** Description + seller tag (same tag as GameBoost), cut at a line/sentence end so the total stays within 2000. */
export function fitDescription(description: string, seller: string, link: string, max: number = ELDORADO_LIMITS.description): { text: string; cut: boolean } {
  const tag = descriptionTag(seller, link)
  let base = String(description || "").trim()
  if (base.endsWith(tag)) base = base.slice(0, -tag.length).trim()
  const room = max - tag.length - 2
  if (!base) return { text: tag, cut: false }
  if (base.length <= room) return { text: `${base}\n\n${tag}`, cut: false }
  const slice = base.slice(0, room)
  const end = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(". ") + 1)
  const body = (end > room * 0.5 ? slice.slice(0, end) : slice).trimEnd()
  return { text: `${body}\n\n${tag}`, cut: true }
}

/** Screenshots that fit in Eldorado's collage (picture 5): a 3x3 grid. */
export const COLLAGE_MAX = 9

/**
 * Eldorado allows 5 pictures (user decision 2026-12-03, option A): up to 5 screenshots -> all as they are; more -> the first
 * 4 as they are and picture 5 = ONE collage of the next screenshots (up to 9, a 3x3 grid), so up to 13 are shown.
 * Pure: used by the server to upload and by the page to show what Eldorado will get.
 */
export function eldoradoImagePlan(images: string[]): { singles: string[]; collage: string[]; dropped: number } {
  const list = [...new Set(images.filter(Boolean))]
  if (list.length <= ELDORADO_LIMITS.images) return { singles: list, collage: [], dropped: 0 }
  const singles = list.slice(0, ELDORADO_LIMITS.images - 1)
  const collage = list.slice(ELDORADO_LIMITS.images - 1, ELDORADO_LIMITS.images - 1 + COLLAGE_MAX)
  return { singles, collage, dropped: list.length - singles.length - collage.length }
}

export type EldoradoImage = { smallImage: string; largeImage: string; originalSizeImage: string }
const img = (u: string): EldoradoImage => ({ smallImage: u, largeImage: u, originalSizeImage: u })

/** At most 5 images; the first is the main image. Returns how many were left out. UNVERIFIED: whether Eldorado accepts outside links. */
export function pickImages(images: string[], max: number = ELDORADO_LIMITS.images) {
  const uniq = [...new Set(images.map(s => String(s || "").trim()).filter(s => /^https:\/\//i.test(s)))]
  const used = uniq.slice(0, max)
  return { main: used[0] ? img(used[0]) : null, all: used.map(img), dropped: uniq.length - used.length }
}

export type EldoradoOfferInput = {
  title: string
  description: string
  images: string[]
  seller: string
  link: string
  /** Final USD price before rounding (same price/multiplier as GameBoost, user decision 2026-12-01). */
  price: number
  deliveryDuration: number
  deliveryUnit: "minutes" | "hours" | "days"
  game: { gameId: string; tradeEnvironmentId?: string | null; attributeIds?: string[]; rawAttributes?: Record<string, unknown>[] }
  hasOriginalEmail?: boolean
  /** Eldorado's own delivery time (account offers: Minute20 or Day1). Overrides the GameBoost duration/unit. */
  deliveryCode?: EldoradoDelivery
  /** Images already stored on Eldorado (file-name objects copied from an existing offer); replaces `images`. */
  imageObjects?: EldoradoImage[]
}

export type BuiltOffer = { ok: true; body: Record<string, unknown>; warnings: string[]; price: number } | { ok: false; error: string }

export function buildAccountOffer(i: EldoradoOfferInput): BuiltOffer {
  if (!i.game?.gameId) return { ok: false, error: "No Eldorado game chosen for this offer" }
  const delivery = i.deliveryCode ?? eldoradoDeliveryTime(i.deliveryDuration, i.deliveryUnit)
  if (!delivery) return { ok: false, error: `Delivery time ${i.deliveryDuration} ${i.deliveryUnit} has no Eldorado equivalent (max 100 days)` }
  const r = roundPrice(i.price)
  if (!(r.value > 0)) return { ok: false, error: "No price" }
  const title = fitTitle(i.title)
  if (!title) return { ok: false, error: "No title" }
  const pics = i.imageObjects?.length
    ? { main: i.imageObjects[0], all: i.imageObjects.slice(0, ELDORADO_LIMITS.images), dropped: Math.max(0, i.imageObjects.length - ELDORADO_LIMITS.images) }
    : pickImages(i.images)
  if (!pics.main) return { ok: false, error: "No images" }
  const desc = fitDescription(i.description, i.seller, i.link)
  const warnings: string[] = []
  if (title.length < i.title.trim().length) warnings.push(`title shortened to ${ELDORADO_LIMITS.title} characters`)
  if (desc.cut) warnings.push(`description shortened to ${ELDORADO_LIMITS.description} characters`)
  if (pics.dropped > 0) warnings.push(`${pics.dropped} image(s) left out (Eldorado allows ${ELDORADO_LIMITS.images})`)
  const augmentedGame: Record<string, unknown> = { gameId: i.game.gameId, category: "Account" }
  if (i.game.tradeEnvironmentId) augmentedGame.tradeEnvironmentId = i.game.tradeEnvironmentId
  if (i.game.rawAttributes?.length) augmentedGame.offerAttributes = i.game.rawAttributes
  else if (i.game.attributeIds?.length) augmentedGame.offerAttributes = i.game.attributeIds.map(id => ({ id }))
  return {
    ok: true,
    price: r.value,
    warnings,
    body: {
      details: {
        offerTitle: title,
        mainOfferImage: pics.main,
        offerImages: pics.all,
        description: desc.text,
        guaranteedDeliveryTime: delivery,
        pricing: { quantity: 1, minQuantity: 1, pricePerUnit: { amount: r.value, currency: "USD" } },
        hasOriginalEmail: i.hasOriginalEmail ?? false,
      },
      augmentedGame,
    },
  }
}
