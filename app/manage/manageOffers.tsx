"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import NavBar from "../navBar"
import ProgressToast, { ProgressToastStack } from "@/components/progressToast"
import { listingProblems, parseImageUrls } from "@/lib/offerRules"
import { bulkTargets, createdDay, filterOffers, type LinkMark, type ManagedOffer, type OfferFilters } from "@/lib/manage/offers"

type Offer = {
  id: number
  external_id?: string | null
  title: string
  description?: string
  status: string
  price: string
  price_display?: string
  image_urls?: string[]
  is_manual_delivery?: boolean
  delivery_time?: { duration: number; unit: string; format?: string } | null
  delivery_instructions?: string | null
  account_order_ids?: number[]
  game?: { id: number; name: string; slug: string } | null
  views?: number
  created_at?: number
  sheet: { row: number; employee: string; link: string; note: string } | null
}

/** Render anything GameBoost sends as text (some fields come back as objects, e.g. money). */
function txt(v: unknown): string {
  if (v === null || v === undefined) return ""
  if (typeof v !== "object") return String(v)
  const o = v as Record<string, unknown>
  for (const k of ["format", "label", "name", "value", "slug"]) if (o[k] !== undefined && typeof o[k] !== "object") return String(o[k])
  return JSON.stringify(v)
}

const EDITABLE = ["draft", "listed", "pending"]

const statusColor: Record<string, string> = {
  listed: "bg-green-700",
  draft: "bg-neutral-500",
  pending: "bg-yellow-700",
  processing: "bg-blue-700",
  sold: "bg-purple-700",
  refunded: "bg-red-800",
  archived: "bg-neutral-700",
}

const LOAD_STATUSES = ["listed", "draft", "pending", "processing", "sold", "refunded", "archived"]
const PAGE_SIZE = 50
type LinkMarkInfo = { status: LinkMark; message?: string; confirmed?: boolean }
type PendingAction = "delete" | "draft" | "list"

export default function ManageOffers() {
  const [offers, setOffers] = useState<Offer[]>([])
  const [loaded, setLoaded] = useState<{ running: boolean; done: number; total: number | null; statuses: string[] } | null>(null)
  const [filters, setFilters] = useState<OfferFilters>({ statuses: ["listed", "draft"], from: "", to: "", seller: "", text: "", link: "" })
  const [page, setPage] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null)
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [links, setLinks] = useState<Map<number, LinkMarkInfo>>(new Map())
  const [bulk, setBulk] = useState<{ what: string; done: number; total: number; failed: string[] } | null>(null)
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const [check, setCheck] = useState<{ running: boolean; phase: string; done: number; total: number } | null>(null)
  const stop = useRef(false)

  /** Load every offer of the chosen statuses (100 per call; GameBoost has no date filter, so dates are filtered here). */
  const loadAll = useCallback(async (statuses: string[]) => {
    stop.current = false
    setError(null)
    setNotice(null)
    const want = statuses.length ? statuses : LOAD_STATUSES
    setLoaded({ running: true, done: 0, total: null, statuses: want })
    const all: Offer[] = []
    try {
      for (const st of want) {
        let next: string | null = null
        let first = true
        let guard = 0
        while ((first || next) && guard++ < 200 && !stop.current) {
          const q = new URLSearchParams({ perPage: "100", status: st })
          if (next) q.set("page", next)
          const res = await fetch(`/api/gameboost/offers?${q}`)
          if (res.status === 401) { window.location.href = "/login"; return }
          const data = await res.json()
          if (!res.ok) throw new Error(data.error || "Could not load offers")
          all.push(...((data.offers || []) as Offer[]).filter(o => txt(o.status) === st))
          next = data.next || null
          first = false
          setLoaded(l => ({ running: true, done: all.length, total: l?.total ?? null, statuses: want }))
        }
      }
      const seen = new Set<number>()
      const unique = all.filter(o => !seen.has(o.id) && !!seen.add(o.id))
      setOffers(unique)
      setSelected(new Set())
      setPage(0)
      setLoaded({ running: false, done: unique.length, total: unique.length, statuses: want })
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load offers")
      setOffers(all)
      setLoaded({ running: false, done: all.length, total: null, statuses: want })
    }
  }, [])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadAll(filters.statuses) }, [])

  const linkMarks = useMemo(() => new Map([...links].map(([id, l]) => [id, l.status] as [number, LinkMark])), [links])
  const shown = useMemo(() => filterOffers(offers as unknown as ManagedOffer[], filters, linkMarks) as unknown as Offer[], [offers, filters, linkMarks])
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE))
  const pageItems = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const targets = bulkTargets(shown as unknown as ManagedOffer[], selected)
  const sellers = useMemo(() => [...new Set(offers.map(o => o.sheet?.employee).filter((x): x is string => !!x))].sort(), [offers])
  const deadShown = shown.filter(o => links.get(o.id)?.status === "not_found")
  const setF = (patch: Partial<OfferFilters>) => { setFilters(f => ({ ...f, ...patch })); setPage(0); setPendingAction(null) }
  // a status was picked that has not been loaded yet: offer to load it (filtering itself is instant on what is loaded)
  const statusesChanged = !!loaded && !loaded.running && (filters.statuses.length ? filters.statuses : LOAD_STATUSES).some(st => !loaded.statuses.includes(st))

  const replaceOffer = (o: Offer) => setOffers(prev => prev.map(x => (x.id === o.id ? { ...x, ...o, sheet: x.sheet } : x)))
  const toggle = (id: number, on: boolean) => setSelected(prev => { const n = new Set(prev); if (on) n.add(id); else n.delete(id); return n })

  const setVisibility = async (o: Offer, action: "list" | "unlist") => {
    setBusyId(o.id); setError(null); setNotice(null)
    try {
      const res = await fetch(`/api/gameboost/offers/${o.id}/visibility`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, row: o.sheet?.row }) })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      replaceOffer(data.offer)
      setNotice(`#${o.id} is now ${data.offer.status}`)
    } catch (e) {
      setError(`#${o.id}: ${e instanceof Error ? e.message : "failed"}`)
    } finally {
      setBusyId(null)
    }
  }

  const askDelete = (o: Offer) => {
    if (confirmDelete !== o.id) {
      setConfirmDelete(o.id)
      if (confirmTimer.current) clearTimeout(confirmTimer.current)
      confirmTimer.current = setTimeout(() => setConfirmDelete(null), 5000)
      return
    }
    doDelete(o)
  }

  const doDelete = async (o: Offer) => {
    setConfirmDelete(null)
    setBusyId(o.id); setError(null); setNotice(null)
    try {
      const res = await fetch(`/api/gameboost/offers/${o.id}?row=${o.sheet?.row ?? ""}`, { method: "DELETE" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      setOffers(prev => prev.filter(x => x.id !== o.id))
      setNotice(`#${o.id} deleted permanently${data.sheetWarning ? ` (${data.sheetWarning})` : ""}`)
    } catch (e) {
      setError(`#${o.id}: ${e instanceof Error ? e.message : "delete failed"}`)
    } finally {
      setBusyId(null)
    }
  }

  /** Only ever called from the confirmation box's "Yes" button. One GameBoost call per offer, one after another. */
  const runBulk = async (action: PendingAction) => {
    setPendingAction(null)
    const list = (action === "delete" ? targets.remove : action === "draft" ? targets.draft : targets.list) as unknown as Offer[]
    const what = action === "delete" ? "Deleting" : action === "draft" ? "Moving to draft" : "Listing"
    const failed: string[] = []
    const removed: number[] = []
    setBulk({ what, done: 0, total: list.length, failed: [] })
    for (const [n, o] of list.entries()) {
      try {
        const res = action === "delete"
          ? await fetch(`/api/gameboost/offers/${o.id}?row=${o.sheet?.row ?? ""}`, { method: "DELETE" })
          : await fetch(`/api/gameboost/offers/${o.id}/visibility`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: action === "draft" ? "unlist" : "list", row: o.sheet?.row }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) failed.push(`#${o.id}: ${data.error || res.status}`)
        else if (action === "delete") removed.push(o.id)
        else if (data.offer) replaceOffer(data.offer)
      } catch {
        failed.push(`#${o.id}: connection error`)
      }
      setBulk({ what, done: n + 1, total: list.length, failed: [...failed] })
    }
    if (removed.length) setOffers(prev => prev.filter(o => !removed.includes(o.id)))
    setSelected(new Set())
    setBulk(null)
    setNotice(`${what}: ${list.length - failed.length} of ${list.length} done`)
    if (failed.length) setError(failed.join("\n"))
  }

  /**
   * "Offer not found" check of the ticked offers (or, with none ticked, all offers the filters show). 20 links per call,
   * paused when FunPay slows us down; then a second pass re-checks what could not be opened and CONFIRMS every dead one,
   * so a single bad answer never marks an offer dead. Nothing is changed: dead ones can then be selected and deleted.
   */
  const runLinkCheck = async () => {
    stop.current = false
    setError(null); setNotice(null); setPendingAction(null)
    const base = (selected.size ? (targets.check as unknown as Offer[]) : shown).filter(o => /^https?:\/\//i.test(o.sheet?.link || ""))
    const noLink = (selected.size ? shown.filter(o => selected.has(o.id)) : shown).length - base.length
    if (!base.length) { setNotice("None of these offers has a source link in the sheet"); return }
    const marks = new Map(links)
    const pass = async (items: Offer[], phase: string, confirm: boolean) => {
      setCheck({ running: true, phase, done: 0, total: items.length })
      for (let i = 0; i < items.length && !stop.current; i += 20) {
        const chunk = items.slice(i, i + 20)
        const res = await fetch("/api/gameboost/check-links", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "check", items: chunk.map(o => ({ gbId: o.id, link: o.sheet!.link })) }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || `Link check failed (HTTP ${res.status})`)
        for (const r of data.results as { gbId: number; status: LinkMark; message?: string }[]) {
          const prev = marks.get(r.gbId)
          if (confirm && prev?.status === "not_found") marks.set(r.gbId, r.status === "not_found" ? { status: "not_found", message: r.message, confirmed: true } : { status: r.status, message: r.message })
          else marks.set(r.gbId, { status: r.status, message: r.message })
        }
        setLinks(new Map(marks))
        setCheck({ running: true, phase, done: Math.min(i + 20, items.length), total: items.length })
        if (data.blocked) await new Promise(r => setTimeout(r, 8000)) // FunPay is busy: slow down
      }
    }
    try {
      await pass(base, "Checking offer links", false)
      const again = base.filter(o => ["error", "not_found"].includes(marks.get(o.id)?.status || ""))
      if (again.length && !stop.current) {
        await new Promise(r => setTimeout(r, 3000))
        await pass(again, "Double-checking dead / unopened links", true)
      }
      const dead = base.filter(o => marks.get(o.id)?.status === "not_found").length
      const err = base.filter(o => marks.get(o.id)?.status === "error").length
      setNotice(`Checked ${base.length} link(s): ${dead} not found (each confirmed twice)${err ? `, ${err} could not be opened (never counted as dead)` : ""}${noLink ? ` · ${noLink} offer(s) have no source link in the sheet` : ""}. Use "Select not found" to act on them.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Link check failed")
    } finally {
      setCheck(null)
    }
  }

  const syncSheet = async () => {
    setSyncing(true); setError(null); setNotice(null)
    try {
      const res = await fetch("/api/gameboost/sync", { method: "POST" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      setNotice(`Sheet refreshed: ${data.checked} tracked offer(s), ${data.updated} updated, ${data.missing} marked deleted`)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sync failed")
    } finally {
      setSyncing(false)
    }
  }

  const allShownTicked = shown.length > 0 && shown.every(o => selected.has(o.id))
  const field = "rounded-md border border-neutral-600 bg-neutral-200 text-neutral-900 px-2 h-9 text-sm"
  const busyAny = !!check?.running || !!bulk || !!loaded?.running

  return (
    <section className="flex w-full max-w-300 px-[5%] md:px-[10%] py-20">
      <Card className="bg-neutral-700/70 border-0 w-full">
        <CardHeader className="border-b-neutral-400 border-b">
          <NavBar active="manage" />
          <CardTitle className="text-white">Manage GameBoost offers</CardTitle>
          <CardDescription>Live from your GameBoost account. Filter, tick and act in bulk, or edit one offer. Changes are mirrored to the sheet.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-white">
          {/* ---------- filters ---------- */}
          <div className="space-y-2 rounded-lg border border-neutral-600 bg-neutral-900/60 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-neutral-300">Status</span>
              {LOAD_STATUSES.map(st => {
                const on = filters.statuses.includes(st)
                return (
                  <button key={st} type="button" onClick={() => setF({ statuses: on ? filters.statuses.filter(x => x !== st) : [...filters.statuses, st] })}
                    className={`rounded px-2 py-0.5 text-xs ${on ? `${statusColor[st] || "bg-neutral-600"} font-semibold ring-1 ring-white/60` : "bg-neutral-800 text-neutral-400"}`}>{st}</button>
                )
              })}
              <button type="button" className="text-xs text-neutral-400 underline" onClick={() => setF({ statuses: [] })}>all</button>
              {statusesChanged && (
                <Button size="sm" variant="secondary" className="ml-2 h-7" disabled={busyAny} onClick={() => loadAll(filters.statuses)}>Load these statuses</Button>
              )}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col text-xs text-neutral-300">Created from<input type="date" className={field} value={filters.from} onChange={e => setF({ from: e.target.value })} /></label>
              <label className="flex flex-col text-xs text-neutral-300">to<input type="date" className={field} value={filters.to} onChange={e => setF({ to: e.target.value })} /></label>
              <label className="flex flex-col text-xs text-neutral-300">Seller
                <select className={field} value={filters.seller} onChange={e => setF({ seller: e.target.value })}>
                  <option value="">all</option>
                  {sellers.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <label className="flex flex-col text-xs text-neutral-300">FunPay link
                <select className={field} value={filters.link} onChange={e => setF({ link: e.target.value as OfferFilters["link"] })}>
                  <option value="">any</option>
                  <option value="not_found">not found (dead)</option>
                  <option value="ok">open</option>
                  <option value="error">could not be opened</option>
                  <option value="unchecked">not checked yet</option>
                </select>
              </label>
              <label className="flex min-w-48 flex-1 flex-col text-xs text-neutral-300">Search (id, title, game, link)
                <Input className="border-neutral-600 bg-neutral-200 text-neutral-900" value={filters.text} onChange={e => setF({ text: e.target.value })} />
              </label>
              <Button type="button" variant="secondary" disabled={busyAny} onClick={() => loadAll(filters.statuses)}>{loaded?.running ? `Loading… ${loaded.done}` : "Reload"}</Button>
              <Button type="button" variant="secondary" onClick={syncSheet} disabled={syncing} title="Update GB_STATUS / price / title in the sheet from GameBoost">
                {syncing ? "Refreshing..." : "Refresh sheet from GameBoost"}
              </Button>
            </div>
            <p className="text-xs text-neutral-400">
              {loaded?.running ? `Loading offers… ${loaded.done}` : `${offers.length} offer(s) loaded (${(loaded?.statuses || []).join(", ")}) · `}
              {!loaded?.running && <b className="text-neutral-200">{shown.length} match the filters</b>}
            </p>
          </div>

          {/* ---------- bulk actions ---------- */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-600 bg-neutral-900/60 p-3 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="size-4" checked={allShownTicked} disabled={!shown.length}
                onChange={e => { setPendingAction(null); setSelected(e.target.checked ? new Set(shown.map(o => o.id)) : new Set()) }} />
              Select all shown ({shown.length})
            </label>
            {deadShown.length > 0 && (
              <Button size="sm" variant="secondary" onClick={() => { setPendingAction(null); setSelected(new Set(deadShown.map(o => o.id))) }}>Select not found ({deadShown.length})</Button>
            )}
            <Button size="sm" variant="ghost" className="text-neutral-300" disabled={!selected.size} onClick={() => { setSelected(new Set()); setPendingAction(null) }}>Clear ({selected.size})</Button>
            <span className="mx-1 h-5 w-px bg-neutral-600" />
            <Button size="sm" className="bg-emerald-600 hover:bg-emerald-500" disabled={busyAny || !targets.list.length} onClick={() => setPendingAction("list")}>List ({targets.list.length})</Button>
            <Button size="sm" variant="secondary" disabled={busyAny || !targets.draft.length} onClick={() => setPendingAction("draft")}>Move to draft ({targets.draft.length})</Button>
            <Button size="sm" variant="destructive" disabled={busyAny || !targets.remove.length} onClick={() => setPendingAction("delete")}>Delete ({targets.remove.length})</Button>
            <span className="mx-1 h-5 w-px bg-neutral-600" />
            <Button size="sm" className="bg-orange-600 hover:bg-orange-500" disabled={busyAny || !shown.length} onClick={runLinkCheck}
              title="Opens each offer's FunPay link: 'not found' pages are marked (double-checked). Nothing is changed.">
              Check FunPay links ({selected.size ? targets.check.length : shown.filter(o => o.sheet?.link).length}{selected.size ? " ticked" : " shown"})
            </Button>
            {check?.running && <Button size="sm" variant="ghost" className="text-neutral-300" onClick={() => { stop.current = true }}>Stop</Button>}
          </div>

          {pendingAction && (
            <div role="alertdialog" className={`space-y-2 rounded-lg border p-3 ${pendingAction === "delete" ? "border-red-600 bg-red-950/50" : "border-sky-600 bg-sky-950/40"}`}>
              <p className="font-semibold">
                {pendingAction === "delete" ? `Permanently delete ${targets.remove.length} offer(s) from GameBoost?`
                  : pendingAction === "draft" ? `Move ${targets.draft.length} listed offer(s) to draft (hidden)?`
                  : `List ${targets.list.length} draft offer(s) for sale?`}
              </p>
              <p className="text-xs text-neutral-300">
                {pendingAction === "delete"
                  ? "This cannot be undone. Their sheet rows stay and are marked \"deleted\". Offers with orders, sold or processing ones are never included."
                  : pendingAction === "draft" ? "They can be listed again later. Their sheet rows show \"draft\"."
                  : "They go on sale on GameBoost. GameBoost may refuse an offer (for example without a picture): it is reported here."}
                {selected.size > (pendingAction === "delete" ? targets.remove : pendingAction === "draft" ? targets.draft : targets.list).length && " Ticked offers this does not apply to are skipped."}
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant={pendingAction === "delete" ? "destructive" : "secondary"} onClick={() => runBulk(pendingAction)}>
                  Yes, {pendingAction === "delete" ? `delete ${targets.remove.length}` : pendingAction === "draft" ? `move ${targets.draft.length} to draft` : `list ${targets.list.length}`}
                </Button>
                <Button size="sm" variant="ghost" className="text-neutral-200" onClick={() => setPendingAction(null)}>Cancel</Button>
              </div>
            </div>
          )}

          {(check?.running || bulk || loaded?.running) && (
            <ProgressToastStack>
              {loaded?.running && <ProgressToast label="Loading offers" done={loaded.done} total={Math.max(loaded.done, 1)} color="bg-sky-500" />}
              {check?.running && (
                <ProgressToast label={check.phase} done={check.done} total={check.total} color="bg-orange-500"
                  detail={`${[...links.values()].filter(l => l.status === "not_found").length} not found so far`} onStop={() => { stop.current = true }} />
              )}
              {bulk && <ProgressToast label={bulk.what} done={bulk.done} total={bulk.total} color="bg-sky-500" detail={bulk.failed.length ? `${bulk.failed.length} failed` : undefined} />}
            </ProgressToastStack>
          )}

          {error && <p className="whitespace-pre-wrap rounded bg-red-950/30 p-2 text-sm text-red-400">{error}</p>}
          {notice && <p className="rounded bg-green-950/30 p-2 text-sm text-green-400">{notice}</p>}

          {!loaded?.running && shown.length === 0 && !error && <p className="text-sm text-neutral-400">No offers match the filters.</p>}

          <ul className="space-y-3">
            {pageItems.map(o => {
              const status = txt(o.status)
              const editable = EDITABLE.includes(status)
              const hasOrders = !!o.account_order_ids?.length
              const busy = busyId === o.id
              const lk = links.get(o.id)
              const day = createdDay(o as unknown as ManagedOffer)
              return (
                <li key={o.id} className={`rounded-lg border bg-neutral-900 p-3 text-white ${selected.has(o.id) ? "border-sky-500" : "border-neutral-600"}`}>
                  <div className="flex gap-3">
                    <input type="checkbox" className="mt-1 size-4 shrink-0" checked={selected.has(o.id)} onChange={e => { setPendingAction(null); toggle(o.id, e.target.checked) }} aria-label={`Select #${o.id}`} />
                    {o.image_urls?.[0] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={o.image_urls[0]} alt="" className="hidden h-20 w-20 rounded object-cover sm:block" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`rounded px-2 py-0.5 text-xs ${statusColor[status] || "bg-neutral-600"}`}>{status}</span>
                        <span className="text-xs text-neutral-400">#{o.id}</span>
                        {day && <span className="text-xs text-neutral-400">created {day}</span>}
                        {o.game?.name && <span className="text-xs text-neutral-400">{txt(o.game.name)}</span>}
                        {o.is_manual_delivery && <span className="text-xs text-sky-300">manual{o.delivery_time?.format ? ` · ${txt(o.delivery_time.format)}` : ""}</span>}
                        {hasOrders && <span className="text-xs text-purple-300">orders: {o.account_order_ids!.join(", ")}</span>}
                        {lk && (
                          <span title={lk.message} className={`rounded px-1.5 py-0.5 text-xs ${lk.status === "not_found" ? "bg-red-700 font-semibold" : lk.status === "ok" ? "bg-green-800" : "bg-yellow-700"}`}>
                            FunPay: {lk.status === "not_found" ? `not found${lk.confirmed ? " ✓✓" : ""}` : lk.status === "ok" ? "open" : "couldn't open"}
                          </span>
                        )}
                      </div>
                      <p className="break-words font-medium">{txt(o.title)}</p>
                      <p className="text-sm">
                        <b>{txt(o.price_display) || `€${txt(o.price)}`}</b>
                        {o.views !== undefined && o.views !== null && <span className="text-neutral-400"> · {txt(o.views)} views</span>}
                        {o.sheet ? (
                          <span className="text-neutral-400">
                            {" "}· sheet row {o.sheet.row} · {o.sheet.employee}
                            {o.sheet.link && <> · <a className="underline" href={o.sheet.link} target="_blank" rel="noreferrer">source</a></>}
                          </span>
                        ) : <span className="text-neutral-500"> · not in sheet</span>}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={!editable || busy} onClick={() => setEditing(editing === o.id ? null : o.id)}>{editing === o.id ? "Close edit" : "Edit"}</Button>
                    {status === "listed" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setVisibility(o, "unlist")}>Move to draft</Button>}
                    {status === "draft" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setVisibility(o, "list")}>List (publish)</Button>}
                    <Button size="sm" variant="destructive" disabled={!editable || hasOrders || busy} onClick={() => askDelete(o)}
                      title={!editable || hasOrders ? "Only draft/listed offers without orders can be deleted" : "Permanent"}>
                      {confirmDelete === o.id ? "Click again to DELETE permanently" : "Delete"}
                    </Button>
                    {busy && <span className="self-center text-xs text-neutral-400">Working...</span>}
                  </div>

                  {editing === o.id && (
                    <EditOffer offer={o} onSaved={(updated, warn) => { replaceOffer(updated); setEditing(null); setNotice(`#${o.id} saved${warn ? ` (${warn})` : ""}`) }} />
                  )}
                </li>
              )
            })}
          </ul>

          {pages > 1 && (
            <div className="flex items-center justify-between text-sm text-neutral-300">
              <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(p => p - 1)}>← Prev</Button>
              <span>Page {page + 1} of {pages} · {shown.length} offers</span>
              <Button size="sm" variant="secondary" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)}>Next →</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}

function EditOffer({ offer, onSaved }: { offer: Offer; onSaved: (o: Offer, warning?: string) => void }) {
  const initial = {
    title: txt(offer.title),
    price: txt(offer.price),
    description: txt(offer.description),
    images: (offer.image_urls || []).join("\n"),
    duration: txt(offer.delivery_time?.duration),
    unit: txt(offer.delivery_time?.unit) || "hours",
    instructions: txt(offer.delivery_instructions),
  }
  const [v, setV] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const set = (k: keyof typeof initial) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setV(prev => ({ ...prev, [k]: e.target.value }))

  const save = async () => {
    // Only send what changed - GameBoost allows max 10 writes per offer per hour
    const changes: Record<string, unknown> = {}
    if (v.title !== initial.title) changes.title = v.title
    if (v.price !== initial.price) changes.price = v.price
    if (v.description !== initial.description) changes.description = v.description
    if (v.images !== initial.images) changes.image_urls = parseImageUrls(v.images)
    if (v.duration !== initial.duration || v.unit !== initial.unit) changes.delivery_time = { duration: Number(v.duration), unit: v.unit }
    if (v.instructions !== initial.instructions) changes.delivery_instructions = v.instructions

    if (!Object.keys(changes).length) { setErr("Nothing changed"); return }
    const problems = listingProblems({
      title: changes.title as string | undefined,
      description: changes.description as string | undefined,
      imageUrls: changes.image_urls as string[] | undefined,
    })
    if (problems.length) { setErr(problems.join("; ")); return }

    setSaving(true); setErr(null)
    try {
      const res = await fetch(`/api/gameboost/offers/${offer.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      onSaved(data.offer, data.sheetWarning)
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed")
    } finally {
      setSaving(false)
    }
  }

  const label = "text-xs text-neutral-300 block mb-1"
  return (
    <div className="mt-3 border-t border-neutral-700 pt-3 space-y-3">
      <div>
        <label className={label}>Title</label>
        <Input className="border-neutral-600" value={v.title} onChange={set("title")} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className={label}>Price (EUR)</label>
          <Input className="border-neutral-600" inputMode="decimal" value={v.price} onChange={set("price")} />
        </div>
        <div>
          <label className={label}>Delivery time</label>
          <Input className="border-neutral-600" inputMode="numeric" value={v.duration} onChange={set("duration")} />
        </div>
        <div>
          <label className={label}>Unit</label>
          <select className="w-full rounded-md border border-neutral-600 bg-transparent h-9 px-2 text-sm" value={v.unit} onChange={set("unit")}>
            {["minutes", "hours", "days"].map(u => <option key={u} value={u} className="text-black">{u}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label className={label}>Description</label>
        <Textarea className="border-neutral-600 min-h-[80px]" value={v.description} onChange={set("description")} />
      </div>
      <div>
        <label className={label}>Image URLs (one per line - the full list replaces the current images)</label>
        <Textarea className="border-neutral-600 font-mono text-xs" value={v.images} onChange={set("images")} />
      </div>
      <div>
        <label className={label}>Delivery instructions (visible to buyer, not encrypted)</label>
        <Textarea className="border-neutral-600" value={v.instructions} onChange={set("instructions")} />
      </div>
      {err && <p className="text-red-400 text-sm">{err}</p>}
      <Button type="button" className="bg-white text-black hover:bg-neutral-200" onClick={save} disabled={saving}>
        {saving ? "Saving..." : "Save changes to GameBoost"}
      </Button>
    </div>
  )
}
