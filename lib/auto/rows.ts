import { canonicalIdOf } from "../sources/index"
import { isMultiplier, withDescriptionTag } from "../offerRules"
import { parseLine } from "./lines"
import type { PreparedOffer } from "../pipeline/prepare"
import type { PublishResult } from "../destinations/types"
import type { EldoradoPrep, EldoradoResult } from "../destinations/eldorado/destination"

/* ------------------------------------------------------------ input rows (the 3 fields) */

/** One offer line: link + price. The seller is chosen ONCE for the whole batch (each seller lists for themselves). */
export type InputRow = { id: string; link: string; price: string }

let seq = 0
export const newRow = (o: Partial<InputRow> = {}): InputRow => ({ id: `r${Date.now().toString(36)}${(seq++).toString(36)}`, link: "", price: "", ...o })

const PRICE_OK = /^\d+(?:[.,]\d+)?$/

/** Problem with one row's own fields, or null. Rows without a link are unused rows (null), even with a price from "Price for all". */
export function rowProblem(r: InputRow): string | null {
  if (!r.link.trim()) return null
  if (!canonicalIdOf(r.link)) return "not a FunPay single-offer link"
  const p = r.price.trim()
  if (!p) return "price is missing"
  if (!isMultiplier(p) && !PRICE_OK.test(p)) return "price must be a number or a multiplier like x2"
  return null
}

/**
 * Rows ready to send to Prepare (valid), all for the batch's seller. None without a seller.
 * The same link twice is NOT blocked here (user decision: duplicates are judged by title only, during Prepare).
 * The key is the row id, so two rows with the same link stay two rows.
 */
export function rowsToPrepare(rows: InputRow[], seller: string) {
  if (!seller) return []
  return rows
    .filter(r => r.link.trim() && !rowProblem(r))
    .map(r => ({ key: r.id, link: r.link.trim(), price: r.price.trim().replace(",", "."), seller }))
}

/**
 * "Paste many links": one per line, `link [price]` (tabs/commas OK; other words on the line are ignored).
 * A missing price is taken from "Price for all".
 */
export function rowsFromPaste(text: string, defaultPrice = ""): InputRow[] {
  const out: InputRow[] = []
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue
    const l = parseLine(raw, i + 1)
    if (!l.link) continue
    out.push(newRow({ link: l.link, price: l.price || defaultPrice }))
  }
  return out
}

/* ------------------------------------------------------------ results table: selection + actions */

export type ResultRow = PreparedOffer & { key: string; result?: PublishResult; deleted?: boolean; busy?: boolean; actionError?: string; eldorado?: EldoradoResult; eldoradoPrep?: EldoradoPrep
  /** Fields edited AFTER the offer was created on GameBoost, not sent yet (user 2026-12-17: drafts must stay editable). */
  gbChanges?: GbField[] }

export type GbField = "title" | "description" | "image_urls" | "price" | "account_data"
/** Which GameBoost field a review edit touches. */
export function gbFieldsOf(patch: Partial<ResultRow>): GbField[] {
  const out: GbField[] = []
  if ("title" in patch) out.push("title")
  if ("description" in patch) out.push("description")
  if ("images" in patch) out.push("image_urls")
  if ("priceInput" in patch) out.push("price")
  if ("accountData" in patch) out.push("account_data")
  return out
}
/** Created on GameBoost, but its sheet row is missing: "Write to sheet" sends it again (found on GameBoost, row added, not created twice). */
export const needsSheetRow = (r: ResultRow) => created(r) && !!r.result?.sheetMissing
/** Created on GameBoost (draft or listed) with edits not sent yet. */
export const canUpdateGameBoost = (r: ResultRow) => created(r) && !!r.gbChanges?.length
/** The PATCH body for those edits: description with the seller tag (as at creation), the final rounded price. */
export function gameboostPatchOf(r: ResultRow): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const f of r.gbChanges || []) {
    if (f === "title") body.title = r.title
    if (f === "description") body.description = withDescriptionTag(r.description, r.seller, r.link)
    if (f === "image_urls") body.image_urls = r.images
    if (f === "price" && r.priceEur !== undefined) body.price = r.priceEur
    if (f === "account_data") body.account_data = r.accountData
  }
  return body
}

export type Sites = "gameboost" | "eldorado" | "both"
/** Problems that only stop GameBoost: its game is not picked, or the screenshots are only on imgur (Eldorado gets them uploaded). */
const GAMEBOOST_ONLY = new Set(["game_unknown", "imgur_images", "no_images"])
/** Images for Eldorado: the offer's images, else its imgur screenshots (GameBoost refuses imgur; we upload the files to Eldorado). */
export const eldoradoImages = (r: Pick<ResultRow, "images" | "imgurUrls" | "defaultForImgur">) =>
  r.defaultForImgur && r.imgurUrls?.length ? r.imgurUrls : r.images.length ? r.images : r.imgurUrls || []

/** The offer's screenshots are only on imgur and Eldorado's image check accepted at least one of them. */
export const imgurAcceptedByEldorado = (r: ResultRow) =>
  !!r.imgurUrls?.length && r.eldoradoPrep?.status === "ok" && !!r.eldoradoPrep.images?.some(c => c.ok && r.imgurUrls!.includes(c.url))

/**
 * User 2026-12-03: screenshots only on imgur + Eldorado accepts them -> GameBoost gets the game's DEFAULT image (marked),
 * Eldorado keeps the real screenshots. Returns the patch, or null when it does not apply / no default image is set yet.
 */
export function defaultForImgurPatch(r: ResultRow, defaultUrl?: string): Partial<ResultRow> | null {
  const url = defaultUrl || r.gameDefaultImage
  if (!url || r.result || !r.game || r.defaultForImgur || (r.images.length && !r.defaultImage) || !imgurAcceptedByEldorado(r)) return null
  const flags = [
    ...r.flags.filter(f => f.code !== "default_image" && f.code !== "imgur_images"),
    { level: "warn" as const, code: "default_image", message: `Screenshots only on imgur: they go to Eldorado; GameBoost gets the default image for ${r.game.name}` },
  ]
  return { images: [url], defaultImage: true, defaultForImgur: true, flags }
}
/** Error flags that also stop Eldorado. */
export const eldoradoBlockers = (r: ResultRow) => r.flags.filter(f => f.level === "error" && !GAMEBOOST_ONLY.has(f.code))
/** Ready for Eldorado (own rules, independent of GameBoost), prepared (game + details), and not on Eldorado yet. */
export const canEldoradoRow = (r: ResultRow) =>
  (r.status === "ready" || r.status === "needs_review") && !r.deleted && !eldoradoBlockers(r).length && eldoradoImages(r).length > 0 &&
  r.eldoradoPrep?.status === "ok" && (!r.eldorado || r.eldorado.status === "failed" || r.eldorado.status === "needs_game")
/** Rows the Publish button sends, per site. */
export function publishTargets(rows: ResultRow[], selected: Set<string>, sites: Sites) {
  const sel = rows.filter(r => selected.has(r.key) && !r.busy)
  const gameboost = sites === "eldorado" ? [] : sel.filter(canPublishRow)
  const eldorado = sites === "gameboost" ? [] : sel.filter(canEldoradoRow)
  return { gameboost, eldorado, count: new Set([...gameboost, ...eldorado].map(r => r.key)).size }
}

const created = (r: ResultRow) => r.result?.status === "created" && !!r.result.offerId && !r.deleted
export const isDraft = (r: ResultRow) => created(r) && r.result!.offerStatus === "draft"
export const isListed = (r: ResultRow) => created(r) && r.result!.offerStatus === "listed"
/** Ready, with a game, and not created yet. A row whose publish FAILED can be fixed and published again. */
export const canPublishRow = (r: ResultRow) => r.status === "ready" && !!r.game && (!r.result || r.result.status === "failed")

/** Fields GameBoost complained about in a failed publish ("... | check: server, is_ranked_ready | missing: rank"). */
export function badFieldsOf(r: Pick<ResultRow, "result">): string[] {
  const e = r.result?.status === "failed" ? r.result.error || "" : ""
  const out: string[] = []
  for (const m of e.matchAll(/(?:check|missing):\s*([\w,\s.*-]+?)(?=\s*\||$)/g)) out.push(...m[1].split(",").map(x => x.trim()).filter(Boolean))
  return [...new Set(out)]
}

/** A value typed in the row's game-details editor, converted to the type the field had (true/false, number, list). */
export function parseFieldInput(text: string, previous: unknown): unknown {
  const t = text.trim()
  if (typeof previous === "boolean") return /^(true|yes|1)$/i.test(t)
  if (typeof previous === "number") {
    const n = Number(t.replace(",", "."))
    return Number.isFinite(n) ? n : previous
  }
  if (Array.isArray(previous)) return t.split(",").map(x => x.trim()).filter(Boolean)
  return t
}
/** Rows that can be ticked at all: something can still be done with them. */
/** Created on Eldorado: a draft (paused) can be listed, a listed (or not-paused) one can be paused. */
export const eldoradoDraft = (r: ResultRow) => r.eldorado?.status === "created" && !!r.eldorado.offerId && !!r.eldorado.paused
export const eldoradoOnSale = (r: ResultRow) => r.eldorado?.status === "created" && !!r.eldorado.offerId && !r.eldorado.paused
export const isSelectable = (r: ResultRow) => canPublishRow(r) || created(r) || canEldoradoRow(r) || eldoradoDraft(r) || eldoradoOnSale(r)

export function selectReady(rows: ResultRow[], sites: Sites = "gameboost") {
  const ok = (r: ResultRow) => (sites !== "eldorado" && canPublishRow(r)) || (sites !== "gameboost" && canEldoradoRow(r))
  return new Set(rows.filter(ok).map(r => r.key))
}
export function selectCreated(rows: ResultRow[]) {
  return new Set(rows.filter(created).map(r => r.key))
}
export function selectAll(rows: ResultRow[]) {
  return new Set(rows.filter(isSelectable).map(r => r.key))
}

/** What each action button would act on, given the ticked rows. Buttons show these counts and disable at 0. */
export function actionTargets(rows: ResultRow[], selected: Set<string>) {
  const sel = rows.filter(r => selected.has(r.key) && !r.busy)
  return {
    publish: sel.filter(canPublishRow),
    listNow: sel.filter(isDraft),
    unlist: sel.filter(isListed),
    remove: sel.filter(created),
    gameboostUpdate: sel.filter(canUpdateGameBoost),
    sheetFix: sel.filter(needsSheetRow),
    eldoradoList: sel.filter(eldoradoDraft),
    eldoradoPause: sel.filter(eldoradoOnSale),
  }
}

/** Keep the selection valid after rows change (drop rows that can no longer be acted on). */
export function pruneSelection(rows: ResultRow[], selected: Set<string>) {
  const ok = new Set(rows.filter(isSelectable).map(r => r.key))
  return new Set([...selected].filter(k => ok.has(k)))
}
