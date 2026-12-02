import { ELDORADO_BASE, type EldoradoAuth, type FetchLike } from "./auth"

/**
 * READ-ONLY look at Eldorado data we need before the first live create (GET requests only):
 *  - my-offers:     GET /api/v1/account-management/me/offers   (our own account offers: game ids, attribute ids, image links)
 *  - public-offers: GET /api/v1/account-management/offers?gameId=  (other sellers' offers for one game: same ids)
 *  - csv-example:   GET /api/offerUser/me/csvUploadExample?gameId=&category=Account  (Eldorado's per-game template)
 *  - eligibility:   GET /api/v1/orders/me/seller-api-eligibility
 */

export const EXPLORE = {
  "my-offers": (q: URLSearchParams) => `/api/v1/account-management/me/offers?pageIndex=1&pageSize=10${q.get("gameId") ? `&gameId=${encodeURIComponent(q.get("gameId")!)}` : ""}`,
  "public-offers": (q: URLSearchParams) => `/api/v1/account-management/offers?category=Account&pageIndex=1&pageSize=5&gameId=${encodeURIComponent(q.get("gameId") || "")}`,
  "csv-example": (q: URLSearchParams) => `/api/offerUser/me/csvUploadExample?category=Account&gameId=${encodeURIComponent(q.get("gameId") || "")}`,
  eligibility: () => `/api/v1/orders/me/seller-api-eligibility`,
} as const
export type ExploreWhat = keyof typeof EXPLORE

type Prop = { id?: string; attributeId?: string; name?: string; value?: string }
type Img = { smallImage?: string; largeImage?: string; originalSizeImage?: string }
type Offer = {
  id?: string; gameId?: string; gameCategoryTitle?: string; offerState?: string; offerTitle?: string
  pricePerUnit?: { amount?: number; currency?: string }; guaranteedDeliveryTime?: string
  tradeEnvironmentValues?: Prop[]; offerAttributeIdValues?: Prop[]; mainOfferImage?: Img; offerImages?: Img[]
  attributes?: { id?: string; name?: string; type?: string; value?: unknown; units?: string | null; values?: { id?: string; name?: string }[] }[]
}

/** The parts of an offer that matter for building ours (no buyer or account data). */
export function offerSummary(o: Offer) {
  const props = (p?: Prop[]) => (p || []).map(x => `${x.name ?? "?"} = ${x.value ?? "?"} [id ${x.id ?? "?"}${x.attributeId ? `, attr ${x.attributeId}` : ""}]`)
  return {
    id: o.id,
    gameId: o.gameId,
    game: o.gameCategoryTitle,
    state: o.offerState,
    title: o.offerTitle,
    price: o.pricePerUnit ? `${o.pricePerUnit.amount} ${o.pricePerUnit.currency}` : undefined,
    delivery: o.guaranteedDeliveryTime,
    tradeEnvironment: props(o.tradeEnvironmentValues),
    attributes: props(o.offerAttributeIdValues),
    details: (o.attributes || []).map(a =>
      a.type === "Select"
        ? `${a.name} = ${(a.values || []).map(v => `${v.name} [value id ${v.id}]`).join(", ")} (list, field id ${a.id})`
        : `${a.name} = ${String(a.value)}${a.units ? ` ${a.units}` : ""} (number, field id ${a.id})`
    ),
    mainImage: o.mainOfferImage,
    images: (o.offerImages || []).length,
  }
}

/** Offers in a paged result; public results wrap each one as { offer, user, ... }. */
export function offersIn(body: unknown): Offer[] {
  const results = (body as { results?: unknown[] })?.results
  if (!Array.isArray(results)) return []
  return results.map(r => ((r as { offer?: Offer }).offer ?? (r as Offer)))
}

export async function explore(auth: EldoradoAuth, fetcher: FetchLike, what: ExploreWhat, q: URLSearchParams) {
  const path = EXPLORE[what](q)
  const res = await fetcher(`${ELDORADO_BASE}${path}`, { method: "GET", headers: { authorization: `Bearer ${await auth.token()}`, accept: "application/json, text/csv;q=0.9, */*;q=0.5" } })
  const text = await res.text()
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    /* CSV or text */
  }
  const offers = json ? offersIn(json) : []
  return {
    path,
    status: res.status,
    offers: offers.map(offerSummary),
    // first offer in full (public listing data only), the CSV template, or the error text: capped
    raw: offers.length ? JSON.stringify(offers[0], null, 1).slice(0, 6000) : text.slice(0, 6000),
  }
}
