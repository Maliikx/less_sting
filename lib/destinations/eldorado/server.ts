import { EldoradoAuth, ELDORADO_BASE, eldoradoCredentials } from "./auth"
import { EldoradoClient, OFFERS } from "./client"
import { attributesUrl, gameCategoryUrl, LIBRARY_URL, type TradeEnv, type AttrSpec, type EldoradoGame, type LibraryGame } from "./library"
import { sameEldoradoTitle, type ImageCheck, type EldoradoDeps, type EldoradoItem, type EldoradoResult } from "./destination"
import type { EldoradoImage } from "./offer"
import { makeCollage } from "./collage"
import { getStateStore, googleSheetsApi } from "../../state/index"
import { ensureOwnTab, quoteTab } from "../../state/ownTab"
import { nowStamp } from "../../sheets"

/** Server wiring for publishToEldorado (real network, the sheet, LS_STATE). Server only. */

export const ELDORADO_LOG_HEADERS = ["LINK", "PRICE", "EMPLOYEE", "TITLE", "NOTE", "CREATED_AT", "ELD_OFFER_ID", "ELD_STATUS", "GAME"]
const IMAGE_MAX_BYTES = 10 * 1024 * 1024
const IMAGE_TYPES = /^image\/(jpeg|jpg|png|heic|heif)$/i
const UA = { "user-agent": "Mozilla/5.0 (compatible; LessSting/1.0)" }

// Per-instance read caches (an optimisation only: a cold instance just reads again).
const cache = globalThis as unknown as { __eldLib?: { at: number; v: LibraryGame[] }; __eldAttr?: Map<string, { at: number; v: AttrSpec[] }>; __eldServers?: Map<string, { at: number; v: TradeEnv[] }> }
const FRESH_MS = 60 * 60_000

async function getJson(url: string) {
  const res = await fetch(url, { headers: { accept: "application/json", ...UA } })
  if (!res.ok) throw new Error(`Eldorado library HTTP ${res.status}`)
  return res.json()
}

/**
 * Eldorado's stored image from the upload answer. Live answer (2026-12-02):
 *   { localPaths: ["/offerimages/<file>Small.jpeg", "/offerimages/<file>Large.jpeg", "/offerimages/<file>Original.jpeg"] }
 * while offers store the bare file names ("<file>Small.png"), so the folder is dropped.
 */
export function uploadedImage(body: unknown): EldoradoImage | null {
  const paths = (body as { localPaths?: unknown })?.localPaths
  if (Array.isArray(paths)) {
    const names = paths.filter((x): x is string => typeof x === "string").map(x => x.split("/").pop() || x)
    const pick = (re: RegExp) => names.find(n => re.test(n))
    const original = pick(/Original\.\w+$/i), large = pick(/Large\.\w+$/i), small = pick(/Small\.\w+$/i)
    const any = original || large || small
    if (any) return { smallImage: small || any, largeImage: large || any, originalSizeImage: original || any }
  }
  return objectImage(body)
}

function objectImage(body: unknown): EldoradoImage | null {
  const seen = new Set<unknown>()
  const walk = (x: unknown): EldoradoImage | null => {
    if (!x || typeof x !== "object" || seen.has(x)) return null
    seen.add(x)
    const o = x as Record<string, unknown>
    if (typeof o.largeImage === "string" || typeof o.originalSizeImage === "string") {
      const any = String(o.originalSizeImage || o.largeImage || o.smallImage)
      return { smallImage: String(o.smallImage || any), largeImage: String(o.largeImage || any), originalSizeImage: String(o.originalSizeImage || any) }
    }
    for (const v of Object.values(o)) {
      const hit = walk(v)
      if (hit) return hit
    }
    return null
  }
  return walk(body)
}

/** Download check (first bytes only): reachable from the server, and a type Eldorado takes (JPEG/PNG/HEIC). */
export async function checkImage(url: string): Promise<ImageCheck> {
  if (!/^https:\/\//i.test(url)) return { url, ok: false, problem: "not an https link" }
  try {
    const res = await fetch(url, { headers: { ...UA, range: "bytes=0-2047" } })
    const type = (res.headers.get("content-type") || "").split(";")[0].trim()
    await res.arrayBuffer().catch(() => undefined)
    if (!res.ok) return { url, ok: false, problem: `download refused (HTTP ${res.status})` }
    if (!IMAGE_TYPES.test(type)) return { url, ok: false, problem: `${type || "unknown type"}: Eldorado takes JPEG/PNG/HEIC` }
    return { url, ok: true }
  } catch (e) {
    return { url, ok: false, problem: `download failed: ${e instanceof Error ? e.message : e}` }
  }
}

/** Public library + details and the remembered game picks: no Eldorado login needed (used by Prepare). */
export function eldoradoLibraryDeps(): Pick<EldoradoDeps, "library" | "attributes" | "servers" | "savedGame" | "saveGame"> {
  const store = getStateStore()
  const key = (cat: string) => `gamemap:eldorado:${cat}`
  return {
    async library() {
      if (cache.__eldLib && Date.now() - cache.__eldLib.at < FRESH_MS) return cache.__eldLib.v
      const v = ((await getJson(LIBRARY_URL)) as LibraryGame[]).map(g => ({ gameId: String(g.gameId), category: g.category, gameName: g.gameName, synonymNames: g.synonymNames }))
      cache.__eldLib = { at: Date.now(), v }
      return v
    },
    async attributes(gameId) {
      const m = (cache.__eldAttr ||= new Map())
      const hit = m.get(gameId)
      if (hit && Date.now() - hit.at < FRESH_MS) return hit.v
      const v = (await getJson(attributesUrl(gameId))) as AttrSpec[]
      m.set(gameId, { at: Date.now(), v })
      return v
    },
    async servers(gameId) {
      const m = (cache.__eldServers ||= new Map())
      const hit = m.get(gameId)
      if (hit && Date.now() - hit.at < FRESH_MS) return hit.v
      const v = (((await getJson(gameCategoryUrl(gameId))) as { tradeEnvironments?: TradeEnv[] | null }).tradeEnvironments || []) as TradeEnv[]
      m.set(gameId, { at: Date.now(), v })
      return v
    },
    async savedGame(cat) {
      const v = (await store.get<EldoradoGame>(key(cat)))?.value
      return v?.gameId ? { gameId: String(v.gameId), name: v.name } : null
    },
    async saveGame(cat, game, by) {
      await store.set(key(cat), { gameId: game.gameId, name: game.name, by })
    },
  }
}

export function eldoradoServerDeps(): EldoradoDeps {
  const creds = eldoradoCredentials()
  if (!creds) throw new Error("Eldorado is not set up: add ELDORADO_CLIENT_ID and ELDORADO_CLIENT_SECRET in Vercel")
  const auth = new EldoradoAuth(creds)
  const client = new EldoradoClient(auth, (u, i) => fetch(u, i) as never)

  return {
    ...eldoradoLibraryDeps(),
    async findByTitle(title) {
      // Eldorado refuses long search text ("input too big"): search a short start of the title, compare full titles here.
      let r: Awaited<ReturnType<typeof client.call>> | undefined
      for (const q of searchQueries(title)) {
        r = await client.call("GET", `${OFFERS}?pageIndex=1&pageSize=50&searchQuery=${encodeURIComponent(q)}`)
        if (r.ok || !(r.status === 400 && /too big|too long/i.test(r.text))) break
      }
      if (!r || !r.ok) throw new Error(`Eldorado offer lookup failed (HTTP ${r?.status}): ${r?.messages.join("; ")}`)
      const results = ((r.json as { results?: { id?: string; offerTitle?: string; offerState?: string; offer?: { id?: string; offerTitle?: string; offerState?: string } }[] })?.results || []).map(x => x.offer ?? x)
      const hit = results.find(o => o.offerTitle && sameEldoradoTitle(o.offerTitle, title) && o.offerState !== "Closed")
      return hit?.id ? { id: hit.id, state: hit.offerState } : null
    },
    async uploadImage(url) {
      const d = await downloadImage(url)
      return d.blob ? uploadBlob(d.blob) : { error: d.error }
    },
    async uploadCollage(urls) {
      // option A: picture 5 = one collage of the remaining screenshots (downloaded, combined, uploaded to Eldorado)
      const got = await Promise.all(urls.map(downloadImage))
      const ok = got.filter((g): g is { blob: Blob } => !!g.blob)
      if (!ok.length) return { error: got[0]?.error || "no screenshot for the collage could be downloaded", used: 0 }
      if (ok.length === 1) return { ...(await uploadBlob(ok[0].blob)), used: 1 }
      let jpeg: Buffer
      try {
        jpeg = await makeCollage(await Promise.all(ok.map(async g => Buffer.from(await g.blob.arrayBuffer()))))
      } catch (e) {
        return { error: `collage could not be made: ${e instanceof Error ? e.message : e}`, used: 0 }
      }
      return { ...(await uploadBlob(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }))), used: ok.length }
    },
    async create(body, pause) {
      const r = await client.create(body, pause)
      return { status: r.created.status, messages: r.created.messages, id: r.id, paused: r.paused?.ok, pauseError: r.paused && !r.paused.ok ? `HTTP ${r.paused.status} ${r.paused.messages.join("; ")}` : undefined }
    },
    async log(item, r) {
      await appendEldoradoLog([logRow(item, r, nowStamp())])
    },
  }

  async function downloadImage(url: string): Promise<{ blob?: Blob; error?: string }> {
    if (!/^https:\/\//i.test(url)) return { error: "not an https link" }
    try {
      const res = await fetch(url, { headers: UA })
      const type = (res.headers.get("content-type") || "").split(";")[0].trim()
      if (!res.ok) return { error: `image download HTTP ${res.status}` }
      if (!IMAGE_TYPES.test(type)) return { error: `image type ${type || "unknown"} (Eldorado takes JPEG/PNG/HEIC)` }
      const blob = await res.blob()
      if (blob.size > IMAGE_MAX_BYTES) return { error: "image larger than 10 MB" }
      return { blob }
    } catch (e) {
      return { error: `image download failed: ${e instanceof Error ? e.message : e}` }
    }
  }

  async function uploadBlob(blob: Blob): Promise<{ image?: EldoradoImage; error?: string }> {
      const form = new FormData()
      form.append("image", blob, `image.${blob.type.split("/")[1] || "jpg"}`)
      const res = await fetch(`${ELDORADO_BASE}/api/files/me/Offer`, { method: "POST", headers: { authorization: `Bearer ${await auth.token()}`, accept: "application/json" }, body: form })
      const text = await res.text()
      if (!res.ok) return { error: `Eldorado image upload HTTP ${res.status}${text && !text.startsWith("<") ? `: ${text.slice(0, 200)}` : ""}` }
      let json: unknown = text
      try {
        json = JSON.parse(text)
      } catch {
        /* plain text */
      }
      const image = uploadedImage(json)
      return image ? { image } : { error: `Eldorado image upload answered without an image: ${text.slice(0, 200)}` }
  }
}

/** Shorter and shorter starts of the title, cut at a word, made of plain words only (emoji/symbols dropped). */
export function searchQueries(title: string): string[] {
  const plain = title.replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim()
  const out: string[] = []
  for (const max of [40, 20, 10]) {
    let q = plain.slice(0, max)
    if (plain.length > max && q.includes(" ")) q = q.slice(0, q.lastIndexOf(" "))
    q = q.trim()
    if (q && !out.includes(q)) out.push(q)
  }
  return out.length ? out : [title.slice(0, 10)]
}

export function logRow(item: EldoradoItem, r: EldoradoResult, now: string): string[] {
  const note = ["auto", r.status === "duplicate" ? "already on Eldorado" : "", r.defaulted?.length ? `defaulted: ${r.defaulted.join(", ")}` : "", ...(r.warnings || [])].filter(Boolean).join(" · ")
  return [item.link, item.priceInput, item.seller, item.title, note, now, r.offerId || "", r.status === "created" ? (r.listed ? "listed" : r.paused ? "paused" : "ACTIVE (pause failed)") : r.status, r.game?.name || ""]
}

async function appendEldoradoLog(rows: string[][]) {
  const id = process.env.GOOGLE_SHEET_ID?.trim()
  if (!id) throw new Error("GOOGLE_SHEET_ID not set")
  const api = googleSheetsApi(id)
  const tab = process.env.ELDORADO_SHEET_TAB?.trim() || "ELDORADO"
  await ensureOwnTab(api, tab, ELDORADO_LOG_HEADERS, "Set ELDORADO_SHEET_TAB to another name.")
  await api.append(`${quoteTab(tab)}!A:I`, rows)
}
