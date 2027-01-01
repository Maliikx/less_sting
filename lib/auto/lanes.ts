import { canPublishRow, canEldoradoRow, eldoradoBlockers, type ResultRow } from "./rows"
import { eldoradoChecks } from "./eldoradoChecks"
import { eldoradoImages } from "./rows"
import { eldoradoImagePlan } from "../destinations/eldorado/offer"

/**
 * One "lane" per marketplace in the review table: what that site will do / did with the offer, in its own words.
 * GameBoost (blue) and Eldorado (yellow) have different rules, ids and answers, so each row shows both side by side.
 * Pure: the page only renders these.
 */
export type LaneTone = "ready" | "check" | "done" | "fail" | "muted" | "busy" | "alert"
export type Lane = { label: string; tone: LaneTone; note?: string; id?: string; game?: string }

const SHARED: Record<string, Lane> = {
  dead: { label: "dead", tone: "muted", note: "The offer no longer exists on FunPay" },
  blocked: { label: "blocked", tone: "fail", note: "FunPay did not answer: try again later" },
  error: { label: "error", tone: "fail", note: "The page could not be read" },
  duplicate: { label: "duplicate", tone: "muted", note: "The same title is already in the sheet or earlier in this batch" },
}

export function gameboostLane(r: ResultRow): Lane {
  const game = r.game?.name
  if (r.deleted) return { label: "deleted", tone: "muted", note: "Deleted from GameBoost; sheet row marked deleted", game }
  const res = r.result
  if (res?.status === "created") {
    const listed = res.offerStatus === "listed"
    const id = res.offerId ? `#${res.offerId}` : undefined
    if (res.sheetMissing) return { label: listed ? "listed" : "draft", tone: "alert", id, note: res.warning || "Not in the sheet yet: press Write to sheet", game }
    if (r.gbChanges?.length) return { label: listed ? "listed" : "draft", tone: "check", id, note: `Edited (${r.gbChanges.join(", ")}): press "Update on GameBoost" to send the changes`, game }
    return { label: listed ? "listed" : "draft", tone: res.warning ? "check" : "done", id, note: res.warning || (listed ? "On sale" : "Hidden draft"), game }
  }
  if (res?.status === "duplicate") return { label: "already there", tone: "muted", note: res.error || res.warning, game }
  if (res?.status === "failed") return { label: "failed", tone: "fail", note: res.error || "GameBoost refused it", game }
  if (SHARED[r.status]) return { ...SHARED[r.status], game }
  if (canPublishRow(r)) return { label: "ready", tone: "ready", note: r.flags.find(f => f.level === "warn")?.message, game }
  const err = r.flags.find(f => f.level === "error")
  return { label: "check", tone: "check", note: err?.message || "Needs a look (open the row)", game }
}

export function eldoradoLane(r: ResultRow): Lane {
  const e = r.eldorado
  const p = r.eldoradoPrep
  const game = e?.game?.name || (p?.status === "ok" ? p.game.name : undefined)
  if (e?.status === "created") {
    if (e.listed) return { label: "listed", tone: "done", id: e.offerId?.slice(0, 8), note: e.warnings?.join(" · ") || "On sale on Eldorado", game }
    return e.paused
      ? { label: "paused", tone: "done", id: e.offerId?.slice(0, 8), note: e.warnings?.join(" · ") || "Created as a draft (paused, not for sale)", game }
      : { label: "ON SALE", tone: "alert", id: e.offerId?.slice(0, 8), note: "Created but NOT paused: pause it on Eldorado", game }
  }
  if (e?.status === "duplicate") return { label: "already there", tone: "muted", note: e.error, game }
  if (SHARED[r.status]) return { ...SHARED[r.status], game }
  if (e?.status === "failed") return { label: "failed", tone: "fail", note: e.error, game }
  if (!p) return { label: "preparing…", tone: "busy", note: "Finding the Eldorado game and details" }
  if (p.status === "needs_game" || e?.status === "needs_game") return { label: "pick game", tone: "check", note: "Choose the Eldorado game once for this FunPay category" }
  if (p.status === "error") return { label: "error", tone: "fail", note: p.message }
  const blocker = eldoradoBlockers(r)[0]?.message || eldoradoChecks(r).find(c => c.level === "error")?.message
  if (blocker) return { label: "check", tone: "check", note: blocker, game }
  if (canEldoradoRow(r)) {
    const warn = eldoradoChecks(r).filter(c => c.level === "warn").map(c => c.message)
    return { label: "ready", tone: "ready", note: warn.join(" · ") || undefined, game }
  }
  return { label: "check", tone: "check", note: "Needs a look (open the row)", game }
}

/**
 * What each site shows as pictures (user 2026-12-03: when they differ, show one image row per site).
 * GameBoost: the offer's images. Eldorado: its plan (4 + a collage when there are more than 5; imgur screenshots when GameBoost
 * gets the default image).
 */
export function siteImages(r: Pick<ResultRow, "images" | "imgurUrls" | "defaultForImgur">) {
  const gameboost = r.images
  const plan = eldoradoImagePlan(eldoradoImages(r))
  const eldorado = [...plan.singles, ...plan.collage]
  const differ = plan.collage.length > 0 || eldorado.length !== gameboost.length || eldorado.some((u, i) => u !== gameboost[i])
  return { gameboost, eldorado: plan, differ }
}

/** Counts per site for the summary bar. */
export function laneSummary(rows: ResultRow[], lane: (r: ResultRow) => Lane) {
  const out: Record<string, number> = {}
  for (const r of rows) {
    const l = lane(r).label
    out[l] = (out[l] || 0) + 1
  }
  return out
}
