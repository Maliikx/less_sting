"use client"

import { useEffect, useMemo, useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import NavBar from "../navBar"
import { defaultImageProblem, type DefaultImage } from "@/lib/auto/defaultImages"

type Game = { id: number; name: string }

/**
 * Default images (one per GameBoost game), used when an offer has no screenshots. Stored in the sheet's own DEFAULT_IMG
 * tab; this page reads and saves them through /api/auto/default-image, so nobody has to open the sheet.
 */
export default function DefaultImages() {
  const [images, setImages] = useState<DefaultImage[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [filter, setFilter] = useState("")
  const [broken, setBroken] = useState<Set<number>>(new Set())

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/auto/default-image")
      if (res.status === 401) { window.location.href = "/login"; return }
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setImages(((data.images || []) as DefaultImage[]).sort((a, b) => a.gameName.localeCompare(b.gameName)))
      setBroken(new Set())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { void load() }, [])

  const save = async (img: { gameId: number; gameName: string; url: string }) => {
    setError(null)
    setNotice(null)
    const res = await fetch("/api/auto/default-image", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(img) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    setImages(prev => [...prev.filter(x => x.gameId !== img.gameId), { ...img, updatedAt: new Date().toISOString() }].sort((a, b) => a.gameName.localeCompare(b.gameName)))
    setBroken(prev => { const n = new Set(prev); n.delete(img.gameId); return n })
    setNotice(`Saved the default image for ${img.gameName}. Offers prepared from now on use it.`)
  }

  const shown = useMemo(() => images.filter(i => !filter.trim() || i.gameName.toLowerCase().includes(filter.trim().toLowerCase())), [images, filter])
  const problems = images.filter(i => defaultImageProblem(i.url) || broken.has(i.gameId)).length

  return (
    <section className="flex w-full max-w-300 px-[5%] md:px-[10%] py-20">
      <Card className="bg-neutral-700/70 border-0 w-full">
        <CardHeader className="border-b-neutral-400 border-b">
          <NavBar active="images" />
          <CardTitle className="text-white">Default images</CardTitle>
          <CardDescription>
            One picture per GameBoost game, used when an offer has no screenshots (and on GameBoost when the screenshots are only on imgur).
            The link must open the picture itself (right-click the picture → &quot;Copy image address&quot;), not a web page, and not imgur.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-white">
          <AddGame existing={new Set(images.map(i => i.gameId))} onSave={save} />

          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Input className="max-w-64 border-neutral-600 bg-neutral-200 text-neutral-900" placeholder="Filter by game" value={filter} onChange={e => setFilter(e.target.value)} />
            <Button variant="secondary" size="sm" onClick={load} disabled={loading}>{loading ? "Loading..." : "Reload"}</Button>
            <span className="text-neutral-300">{images.length} game(s){problems ? <b className="text-red-400"> · {problems} with a problem</b> : ""}</span>
          </div>

          {error && <p className="whitespace-pre-wrap rounded bg-red-950/30 p-2 text-sm text-red-400">{error}</p>}
          {notice && <p className="rounded bg-green-950/30 p-2 text-sm text-green-400">{notice}</p>}
          {!loading && !images.length && !error && <p className="text-sm text-neutral-400">No default images yet. Add one above.</p>}

          <ul className="space-y-3">
            {shown.map(img => (
              <ImageRow key={img.gameId} img={img} broken={broken.has(img.gameId)}
                onBroken={() => setBroken(prev => new Set(prev).add(img.gameId))} onSave={save} />
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  )
}

function ImageRow({ img, broken, onBroken, onSave }: { img: DefaultImage; broken: boolean; onBroken: () => void; onSave: (i: { gameId: number; gameName: string; url: string }) => Promise<void> }) {
  const [url, setUrl] = useState(img.url)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => setUrl(img.url), [img.url])
  const problem = defaultImageProblem(img.url) || (broken ? "This picture does not load (deleted, or the link is not a picture)" : null)
  const changed = url.trim() !== img.url
  const newProblem = changed && url.trim() ? defaultImageProblem(url.trim()) : null
  const submit = async () => {
    setBusy(true)
    setErr(null)
    try {
      await onSave({ gameId: img.gameId, gameName: img.gameName, url: url.trim() })
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className={`flex gap-3 rounded-lg border bg-neutral-900 p-3 ${problem ? "border-red-600" : "border-neutral-600"}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={img.url} alt="" onError={onBroken} className="h-24 w-24 shrink-0 rounded bg-neutral-800 object-cover" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <b>{img.gameName || `Game #${img.gameId}`}</b>
          <span className="text-xs text-neutral-400">GameBoost game #{img.gameId}</span>
          {img.updatedAt && <span className="text-xs text-neutral-400">updated {img.updatedAt.slice(0, 16).replace("T", " ")}</span>}
        </div>
        {problem && <p className="rounded bg-red-950/50 px-2 py-1 text-xs text-red-300">⚠ {problem}. Offers of this game will not list on GameBoost until it is replaced.</p>}
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-64 flex-1 border-neutral-600 bg-neutral-200 font-mono text-xs text-neutral-900" value={url} onChange={e => setUrl(e.target.value)} />
          <Button size="sm" disabled={!changed || busy || !!newProblem || !url.trim()} onClick={submit}>{busy ? "Checking..." : "Save"}</Button>
          {changed && <Button size="sm" variant="ghost" className="text-neutral-300" onClick={() => setUrl(img.url)}>Undo</Button>}
        </div>
        {changed && url.trim() && !newProblem && (
          // eslint-disable-next-line @next/next/no-img-element
          <div className="flex items-center gap-2 text-xs text-neutral-400"><img src={url.trim()} alt="" className="h-12 w-12 rounded object-cover" /> new picture (preview)</div>
        )}
        {(newProblem || err) && <p className="text-xs text-red-400">{newProblem || err}</p>}
      </div>
    </li>
  )
}

function AddGame({ existing, onSave }: { existing: Set<number>; onSave: (i: { gameId: number; gameName: string; url: string }) => Promise<void> }) {
  const [q, setQ] = useState("")
  const [games, setGames] = useState<Game[]>([])
  const [pick, setPick] = useState("")
  const [url, setUrl] = useState("")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const search = async () => {
    setErr(null)
    try {
      const res = await fetch(`/api/gameboost/games?search=${encodeURIComponent(q.trim())}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setGames(data.games || [])
      setPick(data.games?.[0] ? String(data.games[0].id) : "")
      if (!data.games?.length) setErr("No GameBoost game found for that search")
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  const game = games.find(g => String(g.id) === pick)
  const problem = url.trim() ? defaultImageProblem(url.trim()) : null
  const submit = async () => {
    if (!game) return
    setBusy(true)
    setErr(null)
    try {
      await onSave({ gameId: game.id, gameName: game.name, url: url.trim() })
      setUrl("")
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-sky-700 bg-sky-950/30 p-3 text-sm">
      <p className="font-semibold text-sky-200">Add or replace a game&apos;s default image</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="max-w-56 border-neutral-600 bg-neutral-200 text-neutral-900" placeholder="Search GameBoost game" value={q}
          onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void search() }} />
        <Button size="sm" variant="secondary" onClick={search} disabled={!q.trim()}>Search</Button>
        {games.length > 0 && (
          <select className="h-9 rounded-md border border-neutral-600 bg-neutral-200 px-2 text-neutral-900" value={pick} onChange={e => setPick(e.target.value)}>
            {games.map(g => <option key={g.id} value={g.id}>{g.name}{existing.has(g.id) ? " (has one: replace)" : ""}</option>)}
          </select>
        )}
      </div>
      {game && (
        <div className="flex flex-wrap items-center gap-2">
          <Input className="min-w-64 flex-1 border-neutral-600 bg-neutral-200 font-mono text-xs text-neutral-900" placeholder="https://... picture link (.jpg / .png)" value={url} onChange={e => setUrl(e.target.value)} />
          <Button size="sm" onClick={submit} disabled={busy || !url.trim() || !!problem}>{busy ? "Checking..." : existing.has(game.id) ? "Replace" : "Save"}</Button>
          {url.trim() && !problem && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url.trim()} alt="" className="h-12 w-12 rounded object-cover" />
          )}
        </div>
      )}
      {(problem || err) && <p className="text-xs text-red-400">{problem || err}</p>}
    </div>
  )
}
