import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { parseEldoradoRequest } from "@/lib/auto/eldoradoRequest"
import { publishToEldorado } from "@/lib/destinations/eldorado/destination"
import { eldoradoServerDeps } from "@/lib/destinations/eldorado/server"

export const runtime = "nodejs"
export const maxDuration = 300

/**
 * POST /api/auto/eldorado { items, settings, eldoradoPicks } -> { results: EldoradoResult[] }
 * Called when the user presses Publish on /auto with Eldorado chosen (after a confirmation). "Create as draft" = created
 * and PAUSED at once; "List immediately" (literal listNow: true) = left on sale. Logged to the sheet's own ELDORADO tab.
 */
export async function POST(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const input = parseEldoradoRequest(await req.json().catch(() => null))
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 })
  let deps
  try {
    deps = eldoradoServerDeps()
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
  const results = await publishToEldorado(input.items, input.settings, deps, input.picks)
  console.log(`eldorado publish: ${results.map(r => `${r.ref}=${r.status}${r.offerId ? `#${r.offerId}` : ""}${r.status === "created" ? (r.listed ? "(listed)" : r.paused ? "(paused)" : "!NOT-PAUSED") : ""}`).join(" ")}`)
  return NextResponse.json({ results })
}
