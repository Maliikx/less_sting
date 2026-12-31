
/**
 * /manage list helpers (user 2026-12-31: bulk select, remove, draft with status and date filters). Pure.
 * All offers are loaded once (100 per call) and filtered here, because GameBoost's list has no date filter.
 */
export type SheetLink = { row: number; employee: string; link: string; note: string; createdAt?: string }
export type ManagedOffer = {
  id: number
  title: string
  status: string
  created_at?: number
  account_order_ids?: number[]
  game?: { name?: string } | null
  sheet: SheetLink | null
}
export type LinkMark = "ok" | "not_found" | "error"
export type OfferFilters = { statuses: string[]; from?: string; to?: string; seller?: string; text?: string; link?: "" | LinkMark | "unchecked" }

/** Same as lib/sheets normalize (kept here so this file stays usable in the browser). */
const normalize = (value: string) => String(value || "").toLowerCase().replace(/\s+/g, " ").trim()

export const EDITABLE_STATUSES = ["draft", "listed", "pending"]

/** created_at as a local day "YYYY-MM-DD" (GameBoost sends seconds; milliseconds are accepted too). */
export function createdDay(o: Pick<ManagedOffer, "created_at">): string | undefined {
  const v = Number(o.created_at)
  if (!Number.isFinite(v) || v <= 0) return undefined
  const d = new Date(v < 1e12 ? v * 1000 : v)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

export function filterOffers<T extends ManagedOffer>(list: T[], f: OfferFilters, links: Map<number, LinkMark> = new Map()): T[] {
  const text = (f.text || "").trim().toLowerCase()
  return list.filter(o => {
    if (f.statuses.length && !f.statuses.includes(String(o.status))) return false
    const day = createdDay(o)
    if ((f.from || f.to) && !day) return false
    if (f.from && day! < f.from) return false
    if (f.to && day! > f.to) return false
    if (f.seller && (o.sheet?.employee || "") !== f.seller) return false
    if (text && !`${o.id} ${o.title} ${o.game?.name || ""} ${o.sheet?.link || ""}`.toLowerCase().includes(text)) return false
    if (f.link) {
      const m = links.get(o.id)
      if (f.link === "unchecked" ? !!m : m !== f.link) return false
    }
    return true
  })
}

const editable = (o: ManagedOffer) => EDITABLE_STATUSES.includes(String(o.status))
const hasOrders = (o: ManagedOffer) => !!o.account_order_ids?.length

/** What each bulk button would act on among the ticked offers (buttons show these counts). */
export function bulkTargets<T extends ManagedOffer>(list: T[], selected: Set<number>) {
  const sel = list.filter(o => selected.has(o.id))
  return {
    list: sel.filter(o => o.status === "draft"),
    draft: sel.filter(o => o.status === "listed"),
    remove: sel.filter(o => editable(o) && !hasOrders(o)),
    check: sel.filter(o => /^https?:\/\//i.test(o.sheet?.link || "")),
  }
}

/** Sheet rows by GB id / external id, and - for the 2000+ older rows without an id - by title (only when unique). */
export function sheetIndex(rows: { rowNumber: number; cells: string[] }[], col: { GB_OFFER_ID: number; EXTERNAL_ID: number; TITLE: number }) {
  const byId = new Map<string, { rowNumber: number; cells: string[] }>()
  const byExternal = new Map<string, { rowNumber: number; cells: string[] }>()
  const byTitle = new Map<string, { rowNumber: number; cells: string[] }[]>()
  for (const r of rows) {
    const id = (r.cells[col.GB_OFFER_ID] || "").trim()
    const ext = (r.cells[col.EXTERNAL_ID] || "").trim()
    if (/^\d+$/.test(id)) byId.set(id, r)
    if (ext) byExternal.set(ext, r)
    if (!id) {
      const t = normalize(r.cells[col.TITLE] || "")
      if (t) byTitle.set(t, [...(byTitle.get(t) || []), r])
    }
  }
  return {
    find(o: { id: number; external_id?: string | null; title?: string }) {
      const hit = byId.get(String(o.id)) || (o.external_id ? byExternal.get(o.external_id) : undefined)
      if (hit) return hit
      const same = byTitle.get(normalize(o.title || "")) || []
      return same.length === 1 ? same[0] : undefined
    },
  }
}
