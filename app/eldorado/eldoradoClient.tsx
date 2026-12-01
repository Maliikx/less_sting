"use client"

import { useState } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import NavBar from "../navBar"

type Check = {
  ok: boolean
  login: "ok" | "failed" | "missing"
  error?: string
  url?: string
  summary?: { title?: string; version?: string; operations: string[] }
  attempts?: { url: string; status: number | string; note?: string }[]
}

type Explored = { path?: string; status?: number; error?: string; offers?: Record<string, unknown>[]; raw?: string }

/** Read-only look at Eldorado offers / templates (game ids, attribute ids, how images are stored). */
function Explore() {
  const [gameId, setGameId] = useState("")
  const [out, setOut] = useState<Explored | null>(null)
  const [busy, setBusy] = useState("")
  const go = async (what: string) => {
    setBusy(what)
    try {
      const res = await fetch(`/api/eldorado/explore?what=${what}&gameId=${encodeURIComponent(gameId.trim())}`)
      setOut(await res.json())
    } catch {
      setOut({ error: "Could not reach the server" })
    } finally {
      setBusy("")
    }
  }
  return (
    <div className="space-y-2 border-t border-neutral-500 pt-4 text-sm">
      <h3 className="font-semibold">Look at Eldorado data (read-only)</h3>
      <p className="text-neutral-300">Shows game ids, offer details and image links of existing offers, so the app can fill Eldorado&apos;s fields. Nothing is changed.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => go("my-offers")} disabled={!!busy}>{busy === "my-offers" ? "…" : "My account offers"}</Button>
        <input value={gameId} onChange={e => setGameId(e.target.value)} placeholder="Eldorado game id (from the list)" className="rounded bg-neutral-800 px-2 py-1" />
        <Button onClick={() => go("public-offers")} disabled={!!busy || !gameId.trim()}>{busy === "public-offers" ? "…" : "Other sellers' offers for this game"}</Button>
        <Button onClick={() => go("csv-example")} disabled={!!busy || !gameId.trim()}>{busy === "csv-example" ? "…" : "Eldorado's template for this game"}</Button>
      </div>
      {out && (
        <div className="space-y-2">
          {out.error && <p className="rounded bg-red-950/60 p-2 text-red-200">{out.error}</p>}
          {out.path && <p className="font-mono text-xs">HTTP {out.status} GET {out.path}</p>}
          {!!out.offers?.length && <pre className="max-h-96 overflow-auto rounded bg-neutral-900 p-2 text-xs">{JSON.stringify(out.offers, null, 1)}</pre>}
          {out.raw && (
            <details>
              <summary className="cursor-pointer text-neutral-300">Full answer (first offer / template)</summary>
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-neutral-900 p-2 text-xs">{out.raw}</pre>
            </details>
          )}
          <p className="text-neutral-300">Send a screenshot or copy of this to Claude.</p>
        </div>
      )}
    </div>
  )
}

/** Admin page: check the Eldorado Seller API credentials and download the API description. Read-only. */
export default function EldoradoClient() {
  const [check, setCheck] = useState<Check | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      const res = await fetch("/api/eldorado/spec")
      setCheck(await res.json())
    } catch {
      setCheck({ ok: false, login: "failed", error: "Could not reach the server" })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="flex w-full max-w-[1100px] justify-center px-4 py-10">
      <Card className="w-full border-0 bg-neutral-700/70 text-white">
        <CardHeader className="border-b border-b-neutral-400">
          <NavBar active="eldorado" />
          <CardTitle className="text-white">Eldorado Seller API</CardTitle>
          <CardDescription>
            Checks the Client ID / Client secret set in Vercel and downloads Eldorado&apos;s API description. Read-only: nothing is created,
            changed or deleted on Eldorado.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          <Button onClick={run} disabled={busy}>{busy ? "Checking…" : "Check credentials and find the API description"}</Button>
          {check && (
            <div className="space-y-2 text-sm">
              <p>
                Login:{" "}
                <b className={check.login === "ok" ? "text-green-400" : "text-red-400"}>
                  {check.login === "ok" ? "OK, the credentials work" : check.login === "missing" ? "credentials not set" : "failed"}
                </b>
              </p>
              {check.error && <p className="rounded bg-red-950/60 p-2 text-red-200">{check.error}</p>}
              {check.ok && check.summary && (
                <>
                  <p>
                    Found: <b>{check.summary.title}</b> {check.summary.version} ({check.summary.operations.length} operations)
                  </p>
                  <a href="/api/eldorado/spec?download=1" className="inline-block rounded bg-sky-600 px-3 py-2 font-semibold hover:bg-sky-500">
                    ⬇ Download eldorado-seller-api.json
                  </a>
                  <p className="text-neutral-300">Send this file to Claude. It contains no secrets (only the API description).</p>
                  <details>
                    <summary className="cursor-pointer text-neutral-300">Operations</summary>
                    <ul className="mt-1 font-mono text-xs">{check.summary.operations.map(o => <li key={o}>{o}</li>)}</ul>
                  </details>
                </>
              )}
              {check.attempts && !check.ok && (
                <details open>
                  <summary className="cursor-pointer text-neutral-300">What was tried (send this to Claude)</summary>
                  <ul className="mt-1 space-y-1 font-mono text-xs">
                    {check.attempts.map((a, i) => (
                      <li key={i}>
                        <b>{a.status}</b> {a.url}
                        {a.note && <div className="whitespace-pre-wrap break-all pl-4 text-neutral-400">{a.note}</div>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          <Explore />
        </CardContent>
      </Card>
    </section>
  )
}
