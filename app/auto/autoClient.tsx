"use client"

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import NavBar from "../navBar"
import ProgressToast, { NoticeToast, ProgressToastStack } from "@/components/progressToast"
import { aiLimitNotices, type AiUsageLite, type Notice } from "@/lib/auto/aiNotices"
import { EMPLOYEES } from "@/lib/employees"
import { eldoradoItemOf, revalidate, toPublishItem, type ReviewRow } from "@/lib/auto/review"
import {
  actionTargets, badFieldsOf, canPublishRow, isSelectable, newRow, parseFieldInput, pruneSelection, rowProblem, rowsFromPaste, rowsToPrepare,
  selectAll, selectCreated, selectReady, publishTargets, eldoradoImages, needsSheetRow, gbFieldsOf, gameboostPatchOf, imgurAcceptedByEldorado, defaultForImgurPatch, type InputRow, type ResultRow, type Sites,
} from "@/lib/auto/rows"
import { diffWords, titleChanged } from "@/lib/auto/diff"
import { defaultImageProblem } from "@/lib/auto/defaultImages"
import { descriptionTag } from "@/lib/offerRules"
import { CREDENTIALS_MAX, DEFAULT_CREDENTIALS_TEMPLATE, formatDelivery, renderCredentials } from "@/lib/auto/credentials"
import type { PublishResult } from "@/lib/destinations/types"
import type { GameRef } from "@/lib/auto/games"
import type { EldoradoPrep, EldoradoResult } from "@/lib/destinations/eldorado/destination"
import { describeAttribute, type OfferAttribute } from "@/lib/destinations/eldorado/library"
import { eldoradoChecks } from "@/lib/auto/eldoradoChecks"
import { eldoradoLane, gameboostLane, laneSummary, siteImages, type Lane, type LaneTone } from "@/lib/auto/lanes"
import { DEFAULT_ELDORADO_DELIVERY, ELDORADO_ACCOUNT_DELIVERY, isEldoradoDelivery, type EldoradoDelivery } from "@/lib/destinations/eldorado/offer"
import type { EldoradoGame } from "@/lib/destinations/eldorado/library"

const CHUNK = 8 // /api/ai/prepare max (the server reads pages 1.5 s apart, 3 offers in flight)
const PUBLISH_CHUNK = 5 // small calls finish well inside the function time limit (a 20-offer call timed out once)
const GAP_MS = 1500 // between prepare calls (FunPay: ~1 page read per 1.5 s)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

type Settings = {
  seller: string
  deliveryDuration: string
  deliveryUnit: "minutes" | "hours" | "days"
  defaultDescription: string
  deliveryInstructions: string
  /** Credentials message template; [delivery time] is filled from the delivery time. */
  credentialsTemplate: string
  listNow: boolean
  /** Where Publish sends the offers. */
  sites: Sites
  /** Eldorado's own delivery time: account offers only offer 20 minutes or 1 day. */
  eldoradoDelivery: EldoradoDelivery
}
const DEFAULT_SETTINGS: Settings = {
  seller: "", deliveryDuration: "1", deliveryUnit: "hours", defaultDescription: "", deliveryInstructions: "",
  credentialsTemplate: DEFAULT_CREDENTIALS_TEMPLATE, listNow: false, sites: "gameboost", eldoradoDelivery: DEFAULT_ELDORADO_DELIVERY,
}
const SETTINGS_KEY = "ls-auto-settings-v3"
/** Site colours: GameBoost blue, Eldorado yellow. */
const SITE_CLS: Record<Sites, string> = { gameboost: "bg-sky-600 text-white", eldorado: "bg-yellow-400 text-black", both: "bg-gradient-to-r from-sky-600 to-yellow-400 text-black" }

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data as T
}

const inputCls = "border-neutral-600 bg-neutral-200 text-neutral-900"

function Steps({ at }: { at: number }) {
  const steps = ["Your offers", "Prepare: read + clean", "Review", "Publish"]
  return (
    <ol className="flex flex-wrap gap-1 text-xs">
      {steps.map((s, i) => (
        <li key={s} className={`rounded-full px-3 py-1 ${i + 1 === at ? "bg-white font-semibold text-black" : i + 1 < at ? "bg-neutral-600 text-neutral-200" : "bg-neutral-800 text-neutral-400"}`}>
          {i + 1}. {s}
        </li>
      ))}
    </ol>
  )
}

const TONE: Record<LaneTone, string> = {
  ready: "bg-green-700", check: "bg-amber-600 text-black", done: "bg-emerald-600", fail: "bg-red-700", muted: "bg-neutral-600", busy: "bg-neutral-700 animate-pulse", alert: "bg-red-600 animate-pulse font-bold",
}
const SITE_NAME: Record<"gameboost" | "eldorado", string> = { gameboost: "GameBoost", eldorado: "Eldorado" }

/** What ONE site will do / did with the offer: status chip, its game, its id, and its own message. */
function LaneCell({ lane, site, extra }: { lane: Lane; site: "gameboost" | "eldorado"; extra?: React.ReactNode }) {
  const accent = site === "gameboost" ? "text-sky-400" : "text-yellow-300"
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1">
        <span className={`whitespace-nowrap rounded px-1.5 py-0.5 ${TONE[lane.tone]}`}>{lane.label}</span>
        {lane.id && <span className={`font-mono ${accent}`} title={`${SITE_NAME[site]} offer id`}>{lane.id}</span>}
        {extra}
      </div>
      {lane.game && <div className={`truncate ${accent}`} title={`${SITE_NAME[site]} game`}>{lane.game}</div>}
      {lane.note && <div className={`line-clamp-3 ${lane.tone === "fail" || lane.tone === "alert" ? "text-red-300" : lane.tone === "check" ? "text-amber-200" : "text-neutral-400"}`} title={lane.note}>{lane.note}</div>}
    </div>
  )
}

/** Counts per status for one site, in its colour. */
function SiteSummary({ site, counts }: { site: "gameboost" | "eldorado"; counts: Record<string, number> }) {
  const border = site === "gameboost" ? "border-sky-500 text-sky-400" : "border-yellow-400 text-yellow-300"
  return (
    <div className={`flex flex-wrap items-center gap-1.5 rounded border-l-4 bg-neutral-800/70 px-2 py-1.5 ${border}`}>
      <b>{SITE_NAME[site]}</b>
      {Object.entries(counts).map(([k, n]) => <span key={k} className="rounded bg-neutral-700 px-1.5 py-0.5 text-neutral-100">{k} {n}</span>)}
    </div>
  )
}

/** Cleaned title, and under it the original with what cleaning removed struck through in red. */
function TitleCell({ row }: { row: ResultRow }) {
  const original = row.original.title || ""
  const changed = !!original && !!row.title && titleChanged(original, row.title)
  return (
    <div>
      <div className="truncate font-medium text-white" title={row.title}>{row.title || row.link}</div>
      {changed && (
        <div className="truncate text-[11px] text-neutral-400" title={`Original: ${original}`}>
          <span className="mr-1 rounded bg-neutral-700 px-1 text-[10px] uppercase tracking-wide">original</span>
          {diffWords(original, row.title).map((p, i) =>
            p.kind === "added" ? null : (
              <span key={i} className={p.kind === "removed" ? "text-red-400 line-through" : ""}>{p.text} </span>
            )
          )}
        </div>
      )}
    </div>
  )
}

export default function AutoClient() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [inputs, setInputs] = useState<InputRow[]>(() => Array.from({ length: 5 }, () => newRow()))
  const [bulkPrice, setBulkPrice] = useState("")
  /** "Offers submitted today" for the chosen seller: same count as the / tab (always re-read from the sheet). */
  const [today, setToday] = useState<{ loading: boolean; count: number; error?: string } | null>(null)
  const refreshToday = useCallback(async (seller: string) => {
    if (!seller) return setToday(null)
    setToday(t => ({ loading: true, count: t?.count ?? 0 }))
    try {
      const res = await fetch(`/api/offers/count?employee=${encodeURIComponent(seller)}`)
      const data = await res.json().catch(() => ({}))
      setToday({ loading: false, count: Number(data.count) || 0, error: res.ok ? undefined : data.error || `Could not read the sheet (error ${res.status})` })
    } catch {
      setToday({ loading: false, count: 0, error: "Could not reach the server" })
    }
  }, [])
  /** Row just added with "Add row": its link box gets the cursor. */
  const [focusRow, setFocusRow] = useState<string | null>(null)
  const [paste, setPaste] = useState("")
  const [showPaste, setShowPaste] = useState(false)
  const [rows, setRows] = useState<ResultRow[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | { what: string; done: number; total: number }>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [notices, setNotices] = useState<Notice[]>([])
  // Keys of notifications already shown (a ref, so every chunk of one prepare run sees the latest set)
  const seenNotices = useRef<Set<string> | null>(null)
  const seen = () => {
    if (!seenNotices.current) {
      try {
        seenNotices.current = new Set(JSON.parse(sessionStorage.getItem("ls-ai-notices") || "[]"))
      } catch {
        seenNotices.current = new Set()
      }
    }
    return seenNotices.current
  }
  /** New AI-limit notifications from a prepare answer (each shown once per day and browser tab). */
  const onAiUsage = (usage: AiUsageLite[] | undefined) => {
    if (!usage?.length) return
    const fresh = aiLimitNotices(usage, seen(), new Date().toISOString().slice(0, 10))
    if (!fresh.length) return
    fresh.forEach(n => seen().add(n.key))
    try {
      sessionStorage.setItem("ls-ai-notices", JSON.stringify([...seen()]))
    } catch {
      /* ignore */
    }
    setNotices(prev => [...prev, ...fresh])
  }

  /* ---- settings (incl. the seller), remembered per browser ---- */
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null")
      if (saved && typeof saved === "object") setSettings({ ...DEFAULT_SETTINGS, ...saved })
    } catch {
      /* storage unavailable */
    }
  }, [])
  // re-read the seller's count whenever the seller changes (also when the remembered seller loads)
  useEffect(() => {
    void refreshToday(settings.seller)
  }, [settings.seller, refreshToday])

  const saveSettings = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch }
    setSettings(next)
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }

  /* ---- step 1: input rows ---- */
  const toPrepare = useMemo(() => rowsToPrepare(inputs, settings.seller), [inputs, settings.seller])
  const filled = inputs.filter(r => r.link.trim()).length
  const setInput = (id: string, patch: Partial<InputRow>) => setInputs(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)))
  const addPasted = () => {
    const added = rowsFromPaste(paste, bulkPrice.trim())
    if (!added.length) return
    setInputs(prev => [...prev.filter(r => r.link.trim()), ...added])
    setPaste("")
    setShowPaste(false)
  }

  /* ---- results helpers ---- */
  const updateRows = (fn: (prev: ResultRow[]) => ResultRow[]) =>
    setRows(prev => {
      const next = fn(prev)
      setSelected(sel => pruneSelection(next, sel))
      return next
    })
  const patchRow = (key: string, patch: Partial<ResultRow>) => updateRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)))
  const edit = (key: string, patch: Partial<ResultRow>) =>
    updateRows(prev =>
      prev.map(r =>
        r.key === key
          ? // editing a row whose publish failed clears the old error: it goes back to ready/check and can be published again
            {
              ...(revalidate({ ...r, ...patch } as ReviewRow) as ResultRow),
              key,
              result: r.result?.status === "failed" ? undefined : r.result,
              // already on GameBoost: remember what changed, sent with "Update on GameBoost"
              ...(r.result?.status === "created" ? { gbChanges: [...new Set([...(r.gbChanges || []), ...gbFieldsOf(patch)])] } : {}),
              // new image links: the Eldorado image check from Prepare no longer applies (details stay as reviewed)
              ...(patch.images && r.eldoradoPrep?.status === "ok" && !patch.eldoradoPrep ? { eldoradoPrep: { ...r.eldoradoPrep, images: undefined } } : {}),
            }
          : r
      )
    )

  /** Step 2: prepare in chunks; `picks` = categoryId -> game chosen by the user. Rows with the same key are replaced. */
  async function prepare(lines: { key: string; link: string; price: string; seller: string }[], picks: Record<string, GameRef> = {}) {
    setError(null)
    setBusy({ what: "Reading and cleaning offers", done: 0, total: lines.length })
    try {
      for (let i = 0; i < lines.length; i += CHUNK) {
        if (i > 0) await sleep(GAP_MS)
        const chunk = lines.slice(i, i + CHUNK)
        const data = await postJson<{ results: ReviewRow[]; aiUsage?: AiUsageLite[] }>("/api/ai/prepare", {
          items: chunk.map(({ link, price, seller }) => ({ link, price, seller })),
          picks,
          defaultDescription: settings.defaultDescription || undefined,
        })
        onAiUsage(data.aiUsage)
        const fresh: ResultRow[] = data.results.map((r, j) => ({ ...r, key: chunk[j].key }))
        updateRows(prev => {
          const map = new Map(prev.map(r => [r.key, r]))
          for (const r of fresh) map.set(r.key, r)
          return [...map.values()]
        })
        setSelected(prev => new Set([...prev, ...fresh.filter(canPublishRow).map(r => r.key)]))
        setBusy({ what: "Reading and cleaning offers", done: Math.min(lines.length, i + chunk.length), total: lines.length })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const start = () => {
    setRows([])
    setSelected(new Set())
    setOpen(null)
    setNotice(null)
    void prepare(toPrepare)
  }

  /* ---- step 3 helpers: unknown games, missing images ---- */
  const unknown = useMemo(() => {
    const m = new Map<string, { category: string; keys: string[] }>()
    for (const r of rows) {
      if (r.result || r.game || !r.categoryId || !r.flags.some(f => f.code === "game_unknown")) continue
      const g = m.get(r.categoryId) || { category: r.category || r.categoryId, keys: [] }
      g.keys.push(r.key)
      m.set(r.categoryId, g)
    }
    return [...m.entries()]
  }, [rows])
  const applyGame = (categoryId: string, game: GameRef) => {
    const keys = unknown.find(([id]) => id === categoryId)?.[1].keys || []
    void prepare(rows.filter(r => keys.includes(r.key)).map(r => ({ key: r.key, link: r.link, price: r.priceInput, seller: r.seller })), { [categoryId]: game })
  }

  const noImages = useMemo(() => {
    const m = new Map<number, { game: NonNullable<ResultRow["game"]>; keys: string[] }>()
    for (const r of rows) {
      // imgur-only offers need a default image only when Eldorado accepted their screenshots (they then go to GameBoost with it)
      const imgurWaiting = r.imgurImages && imgurAcceptedByEldorado(r) && !r.gameDefaultImage
      if (r.result || !r.game || r.images.length || (r.imgurImages && !imgurWaiting) || r.status === "duplicate" || r.status === "dead") continue
      const g = m.get(r.game.id) || { game: r.game, keys: [] }
      g.keys.push(r.key)
      m.set(r.game.id, g)
    }
    return [...m.values()]
  }, [rows])
  async function saveDefaultImage(game: NonNullable<ResultRow["game"]>, url: string) {
    await postJson("/api/auto/default-image", { gameId: game.id, gameName: game.name, url })
    updateRows(prev =>
      prev.map(r => {
        if (r.result || r.game?.id !== game.id || r.images.length) return r
        if (r.imgurImages) {
          const patch = defaultForImgurPatch({ ...r, gameDefaultImage: url })
          return patch ? { ...(revalidate({ ...r, ...patch, gameDefaultImage: url } as ReviewRow) as ResultRow), key: r.key } : { ...r, gameDefaultImage: url }
        }
        const flags = [...r.flags.filter(f => f.code !== "default_image"), { level: "warn" as const, code: "default_image", message: `No images on the offer: the default image for ${game.name} is used` }]
        return { ...(revalidate({ ...r, images: [url], defaultImage: true, flags } as ReviewRow) as ResultRow), key: r.key }
      })
    )
    setNotice(`Default image saved for ${game.name}. It is used from now on for ${game.name} offers without images.`)
  }

  /* ---- step 4: actions on ticked rows ---- */
  const targets = actionTargets(rows, selected)

  const pub = publishTargets(rows, selected, settings.sites)

  async function publish() {
    const list = pub.gameboost
    const eld = pub.eldorado
    if (!list.length && !eld.length) return
    const mode = settings.listNow ? "LISTED for sale right away" : "created as hidden DRAFTS"
    const parts = [
      list.length ? `${list.length} offer(s) to GameBoost (${mode})` : "",
      eld.length ? `${eld.length} offer(s) to Eldorado (${settings.listNow ? "LISTED for sale right away" : "created as drafts = paused"})` : "",
    ].filter(Boolean)
    if (!window.confirm(`Publish ${parts.join(" and ")} for seller ${(list[0] || eld[0]).seller}? Everything is logged to the sheet.`)) return
    setError(null)
    setNotice(null)
    const gbNotice = list.length ? await publishGameBoost(list) : null
    const eldNotice = eld.length ? await publishEldorado(eld) : null
    setNotice([gbNotice, eldNotice].filter(Boolean).join(" ") || null)
  }

  async function publishGameBoost(list: ResultRow[]): Promise<string | null> {
    setBusy({ what: "Publishing", done: 0, total: list.length })
    let created = 0
    try {
      for (let i = 0; i < list.length; i += PUBLISH_CHUNK) {
        const chunk = list.slice(i, i + PUBLISH_CHUNK)
        const data = await postJson<{ results: PublishResult[] }>("/api/auto/publish", {
          items: chunk.map(r => toPublishItem(r)),
          settings: {
            listNow: settings.listNow,
            deliveryDuration: Number(settings.deliveryDuration),
            deliveryUnit: settings.deliveryUnit,
            defaultDescription: settings.defaultDescription || undefined,
            deliveryInstructions: settings.deliveryInstructions || undefined,
            credentialsTemplate: settings.credentialsTemplate,
          },
        })
        const byRef = new Map(data.results.map(r => [r.ref, r]))
        created += data.results.filter(r => r.status === "created").length
        updateRows(prev => prev.map(r => (byRef.has(r.key) ? { ...r, result: byRef.get(r.key) } : r)))
        setBusy({ what: "Publishing", done: Math.min(list.length, i + chunk.length), total: list.length })
      }
      void refreshToday(settings.seller)
      return `${created} offer(s) ${settings.listNow ? "listed" : "created as drafts"} on GameBoost.`
    } catch (e) {
      setError(
        `${e instanceof Error ? e.message : String(e)}. Some offers may already be on GameBoost. It is safe to press Publish again: ` +
          "offers that already exist are found by title and only their sheet row is added, they are not created twice."
      )
      return null
    } finally {
      setBusy(null)
    }
  }

  /* ---- Eldorado: same rows, the server does game, details, images, create + pause ---- */
  const [eldPicks, setEldPicks] = useState<Record<string, EldoradoGame>>({})
  const [eldGames, setEldGames] = useState<EldoradoGame[] | null>(null)
  const wantsEldorado = settings.sites !== "gameboost"
  const needsEldGame = rows.some(r => r.eldorado?.status === "needs_game" || r.eldoradoPrep?.status === "needs_game")
  // Prepare for Eldorado (game + details from the FunPay parameters) as soon as Eldorado is chosen: public data only.
  const eldInFlight = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!wantsEldorado || busy) return
    const todo = rows.filter(r => !r.eldoradoPrep && !eldInFlight.current.has(r.key) && r.categoryId && ["ready", "needs_review"].includes(r.status) && !r.deleted)
    if (!todo.length) return
    todo.forEach(r => eldInFlight.current.add(r.key))
    void (async () => {
      for (let i = 0; i < todo.length; i += 30) {
        const chunk = todo.slice(i, i + 30)
        try {
          const data = await postJson<{ results: EldoradoPrep[] }>("/api/eldorado/prepare", {
            items: chunk.map(r => ({
              ref: r.key, categoryId: r.categoryId, category: r.category, gameNames: r.game ? [r.game.name] : [], params: r.params || {},
              images: eldoradoImages(r).slice(0, 5), text: `${r.title}\n${r.description}`.slice(0, 4000),
            })),
            eldoradoPicks: eldPicks,
          })
          const byRef = new Map(data.results.map(x => [x.ref, x]))
          updateRows(prev =>
            prev.map(r => {
              if (!byRef.has(r.key)) return r
              const next = { ...r, eldoradoPrep: byRef.get(r.key) }
              // imgur-only screenshots accepted by Eldorado: GameBoost gets the game's default image (marked)
              const patch = defaultForImgurPatch(next)
              return patch ? { ...(revalidate({ ...next, ...patch } as ReviewRow) as ResultRow), key: r.key } : next
            })
          )
        } catch (e) {
          const msg = `Eldorado details could not be prepared: ${e instanceof Error ? e.message : e}`
          updateRows(prev => prev.map(r => (chunk.some(c => c.key === r.key) ? { ...r, eldoradoPrep: { ref: r.key, status: "error", message: msg } } : r)))
        } finally {
          chunk.forEach(r => eldInFlight.current.delete(r.key))
        }
      }
    })()
  }, [wantsEldorado, rows, busy, eldPicks])
  useEffect(() => {
    if (!needsEldGame || eldGames) return
    fetch("/api/eldorado/games").then(r => r.json()).then(d => setEldGames(d.games || [])).catch(() => setEldGames([]))
  }, [needsEldGame, eldGames])
  function pickEldoradoGame(categoryId: string, gameId: string) {
    const g = eldGames?.find(x => x.gameId === gameId)
    if (!g) return
    setEldPicks(p => ({ ...p, [categoryId]: g }))
    updateRows(prev =>
      prev.map(r =>
        r.categoryId === categoryId && r.eldorado?.status !== "created" && r.eldorado?.status !== "duplicate" ? { ...r, eldorado: undefined, eldoradoPrep: undefined } : r
      )
    )
    setNotice(`Eldorado game for this category: ${g.name} (remembered from now on). Its game details are being filled in.`)
  }

  async function publishEldorado(list: ResultRow[]): Promise<string | null> {
    setBusy({ what: "Publishing to Eldorado", done: 0, total: list.length })
    const counts = { created: 0, notPaused: 0, failed: 0 }
    try {
      for (let i = 0; i < list.length; i += 3) {
        const chunk = list.slice(i, i + 3)
        const data = await postJson<{ results: EldoradoResult[] }>("/api/auto/eldorado", {
          items: chunk.map(r => eldoradoItemOf(r)),
          settings: {
            listNow: settings.listNow,
            deliveryDuration: Number(settings.deliveryDuration),
            deliveryUnit: settings.deliveryUnit,
            defaultDescription: settings.defaultDescription || undefined,
            credentialsTemplate: settings.credentialsTemplate,
            eldoradoDelivery: isEldoradoDelivery(settings.eldoradoDelivery) ? settings.eldoradoDelivery : DEFAULT_ELDORADO_DELIVERY,
          },
          eldoradoPicks: eldPicks,
        })
        const byRef = new Map(data.results.map(r => [r.ref, r]))
        for (const r of data.results) {
          if (r.status === "created") counts.created++
          if (r.status === "created" && !r.paused) counts.notPaused++
          if (r.status === "failed") counts.failed++
        }
        updateRows(prev => prev.map(r => (byRef.has(r.key) ? { ...r, eldorado: byRef.get(r.key) } : r)))
        setBusy({ what: "Publishing to Eldorado", done: Math.min(list.length, i + chunk.length), total: list.length })
      }
      if (counts.notPaused) setError(`⚠ ${counts.notPaused} Eldorado offer(s) were created but could NOT be paused: they are on sale. Pause them on Eldorado now.`)
      return `${counts.created} offer(s) ${settings.listNow ? "listed" : "created as drafts (paused)"} on Eldorado${counts.failed ? `, ${counts.failed} failed (see the rows)` : ""}.`
    } catch (e) {
      setError(`Eldorado: ${e instanceof Error ? e.message : String(e)}. Pressing Publish again is safe: offers already on Eldorado are found by title and not created twice.`)
      return null
    } finally {
      setBusy(null)
    }
  }

  /**
   * Offers created on GameBoost whose sheet row could not be written: send them through the normal publish again. The server
   * finds each one on GameBoost by title and only adds the missing sheet row (never creates it twice); if the title is in the
   * sheet by now, it says "duplicate", which here means the row is there.
   */
  async function writeToSheet(list: ResultRow[]) {
    if (!list.length) return
    setError(null)
    setNotice(null)
    setBusy({ what: "Writing to the sheet", done: 0, total: list.length })
    let ok = 0
    try {
      for (let i = 0; i < list.length; i += PUBLISH_CHUNK) {
        const chunk = list.slice(i, i + PUBLISH_CHUNK)
        const data = await postJson<{ results: PublishResult[] }>("/api/auto/publish", {
          items: chunk.map(r => toPublishItem(r)),
          settings: {
            listNow: settings.listNow, deliveryDuration: Number(settings.deliveryDuration), deliveryUnit: settings.deliveryUnit,
            defaultDescription: settings.defaultDescription || undefined, deliveryInstructions: settings.deliveryInstructions || undefined, credentialsTemplate: settings.credentialsTemplate,
          },
        })
        const byRef = new Map(data.results.map(x => [x.ref, x]))
        ok += data.results.filter(x => x.status === "duplicate" || (x.status === "created" && !x.sheetMissing)).length
        updateRows(prev =>
          prev.map(r => {
            const x = byRef.get(r.key)
            if (!x) return r
            if (x.status === "duplicate" || (x.status === "created" && !x.sheetMissing)) {
              return { ...r, result: { ...r.result!, sheetMissing: false, warning: x.status === "duplicate" ? "in the sheet" : "sheet row added (not created again)" } }
            }
            return { ...r, result: { ...r.result!, warning: x.error || x.warning || r.result!.warning } }
          })
        )
        setBusy({ what: "Writing to the sheet", done: Math.min(list.length, i + chunk.length), total: list.length })
      }
      setNotice(`${ok} of ${list.length} sheet row(s) written.`)
      void refreshToday(settings.seller)
    } catch (e) {
      setError(`Write to sheet: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(null)
    }
  }

  /** Send the edits made to offers already on GameBoost (one PATCH per offer, only the changed fields), after a confirmation. */
  async function updateOnGameBoost(list: ResultRow[]) {
    if (!list.length) return
    if (!window.confirm(`Send your edits for ${list.length} offer(s) to GameBoost? (only the changed fields; GameBoost allows 10 changes per offer per hour)`)) return
    await runOnOffers(list, "Updating on GameBoost", async r => {
      const data = await fetch(`/api/gameboost/offers/${r.result!.offerId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(gameboostPatchOf(r)) })
      const j = await data.json().catch(() => ({}))
      if (!data.ok) throw new Error(j.error || `HTTP ${data.status}`)
      return { gbChanges: undefined, result: { ...r.result!, offerStatus: j.offer?.status || r.result!.offerStatus, warning: j.sheetWarning } }
    })
  }

  /** Eldorado: list (resume) or pause created offers, one call per offer, after a confirmation. */
  async function setEldoradoState(list: ResultRow[], action: "resume" | "pause") {
    if (!list.length) return
    if (!window.confirm(`${action === "resume" ? "Put" : "Pause"} ${list.length} offer(s) ${action === "resume" ? "ON SALE" : "(not for sale)"} on Eldorado?`)) return
    await runOnOffers(list, action === "resume" ? "Listing on Eldorado" : "Pausing on Eldorado", async r => {
      await postJson("/api/eldorado/pause", { offerId: r.eldorado!.offerId, action })
      return { eldorado: { ...r.eldorado!, paused: action === "pause", listed: action === "resume", warnings: undefined } }
    })
  }

  /** One GameBoost call per offer, one after another (stays far below the write limits). */
  async function runOnOffers(list: ResultRow[], what: string, call: (r: ResultRow) => Promise<Partial<ResultRow>>) {
    setError(null)
    setNotice(null)
    setBusy({ what, done: 0, total: list.length })
    let ok = 0
    for (const [i, r] of list.entries()) {
      patchRow(r.key, { busy: true, actionError: undefined })
      try {
        patchRow(r.key, { ...(await call(r)), busy: false })
        ok++
      } catch (e) {
        patchRow(r.key, { busy: false, actionError: e instanceof Error ? e.message : String(e) })
      }
      setBusy({ what, done: i + 1, total: list.length })
    }
    setBusy(null)
    setNotice(`${what}: ${ok} of ${list.length} done${ok < list.length ? " (see the red notes in the table)" : ""}.`)
  }

  const setVisibility = (list: ResultRow[], action: "list" | "unlist") =>
    runOnOffers(list, action === "list" ? "Listing" : "Moving back to draft", async r => {
      let patch: Partial<ResultRow> = {}
      if (action === "list" && r.gbChanges?.length) {
        // edits not sent yet (e.g. a fixed image): send them first, otherwise GameBoost lists the old version (or refuses)
        const res = await fetch(`/api/gameboost/offers/${r.result!.offerId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(gameboostPatchOf(r)) })
        const j = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(`Update before listing failed: ${j.error || `HTTP ${res.status}`}`)
        patch = { gbChanges: undefined }
      }
      const data = await postJson<{ offer?: { status?: string } }>(`/api/gameboost/offers/${r.result!.offerId}/visibility`, { action })
      return { ...patch, result: { ...r.result!, offerStatus: data.offer?.status || (action === "list" ? "listed" : "draft"), warning: undefined } }
    })

  async function remove(list: ResultRow[]) {
    if (!list.length) return
    if (!window.confirm(`PERMANENTLY delete ${list.length} offer(s) from GameBoost? Their sheet rows are kept and marked "deleted". This cannot be undone.`)) return
    await runOnOffers(list, "Deleting", async r => {
      const res = await fetch(`/api/gameboost/offers/${r.result!.offerId}`, { method: "DELETE" })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      return { deleted: true, actionError: data.sheetWarning }
    })
  }

  /* ---- render ---- */
  const showGb = settings.sites !== "eldorado"
  const selectable = rows.filter(isSelectable)
  const allTicked = selectable.length > 0 && selectable.every(r => selected.has(r.key))
  const toggle = (key: string, on: boolean) => setSelected(s => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n })
  const step = rows.some(r => r.result) ? 4 : rows.length ? 3 : busy ? 2 : 1
  const imgurCount = rows.filter(r => !r.result && r.imgurImages && !r.images.length).length
  const credentialsPreview = renderCredentials(settings.credentialsTemplate, Number(settings.deliveryDuration) || 1, settings.deliveryUnit)
  const cleanedCount = rows.filter(r => r.original.title && titleChanged(r.original.title, r.title)).length

  return (
    <section className="flex w-full max-w-[1300px] justify-center px-4 py-10">
      <Card className="w-full border-0 bg-neutral-700/70">
        <CardHeader className="space-y-3 border-b border-b-neutral-400">
          <NavBar active="auto" />
          <div>
            <CardTitle className="text-white">Batch listing</CardTitle>
            <CardDescription>Paste FunPay offers with a price. The app reads each offer, cleans the title and description, and fills the game details. You review, then publish.</CardDescription>
          </div>
          <Steps at={step} />
        </CardHeader>

        <CardContent className="space-y-5 pt-4 text-white">
          {/* ================= 1. your offers ================= */}
          <div className="space-y-3 rounded-lg border border-neutral-600 bg-neutral-800/60 p-3">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="mb-1 block text-sm font-semibold text-neutral-200">Seller (you)</label>
                <Select value={settings.seller} onValueChange={v => saveSettings({ seller: v })}>
                  <SelectTrigger className={`${inputCls} w-36 ${settings.seller ? "" : "ring-2 ring-yellow-500"}`}><SelectValue placeholder="Choose seller" /></SelectTrigger>
                  <SelectContent className="bg-neutral-200">{EMPLOYEES.map(e => <SelectItem key={e} value={e}>{e}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="min-w-[180px] flex-1">
                <label className="mb-1 block text-sm text-neutral-300">Price for all</label>
                <Input className={inputCls} placeholder="e.g. 100 or x2" value={bulkPrice} onChange={e => setBulkPrice(e.target.value)} />
              </div>
              <Button type="button" variant="secondary" disabled={!bulkPrice.trim()} onClick={() => setInputs(prev => prev.map(r => ({ ...r, price: bulkPrice.trim() })))}>Apply price to all</Button>
              <Button type="button" variant="secondary" onClick={() => setInputs(prev => [...prev, ...Array.from({ length: 10 }, () => newRow())])}>➕ Add 10 rows</Button>
              <Button type="button" variant="secondary" onClick={() => setShowPaste(v => !v)}>📋 Paste many links</Button>
            </div>
            {!settings.seller && <p className="text-xs text-yellow-300">Choose your seller code first: every offer in this batch is listed under it.</p>}
            {settings.seller && today && (
              <p className="text-base font-medium text-white">
                {today.loading ? "Checking today's submissions..." : `Offers submitted today: ${today.count}`}
                {today.error && <span className="ml-2 rounded bg-red-950/40 p-1 text-sm text-red-300">{today.error}</span>}
              </p>
            )}

            {showPaste && (
              <div className="space-y-2 rounded-lg border border-neutral-600 bg-neutral-900 p-3">
                <p className="text-xs text-neutral-400">One link per line, optionally followed by its price. Lines without a price use &quot;Price for all&quot;.</p>
                <Textarea className="bg-neutral-200 font-mono text-xs text-neutral-900" rows={6} value={paste} onChange={e => setPaste(e.target.value)} placeholder={"https://funpay.com/en/lots/offer?id=81847225 x1.5\nhttps://funpay.com/en/lots/offer?id=81843891"} />
                <Button type="button" onClick={addPasted} disabled={!paste.trim()}>Add these rows</Button>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="hidden grid-cols-[2rem_1fr_9rem_2rem] gap-2 px-1 text-xs text-neutral-400 sm:grid">
                <span>#</span><span>FunPay offer link</span><span>Price (or x2)</span><span />
              </div>
              {inputs.map((r, i) => {
                const problem = rowProblem(r)
                return (
                  <div key={r.id} className={`grid grid-cols-[2rem_1fr] gap-2 rounded-lg border bg-neutral-900 p-2 sm:grid-cols-[2rem_1fr_9rem_2rem] ${problem ? "border-yellow-600" : "border-neutral-700"}`}>
                    <span className="pt-2 text-xs text-neutral-500">{i + 1}</span>
                    <div>
                      <Input className={inputCls} placeholder="https://funpay.com/en/lots/offer?id=..." value={r.link} autoFocus={r.id === focusRow} onChange={e => setInput(r.id, { link: e.target.value })} />
                      {problem && <p className="mt-1 text-xs text-yellow-300">⚠ {problem}</p>}
                    </div>
                    <Input className={`${inputCls} col-start-2 sm:col-start-auto`} placeholder="100 or x2" value={r.price} onChange={e => setInput(r.id, { price: e.target.value })} />
                    <button type="button" title="Remove row" className="col-start-2 text-neutral-400 hover:text-red-400 sm:col-start-auto" onClick={() => setInputs(prev => (prev.length > 1 ? prev.filter(x => x.id !== r.id) : [newRow()]))}>✕</button>
                  </div>
                )
              })}
              <button
                type="button"
                onClick={() => {
                  const row = newRow()
                  setFocusRow(row.id)
                  setInputs(prev => [...prev, row])
                }}
                className="w-full rounded-lg border border-dashed border-neutral-600 py-2 text-sm text-neutral-300 hover:border-neutral-400 hover:bg-neutral-800/60 hover:text-white"
              >
                ➕ Add row
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-neutral-700 pt-3">
              <Button onClick={start} disabled={!!busy || !toPrepare.length} className="bg-sky-600 hover:bg-sky-500">
                Prepare {toPrepare.length || ""} offer{toPrepare.length === 1 ? "" : "s"}
              </Button>
              <span className="text-xs text-neutral-400">
                Reads each FunPay page, removes banned words / contacts / ads / seller talk from the title and description, checks duplicates by the original title, fills the game details.
                {filled > toPrepare.length && settings.seller ? ` ${filled - toPrepare.length} row(s) skipped (see warnings).` : ""}
              </span>
              <button type="button" className="ml-auto text-xs text-neutral-400 underline" onClick={() => setInputs(Array.from({ length: 5 }, () => newRow()))}>Clear rows</button>
            </div>
          </div>

          {(busy || notices.length > 0) && (
            <ProgressToastStack>
              {notices.map(n => (
                <NoticeToast key={n.key} tone={n.tone} title={n.title} body={n.body} onClose={() => setNotices(prev => prev.filter(x => x.key !== n.key))} />
              ))}
              {busy && <ProgressToast label={busy.what} done={busy.done} total={busy.total} color={busy.what === "Deleting" ? "bg-red-500" : busy.what === "Publishing" ? "bg-sky-500" : "bg-green-500"} />}
            </ProgressToastStack>
          )}
          {error && <p className="rounded bg-red-950/60 p-2 text-sm text-red-200">{error}</p>}
          {notice && <p className="rounded bg-sky-950/60 p-2 text-sm text-sky-200">{notice}</p>}

          {/* ================= 3. needs you: games, images ================= */}
          {unknown.length > 0 && (
            <div className="space-y-2 rounded-lg border border-yellow-700 bg-yellow-950/40 p-3 text-sm">
              <p className="font-semibold">Which GameBoost game? <span className="font-normal text-neutral-300">(asked once per FunPay category, then remembered)</span></p>
              {unknown.map(([id, g]) => <GamePicker key={id} category={g.category} count={g.keys.length} disabled={!!busy} onPick={game => applyGame(id, game)} />)}
            </div>
          )}
          {noImages.length > 0 && (
            <div className="space-y-2 rounded-lg border border-yellow-700 bg-yellow-950/40 p-3 text-sm">
              <p className="font-semibold">Offers without images <span className="font-normal text-neutral-300">(set a default image once per game; it is saved in the sheet&apos;s DEFAULT_IMG tab and used from now on)</span></p>
              {noImages.map(g => <DefaultImageInput key={g.game.id} game={g.game} count={g.keys.length} disabled={!!busy} onSave={url => saveDefaultImage(g.game, url)} />)}
            </div>
          )}

          {imgurCount > 0 && (
            <div className="rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm">
              <p className="font-semibold">Screenshots only on imgur <span className="font-normal text-neutral-300">({imgurCount} offer{imgurCount === 1 ? "" : "s"}, red &quot;imgur&quot; badge)</span></p>
              <p className="text-xs text-neutral-300">GameBoost does not accept imgur links. These offers DO have screenshots: open the row, download them from the imgur link in the description and add other image links (e.g. postimg). The default image is not used for them.{wantsEldorado && <span className="text-yellow-300"> Eldorado is not affected: the imgur screenshots are uploaded to Eldorado automatically.</span>}</p>
            </div>
          )}

          {/* ================= 3. review  +  4. publish ================= */}
          {rows.length > 0 && (
            <div className="space-y-3 rounded-lg border border-neutral-600 bg-neutral-900 p-3">
              <div className="grid gap-2 text-xs md:grid-cols-2">
                {showGb && <SiteSummary site="gameboost" counts={laneSummary(rows, gameboostLane)} />}
                {wantsEldorado && <SiteSummary site="eldorado" counts={laneSummary(rows, eldoradoLane)} />}
              </div>
              <p className="rounded bg-neutral-800 px-2 py-1.5 text-xs text-neutral-300">
                <b>Titles were cleaned during Prepare</b> ({cleanedCount} of {rows.length} changed). The white line is what will be listed; under it, the
                original FunPay title with removed words <span className="text-red-400 line-through">struck through in red</span> (banned words, site names,
                contacts, ads). Click a row to see the description, removed sentences and game details, and to edit before publishing.
              </p>

              {/* publish settings, next to the publish buttons */}
              <div className="rounded border border-neutral-700 bg-neutral-800/60 p-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">Publishing:</span>
                  <div className="flex overflow-hidden rounded-md border border-neutral-600">
                    {[{ v: false, t: "Create as draft" }, { v: true, t: "List immediately" }].map(o => (
                      <button key={o.t} type="button" onClick={() => saveSettings({ listNow: o.v })}
                        className={`px-3 py-1.5 ${settings.listNow === o.v ? (o.v ? "bg-emerald-600 font-semibold" : "bg-sky-600 font-semibold") : "bg-neutral-800 text-neutral-300 hover:bg-neutral-700"}`}>
                        {o.t}
                      </button>
                    ))}
                  </div>
                  <span className="font-semibold">to</span>
                  <div className="flex overflow-hidden rounded-md border border-neutral-600">
                    {([["gameboost", "GameBoost"], ["eldorado", "Eldorado"], ["both", "Both"]] as const).map(([v, t]) => (
                      <button key={v} type="button" onClick={() => saveSettings({ sites: v })}
                        className={`px-3 py-1.5 ${settings.sites === v ? `${SITE_CLS[v]} font-semibold` : "bg-neutral-800 text-neutral-300 hover:bg-neutral-700"}`}>
                        {t}
                      </button>
                    ))}
                  </div>
                  {settings.sites !== "gameboost" && (
                    <>
                      <label className="flex items-center gap-1 text-yellow-300">Eldorado delivery
                        <select className="rounded bg-yellow-200 px-1 py-1 text-neutral-900" value={isEldoradoDelivery(settings.eldoradoDelivery) ? settings.eldoradoDelivery : DEFAULT_ELDORADO_DELIVERY}
                          onChange={e => saveSettings({ eldoradoDelivery: e.target.value as EldoradoDelivery })}>
                          {ELDORADO_ACCOUNT_DELIVERY.map(([c, t]) => <option key={c} value={c}>{t}</option>)}
                        </select>
                      </label>

                    </>
                  )}
                  <span className="text-neutral-300">{showGb && <span className="text-sky-400">GameBoost </span>}delivery {formatDelivery(Number(settings.deliveryDuration) || 1, settings.deliveryUnit)} · seller {settings.seller || "—"}</span>
                  <button type="button" className="underline" onClick={() => setShowSettings(v => !v)}>{showSettings ? "hide settings" : "change settings"}</button>
                </div>
                {showSettings && (
                  <div className="mt-2 grid gap-2 md:grid-cols-[auto_1fr]">
                    <label className="flex items-center gap-2">Guaranteed delivery
                      <Input className={`${inputCls} h-8 w-16`} inputMode="numeric" value={settings.deliveryDuration} onChange={e => saveSettings({ deliveryDuration: e.target.value.replace(/\D/g, "") })} />
                      <Select value={settings.deliveryUnit} onValueChange={v => saveSettings({ deliveryUnit: v as Settings["deliveryUnit"] })}>
                        <SelectTrigger className={`${inputCls} h-8 w-28`}><SelectValue /></SelectTrigger>
                        <SelectContent className="bg-neutral-200">{["minutes", "hours", "days"].map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                      </Select>
                    </label>
                    <Input className={`${inputCls} h-8`} placeholder={`Default description (empty = just the seller tag, e.g. ${descriptionTag(settings.seller || "M", "81847225")})`} value={settings.defaultDescription} onChange={e => saveSettings({ defaultDescription: e.target.value })} />
                    <label className="md:col-span-2">Credentials message <span className="text-neutral-400">(sent to the buyer as the account data; <code>[delivery time]</code> = the delivery time above)</span>
                      <Textarea className={inputCls} rows={3} value={settings.credentialsTemplate} onChange={e => saveSettings({ credentialsTemplate: e.target.value })} />
                      <span className="mt-1 block whitespace-pre-wrap rounded bg-neutral-900 p-2 text-neutral-300">Buyer sees: {credentialsPreview || "(empty: the server's default text is used)"}</span>
                      {credentialsPreview.length > CREDENTIALS_MAX && <span className="text-red-300">Too long: max {CREDENTIALS_MAX} characters</span>}
                      <button type="button" className="text-neutral-400 underline" onClick={() => saveSettings({ credentialsTemplate: DEFAULT_CREDENTIALS_TEMPLATE })}>reset to default</button>
                    </label>
                    <label className="md:col-span-2">Delivery instructions <span className="text-neutral-400">(shown to the buyer after purchase; NOT encrypted, never passwords)</span>
                      <Textarea className={inputCls} rows={2} value={settings.deliveryInstructions} onChange={e => saveSettings({ deliveryInstructions: e.target.value })} />
                    </label>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => setSelected(selectReady(rows, settings.sites))} disabled={!selectReady(rows, settings.sites).size}>Select all ready ({selectReady(rows, settings.sites).size})</Button>
                <Button variant="secondary" size="sm" onClick={() => setSelected(selectCreated(rows))} disabled={!selectCreated(rows).size}>Select created ({selectCreated(rows).size})</Button>
                <Button variant="secondary" size="sm" onClick={() => setSelected(new Set())} disabled={!selected.size}>Select none</Button>
                <span className="mx-1 h-5 w-px bg-neutral-600" />
                <Button size="sm" onClick={publish} disabled={!!busy || !pub.count} className={`${SITE_CLS[settings.sites]} hover:opacity-90`}
                  title={`GameBoost: ${pub.gameboost.length} · Eldorado: ${pub.eldorado.length}`}>
                  Publish{showGb ? ` ${pub.gameboost.length} to GameBoost${settings.listNow ? " (listed)" : " (draft)"}` : ""}{settings.sites === "both" ? " +" : ""}{wantsEldorado ? ` ${pub.eldorado.length} to Eldorado${settings.listNow ? " (listed)" : " (draft)"}` : ""}
                </Button>
                {rows.some(r => r.eldorado?.status === "created") && (
                  <span className="flex flex-wrap items-center gap-1 rounded border border-yellow-400/70 px-1.5 py-1">
                    <span className="font-semibold text-yellow-300">Eldorado:</span>
                    <Button size="sm" onClick={() => setEldoradoState(targets.eldoradoList, "resume")} disabled={!!busy || !targets.eldoradoList.length} className="bg-emerald-600 hover:bg-emerald-500">List now ({targets.eldoradoList.length})</Button>
                    <Button size="sm" variant="secondary" onClick={() => setEldoradoState(targets.eldoradoPause, "pause")} disabled={!!busy || !targets.eldoradoPause.length}>Pause ({targets.eldoradoPause.length})</Button>
                  </span>
                )}
                {selectCreated(rows).size > 0 && (
                  <span className="flex flex-wrap items-center gap-1 rounded border border-sky-600/70 px-1.5 py-1">
                    <span className="font-semibold text-sky-400">GameBoost:</span>
                    {rows.some(needsSheetRow) && (
                      <Button size="sm" onClick={() => writeToSheet(targets.sheetFix)} disabled={!!busy || !targets.sheetFix.length} className="bg-red-600 hover:bg-red-500"
                        title="These offers are on GameBoost but not in the sheet: add their sheet rows (they are found on GameBoost and NOT created again)">
                        Write to sheet ({targets.sheetFix.length})
                      </Button>
                    )}
                    <Button size="sm" onClick={() => updateOnGameBoost(targets.gameboostUpdate)} disabled={!!busy || !targets.gameboostUpdate.length} className="bg-sky-600 hover:bg-sky-500"
                      title="Send the edits you made to offers already on GameBoost">Update on GameBoost ({targets.gameboostUpdate.length})</Button>
                    <Button size="sm" onClick={() => setVisibility(targets.listNow, "list")} disabled={!!busy || !targets.listNow.length} className="bg-emerald-600 hover:bg-emerald-500">List now ({targets.listNow.length})</Button>
                    <Button size="sm" variant="secondary" onClick={() => setVisibility(targets.unlist, "unlist")} disabled={!!busy || !targets.unlist.length}>Back to draft ({targets.unlist.length})</Button>
                    <Button size="sm" onClick={() => remove(targets.remove)} disabled={!!busy || !targets.remove.length} className="bg-red-700 hover:bg-red-600">Delete ({targets.remove.length})</Button>
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-8" /><col /><col className="w-24" /><col className="w-14" />
                    {showGb && <col className="w-52" />}
                    {wantsEldorado && <col className="w-52" />}
                  </colgroup>
                  <thead className="text-neutral-400">
                    <tr>
                      <th className="border-b border-neutral-700 p-1.5"><input type="checkbox" aria-label="Select all" checked={allTicked} disabled={!selectable.length} onChange={e => setSelected(e.target.checked ? selectAll(rows) : new Set())} /></th>
                      {["Offer (cleaned title · original)", "Price", "Images"].map(h => <th key={h} className="whitespace-nowrap border-b border-neutral-700 p-1.5">{h}</th>)}
                      {showGb && <th className="border-b-2 border-sky-500 p-1.5 text-sky-400">GameBoost</th>}
                      {wantsEldorado && <th className="border-b-2 border-yellow-400 p-1.5 text-yellow-300">Eldorado</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(r => {
                      const isOpen = open === r.key
                      const eld = eldoradoLane(r)
                      return (
                        <Fragment key={r.key}>
                          <tr className={`cursor-pointer border-b border-neutral-800 align-top hover:bg-neutral-800/60 ${isOpen ? "bg-neutral-800/60" : ""}`} onClick={() => setOpen(isOpen ? null : r.key)}>
                            <td className="p-1.5" onClick={e => e.stopPropagation()}>
                              <input type="checkbox" disabled={!isSelectable(r) || r.busy} checked={selected.has(r.key)} onChange={e => toggle(r.key, e.target.checked)} />
                            </td>
                            <td className="p-1.5">
                              <TitleCell row={r} />
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {r.busy && <span className="rounded bg-neutral-600 px-1">working…</span>}
                                {r.removed.length > 0 && <span className="rounded bg-neutral-700 px-1" title={r.removed.map(x => `${x.reason}: ${x.text}`).join("\n")}>removed {r.removed.length}</span>}
                                {r.aiUsed && <span className="rounded bg-purple-800 px-1">AI</span>}
                                {r.category && <span className="text-neutral-500">{r.category}</span>}
                              </div>
                              {r.actionError && <div className="text-red-300">{r.actionError}</div>}
                            </td>
                            <td className="whitespace-nowrap p-1.5">
                              {r.priceEur !== undefined ? <b>${r.priceEur.toFixed(2)}</b> : "—"}
                              {r.priceBeforeRounding !== undefined && (
                                <div><span className="rounded bg-violet-700 px-1 font-semibold" title={`Rounded up from ${r.priceBeforeRounding.toFixed(2)} (prices from 150 round up to the next 5; same on both sites)`}>rounded ↑</span> <span className="text-neutral-400">from {r.priceBeforeRounding.toFixed(2)}</span></div>
                              )}
                              <div className="text-neutral-500">{r.priceInput}{r.priceText ? ` of ${r.priceText}` : ""}</div>
                            </td>
                            <td className="p-1.5">
                              {showGb && wantsEldorado && siteImages(r).differ ? (
                                <>
                                  <div className="text-sky-400" title="Pictures on GameBoost">GB {r.images.length}</div>
                                  <div className="text-yellow-300" title="Pictures on Eldorado (max 5; picture 5 may be a collage)">
                                    ELD {(() => { const p = siteImages(r).eldorado; return p.singles.length + (p.collage.length ? 1 : 0) })()}
                                    {siteImages(r).eldorado.collage.length > 0 && <span className="text-[10px]"> (collage)</span>}
                                  </div>
                                </>
                              ) : r.images.length || (r.imgurUrls?.length ? 0 : "0")}
                              {r.albumImages && <div><span className="rounded bg-neutral-600 px-1">album</span></div>}
                              {r.defaultForImgur ? (
                                <>
                                  <div><span className="rounded bg-sky-700 px-1 font-semibold" title="GameBoost gets the game's default image: the real screenshots are only on imgur, which GameBoost refuses; Eldorado gets the imgur screenshots">default on GB</span></div>
                                  {!(showGb && wantsEldorado) && <div><span className="rounded bg-yellow-400 px-1 font-semibold text-black" title="The real imgur screenshots are uploaded to Eldorado">imgur → Eldorado</span></div>}
                                </>
                              ) : r.defaultImage && <div><span className="rounded bg-neutral-600 px-1">default</span></div>}
                              {!r.images.length && !!r.imgurUrls?.length && <div><span className="rounded bg-red-700 px-1 font-semibold" title="Screenshots only on imgur: GameBoost refuses them; they are uploaded to Eldorado">imgur {r.imgurUrls.length}</span></div>}
                            </td>
                            {showGb && (
                              <td className="border-l-2 border-sky-600/60 p-1.5">
                                <LaneCell lane={gameboostLane(r)} site="gameboost" extra={r.defaulted.length > 0 && <span className="rounded bg-orange-600 px-1 font-semibold" title={r.defaulted.map(d => `${d.key}=${JSON.stringify(d.value)}`).join(", ")}>lowest value {r.defaulted.length}</span>} />
                              </td>
                            )}
                            {wantsEldorado && (
                              <td className="border-l-2 border-yellow-400/60 p-1.5" onClick={e => eld.label === "pick game" && e.stopPropagation()}>
                                <LaneCell lane={eld} site="eldorado"
                                  extra={r.eldoradoPrep?.status === "ok" && r.eldoradoPrep.defaulted.length > 0 && !r.eldorado && <span className="rounded bg-orange-600 px-1 font-semibold" title={r.eldoradoPrep.defaulted.join(", ")}>lowest value {r.eldoradoPrep.defaulted.length}</span>} />
                                {eld.label === "pick game" && r.categoryId && (
                                  <select className="mt-1 max-w-full rounded bg-yellow-200 px-1 text-neutral-900" defaultValue="" onChange={e => pickEldoradoGame(r.categoryId!, e.target.value)}>
                                    <option value="" disabled>{eldGames ? "choose the Eldorado game" : "loading games…"}</option>
                                    {(eldGames || []).map(g => <option key={g.gameId} value={g.gameId}>{g.name}</option>)}
                                  </select>
                                )}
                              </td>
                            )}
                          </tr>
                          {isOpen && (
                            <tr className="border-b border-neutral-800 bg-neutral-950/60">
                              <td colSpan={4 + (showGb ? 1 : 0) + (wantsEldorado ? 1 : 0)} className="p-3">
                                <Details row={r} onEdit={patch => edit(r.key, patch)} gameboost={showGb} eldorado={wantsEldorado} eldoradoDelivery={ELDORADO_ACCOUNT_DELIVERY.find(([c]) => c === settings.eldoradoDelivery)?.[1] || "1 day"} locked={!!r.deleted || r.result?.status === "duplicate" || ["dead", "duplicate", "blocked", "error"].includes(r.status)} />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}

/** Eldorado's game details for this offer (yellow): filled from the FunPay page during Prepare, editable before Publish. */
function EldoradoDetails({ row, onEdit, delivery }: { row: ResultRow; onEdit: (p: Partial<ResultRow>) => void; delivery: string }) {
  const p = row.eldoradoPrep
  const checks = eldoradoChecks(row)
  const locked = row.eldorado?.status === "created" || row.eldorado?.status === "duplicate"
  const setAttr = (a: OfferAttribute) => {
    if (p?.status !== "ok") return
    const name = p.specs.find(s => s.id === a.id)?.name
    const attributes = p.attributes.some(x => x.id === a.id) ? p.attributes.map(x => (x.id === a.id ? a : x)) : [...p.attributes, a]
    onEdit({ eldoradoPrep: { ...p, attributes, defaulted: p.defaulted.filter(d => d !== name) } })
  }
  return (
    <div className="space-y-2 rounded border border-yellow-400/60 bg-yellow-950/30 p-2">
      <p className="font-semibold text-yellow-300">Eldorado {p?.status === "ok" && <span className="font-normal">· {p.game.name}</span>} {!locked && p?.status === "ok" && <span className="font-normal text-neutral-400">(game details editable)</span>} <span className="font-normal">· delivery {delivery}</span></p>
      {checks.length > 0 && (
        <ul className="space-y-0.5">
          {checks.map((c, i) => <li key={i} className={c.level === "error" ? "text-red-300" : c.level === "warn" ? "text-yellow-300" : "text-neutral-400"}>{c.level === "error" ? "⛔" : c.level === "warn" ? "⚠" : "ℹ"} {c.message}</li>)}
        </ul>
      )}
      {p?.status === "ok" && !!p.servers?.length && (
        <label className={`flex flex-wrap items-center gap-2 rounded px-1 ${p.servers.some(x => x.id === p.tradeEnvironmentId) ? "" : "bg-red-900/70 ring-1 ring-red-500"}`}>
          <span className="min-w-[160px]">Server<span className="text-red-300">*</span></span>
          {locked ? <span>{p.servers.find(x => x.id === p.tradeEnvironmentId)?.label || "—"}</span> : (
            <select className="max-w-60 rounded bg-yellow-100 px-1 py-0.5 text-neutral-900" value={p.tradeEnvironmentId || ""} onChange={e => onEdit({ eldoradoPrep: { ...p, tradeEnvironmentId: e.target.value } })}>
              <option value="" disabled>choose…</option>
              {p.servers.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          )}
          {!locked && row.params?.Server && <span className="text-neutral-400">FunPay: {row.params.Server}</span>}
        </label>
      )}
      {p?.status === "ok" && (
        <ul className="space-y-1">
          {p.specs.map(s => {
            const a = p.attributes.find(x => x.id === s.id)
            const isDefault = p.defaulted.includes(s.name) && !!a
            return (
              <li key={s.id} className={`flex flex-wrap items-center gap-2 rounded px-1 ${isDefault ? "bg-orange-900/70 font-semibold text-orange-200" : ""}`}>
                <span className="min-w-[160px]">{s.name}{s.isRequired && <span className="text-red-300">*</span>}{s.type === "Numeric" && s.units ? ` (${s.units})` : ""}</span>
                {locked ? (
                  <span>{a ? describeAttribute(p.specs, a).replace(/^[^:]+: /, "") : "—"}</span>
                ) : s.type === "Numeric" ? (
                  <input type="number" className="w-28 rounded bg-yellow-100 px-1 py-0.5 text-neutral-900" min={s.minValue} max={s.maxValue} step={s.precision ? 10 ** -s.precision : 1}
                    defaultValue={a?.type === "Numeric" ? a.value : ""} placeholder={`${s.minValue ?? ""}-${s.maxValue ?? ""}`}
                    onBlur={e => { const v = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(v)) setAttr({ id: s.id, type: "Numeric", value: v }) }} />
                ) : (
                  <select className="max-w-60 rounded bg-yellow-100 px-1 py-0.5 text-neutral-900" value={a?.type === "Select" ? a.values[0] : ""}
                    onChange={e => setAttr({ id: s.id, type: "Select", values: [e.target.value] })}>
                    <option value="" disabled>choose…</option>
                    {s.selectValues.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                )}
                {isDefault && <span className="text-[10px] uppercase">lowest value, not on the page</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function Details({ row, onEdit, locked, gameboost, eldorado, eldoradoDelivery }: { row: ResultRow; onEdit: (p: Partial<ResultRow>) => void; locked: boolean; gameboost: boolean; eldorado: boolean; eldoradoDelivery: string }) {
  const bad = badFieldsOf(row)
  const field = "w-full rounded bg-neutral-200 px-2 py-1 text-xs text-neutral-900 disabled:opacity-70"
  const tag = descriptionTag(row.seller, row.link)
  return (
    <div className="grid gap-4 text-xs lg:grid-cols-2">
      <div className="space-y-2">
        <a href={row.link} target="_blank" rel="noreferrer" className="text-neutral-400 underline">{row.link}</a>
        {row.original.title && (
          <div className="rounded bg-neutral-800 p-2">
            <p className="mb-1 text-neutral-400">Title cleaning (original → listed)</p>
            <p>{diffWords(row.original.title, row.title).map((p, i) => (
              <span key={i} className={p.kind === "removed" ? "text-red-400 line-through" : p.kind === "added" ? "text-green-300" : ""}>{p.text} </span>
            ))}</p>
          </div>
        )}
        <label className="block"><span className="text-neutral-400">Title that will be listed</span>
          <input className={field} value={row.title} disabled={locked} onChange={e => onEdit({ title: e.target.value })} />
        </label>
        <label className="block"><span className="text-neutral-400">Description that will be listed (the tag {tag} is added at the end)</span>
          <textarea className={field} rows={7} value={row.description} disabled={locked} placeholder={`Empty = just ${tag}`} onChange={e => onEdit({ description: e.target.value })} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block"><span className="text-neutral-400">Price (number or x2)</span>
            <input className={field} value={row.priceInput} disabled={locked} onChange={e => onEdit({ priceInput: e.target.value })} />
          </label>
          <div>
            <span className="text-neutral-400">FunPay price (USD, what a buyer pays)</span><div className="py-1">{row.priceText || "not found"}</div>
            <span className="text-neutral-400">Price on GameBoost and Eldorado (USD)</span>
            <div className="py-1 font-semibold">
              {row.priceEur !== undefined ? row.priceEur.toFixed(2) : "—"}
              {row.priceBeforeRounding !== undefined && <span className="ml-1 font-normal text-violet-300">(rounded up from {row.priceBeforeRounding.toFixed(2)}; prices from 150 round up to the next 5)</span>}
            </div>
          </div>
        </div>
        <label className="block"><span className="text-neutral-400">Image links (one per line; GameBoost does not accept imgur; Eldorado uses the first 5)</span>
          <textarea className={`${field} font-mono`} rows={3} value={row.images.join("\n")} disabled={locked} onChange={e => onEdit({ images: e.target.value.split(/\s+/).map(s => s.trim()).filter(Boolean), defaultImage: false, defaultForImgur: false })} />
        </label>
        {!eldorado && !row.images.length && !!row.imgurUrls?.length && (
          <div className="rounded bg-neutral-800 p-2">
            <p className="text-neutral-400">imgur screenshots (<span className="text-yellow-300">uploaded to Eldorado</span>; <span className="text-sky-400">GameBoost refuses imgur: add other links above for GameBoost</span>)</p>
            <ul className="font-mono text-[11px] text-neutral-400">{row.imgurUrls.map(u => <li key={u}><a href={u} target="_blank" rel="noreferrer" className="underline">{u}</a></li>)}</ul>
          </div>
        )}
        <ImageRows row={row} gameboost={gameboost} eldorado={eldorado} />
      </div>
      <div className="space-y-3">
        {eldorado && <EldoradoDetails row={row} onEdit={onEdit} delivery={eldoradoDelivery} />}
        {gameboost && (
        <div className="space-y-2 rounded border border-sky-500/60 bg-sky-950/30 p-2">
        <p className="font-semibold text-sky-400">GameBoost {row.game && <span className="font-normal">· {row.game.name}</span>}</p>
        {row.result?.status === "created" && (
          <p className={row.gbChanges?.length ? "text-amber-300" : "text-neutral-400"}>
            Already on GameBoost (#{row.result.offerId}). Your edits here are sent with <b>Update on GameBoost</b>
            {row.gbChanges?.length ? ` (not sent yet: ${row.gbChanges.join(", ")})` : ""}. Eldorado offers are not changed by this.
          </p>
        )}
        {row.flags.length > 0 && (
          <div><p className="text-neutral-400">Checks from Prepare</p>
            <ul className="space-y-0.5">
              {row.flags.map((f, i) => <li key={i} className={f.level === "error" ? "text-red-300" : f.level === "warn" ? "text-yellow-300" : "text-neutral-400"}>{f.level === "error" ? "⛔" : f.level === "warn" ? "⚠" : "ℹ"} {f.message}</li>)}
            </ul>
          </div>
        )}
        {Object.keys(row.accountData).length > 0 && (
          <div><p className="font-semibold">Game details sent to GameBoost {!locked && <span className="font-normal text-neutral-400">(editable)</span>}</p>
            {bad.length > 0 && <p className="mb-1 text-red-300">GameBoost refused: {bad.join(", ")}. Fix the value (as GameBoost names it) and publish again.</p>}
            <ul className="space-y-1">
              {Object.entries(row.accountData).map(([k, v]) => {
                const d = row.defaulted.find(x => x.key === k)
                const isBad = bad.includes(k)
                const set = (next: unknown) =>
                  onEdit({ accountData: { ...row.accountData, [k]: next }, defaulted: row.defaulted.filter(x => x.key !== k) })
                return (
                  <li key={k} className={`flex flex-wrap items-center gap-2 rounded px-1 ${isBad ? "bg-red-900/70 ring-1 ring-red-500" : d ? "bg-orange-900/70 font-semibold text-orange-200" : ""}`}>
                    <span className="min-w-[140px]">{k}</span>
                    {locked ? (
                      <span>{JSON.stringify(v)}</span>
                    ) : typeof v === "boolean" ? (
                      <select className="rounded bg-neutral-200 px-1 py-0.5 text-neutral-900" value={String(v)} onChange={e => set(e.target.value === "true")}>
                        <option value="true">true (yes)</option>
                        <option value="false">false (no)</option>
                      </select>
                    ) : (
                      <input
                        className="w-48 rounded bg-neutral-200 px-1 py-0.5 text-neutral-900"
                        defaultValue={Array.isArray(v) ? v.join(", ") : String(v ?? "")}
                        title={Array.isArray(v) ? "Several values: separate with commas" : undefined}
                        onBlur={e => { const next = parseFieldInput(e.target.value, v); if (JSON.stringify(next) !== JSON.stringify(v)) set(next) }}
                      />
                    )}
                    {d && <span className="text-xs">DEFAULTED to the lowest value ({d.reason})</span>}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        </div>
        )}
        {row.removed.length > 0 && (
          <div><p className="font-semibold">Removed by cleaning</p>
            <ul className="text-neutral-400">{row.removed.map((x, i) => <li key={i}><span className="text-red-400 line-through">{x.text.slice(0, 120)}</span> — {x.reason}</li>)}</ul>
          </div>
        )}
        {row.original.description && (
          <details>
            <summary className="cursor-pointer text-neutral-400">Original description from FunPay</summary>
            <p className="mt-1 whitespace-pre-wrap text-neutral-400">{row.original.description}</p>
          </details>
        )}
      </div>
    </div>
  )
}

/** A small picture that opens the full image. */
function Thumb({ url, className = "h-16 w-24" }: { url: string; className?: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="" className={`${className} rounded object-cover`} />
    </a>
  )
}

/**
 * Pictures per site (user 2026-12-03): one row when both sites get the same pictures; when they differ (Eldorado's collage,
 * imgur screenshots with the default image on GameBoost) a blue GameBoost row and a yellow Eldorado row.
 */
function ImageRows({ row, gameboost, eldorado }: { row: ResultRow; gameboost: boolean; eldorado: boolean }) {
  const { gameboost: gb, eldorado: eld, differ } = siteImages(row)
  const gbRow = gb.length > 0 && (
    <div className="flex flex-wrap gap-1">{gb.slice(0, 10).map(u => <Thumb key={u} url={u} />)}</div>
  )
  const eldRow = (
    <div className="flex flex-wrap items-start gap-1">
      {eld.singles.map(u => <Thumb key={u} url={u} />)}
      {eld.collage.length > 0 && (
        <div className="rounded ring-2 ring-yellow-400" title={`Picture 5 = one collage of these ${eld.collage.length} screenshots`}>
          <div className={`grid h-16 w-24 gap-px overflow-hidden rounded ${eld.collage.length <= 1 ? "grid-cols-1" : eld.collage.length <= 4 ? "grid-cols-2" : "grid-cols-3"}`}>
            {eld.collage.map(u => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={u} src={u} alt="" className="h-full w-full object-cover" />
            ))}
          </div>
          <div className="px-1 text-[10px] text-yellow-300">collage of {eld.collage.length}</div>
        </div>
      )}
      {eld.dropped > 0 && <span className="self-center text-neutral-400">+{eld.dropped} not used</span>}
    </div>
  )
  if (gameboost && eldorado && differ) {
    return (
      <div className="space-y-2">
        <div><p className="mb-1 text-sky-400">GameBoost pictures ({gb.length}){row.defaultForImgur ? " · the game's default image" : ""}</p>{gbRow || <span className="text-neutral-500">none</span>}</div>
        <div><p className="mb-1 text-yellow-300">Eldorado pictures ({eld.singles.length + (eld.collage.length ? 1 : 0)} of 5){eld.collage.length ? ` · picture 5 combines ${eld.collage.length}` : ""}</p>{eldRow}</div>
      </div>
    )
  }
  if (eldorado && !gameboost) return <div><p className="mb-1 text-yellow-300">Eldorado pictures</p>{eldRow}</div>
  return gbRow || null
}

function DefaultImageInput({ game, count, disabled, onSave }: { game: NonNullable<ResultRow["game"]>; count: number; disabled: boolean; onSave: (url: string) => Promise<void> }) {
  const [url, setUrl] = useState("")
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const problem = url.trim() ? defaultImageProblem(url) : null
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-[200px]">{game.name} <span className="text-neutral-400">({count} offer{count === 1 ? "" : "s"})</span></span>
      <Input className={`${inputCls} min-w-[280px] flex-1`} placeholder="https://... image link for this game (not imgur)" value={url} onChange={e => setUrl(e.target.value)} />
      {url.trim() && !problem && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url.trim()} alt="" className="h-9 w-14 rounded object-cover" />
      )}
      <Button size="sm" disabled={disabled || saving || !url.trim() || !!problem}
        onClick={async () => { setErr(null); setSaving(true); try { await onSave(url.trim()); setUrl("") } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setSaving(false) } }}>
        {saving ? "Saving…" : `Use for all ${game.name} offers`}
      </Button>
      {(problem || err) && <span className="text-red-300">{problem || err}</span>}
    </div>
  )
}

function GamePicker({ category, count, disabled, onPick }: { category: string; count: number; disabled: boolean; onPick: (g: GameRef) => void }) {
  const [q, setQ] = useState(category.replace(/\s+accounts?$/i, ""))
  const [games, setGames] = useState<GameRef[]>([])
  const [pick, setPick] = useState("")
  const [err, setErr] = useState<string | null>(null)
  const search = async () => {
    setErr(null)
    try {
      const res = await fetch(`/api/gameboost/games?search=${encodeURIComponent(q)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setGames(data.games || [])
      setPick(data.games?.[0] ? String(data.games[0].id) : "")
      if (!data.games?.length) setErr("No GameBoost game found for that search")
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-[200px]">{category} <span className="text-neutral-400">({count})</span></span>
      <Input className={`${inputCls} w-48`} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === "Enter" && search()} />
      <Button type="button" size="sm" variant="secondary" onClick={search}>Search</Button>
      {games.length > 0 && (
        <select className="rounded bg-neutral-200 px-2 py-1.5 text-neutral-900" value={pick} onChange={e => setPick(e.target.value)}>
          {games.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      )}
      <Button size="sm" disabled={disabled || !pick} onClick={() => { const g = games.find(x => String(x.id) === pick); if (g) onPick(g) }}>Use and re-check</Button>
      {err && <span className="text-red-300">{err}</span>}
    </div>
  )
}
