import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { EldoradoAuth, EldoradoAuthError, eldoradoCredentials } from "@/lib/destinations/eldorado/auth"
import { EXPLORE, explore, type ExploreWhat } from "@/lib/destinations/eldorado/explore"

export const runtime = "nodejs"
export const maxDuration = 30

/** GET /api/eldorado/explore?what=my-offers|public-offers|csv-example|eligibility[&gameId=] — READ-ONLY (GET to Eldorado). */
export async function GET(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const q = new URL(req.url).searchParams
  const what = q.get("what") as ExploreWhat
  if (!(what in EXPLORE)) return NextResponse.json({ error: `what must be one of ${Object.keys(EXPLORE).join(", ")}` }, { status: 400 })
  if ((what === "public-offers" || what === "csv-example") && !q.get("gameId")) return NextResponse.json({ error: "Enter an Eldorado game id" }, { status: 400 })
  const creds = eldoradoCredentials()
  if (!creds) return NextResponse.json({ error: "Set ELDORADO_CLIENT_ID and ELDORADO_CLIENT_SECRET in Vercel, then redeploy." }, { status: 400 })
  try {
    const r = await explore(new EldoradoAuth(creds), (u, i) => fetch(u, i) as never, what, q)
    console.log(`eldorado explore ${what}: HTTP ${r.status}, ${r.offers.length} offers`)
    return NextResponse.json(r)
  } catch (e) {
    return NextResponse.json({ error: e instanceof EldoradoAuthError ? e.message : "Eldorado request failed" }, { status: 502 })
  }
}
