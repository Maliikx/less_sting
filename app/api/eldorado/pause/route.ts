import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { EldoradoAuth, EldoradoAuthError, eldoradoCredentials } from "@/lib/destinations/eldorado/auth"
import { EldoradoClient } from "@/lib/destinations/eldorado/client"

export const runtime = "nodejs"

/**
 * POST /api/eldorado/pause { offerId, action?: "pause" | "resume" } — pauses (default) or puts back on sale one of OUR Eldorado
 * offers. Asked for on the page with a confirmation.
 */
export async function POST(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const { offerId, action = "pause" } = (await req.json().catch(() => ({}))) as { offerId?: string; action?: string }
  if (action !== "pause" && action !== "resume") return NextResponse.json({ error: "action must be pause or resume" }, { status: 400 })
  if (!offerId || !/^[0-9a-f-]{36}$/i.test(offerId)) return NextResponse.json({ error: "offerId missing" }, { status: 400 })
  const creds = eldoradoCredentials()
  if (!creds) return NextResponse.json({ error: "Set ELDORADO_CLIENT_ID and ELDORADO_CLIENT_SECRET in Vercel." }, { status: 400 })
  try {
    const client = new EldoradoClient(new EldoradoAuth(creds), (u, i) => fetch(u, i) as never)
    const r = action === "resume" ? await client.resume(offerId) : await client.pause(offerId)
    console.log(`eldorado ${action} ${offerId}: HTTP ${r.status}`)
    return NextResponse.json({ ok: r.ok, status: r.status, messages: r.messages }, { status: r.ok ? 200 : 502 })
  } catch (e) {
    return NextResponse.json({ error: e instanceof EldoradoAuthError ? e.message : "Eldorado request failed" }, { status: 502 })
  }
}
