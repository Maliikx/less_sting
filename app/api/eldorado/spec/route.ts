import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { EldoradoAuth, EldoradoAuthError, eldoradoCredentials } from "@/lib/destinations/eldorado/auth"
import { fetchSellerSpec, specSummary } from "@/lib/destinations/eldorado/spec"

export const runtime = "nodejs"
export const maxDuration = 60

/**
 * GET /api/eldorado/spec            -> { ok, login, url, summary, attempts }   (checks the credentials + finds the spec)
 * GET /api/eldorado/spec?download=1 -> the Swagger/OpenAPI JSON as a file
 * READ-ONLY: logs in and reads documentation; never creates, changes or deletes anything on Eldorado.
 * The Client secret and the access token are never returned or logged.
 */
export async function GET(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const creds = eldoradoCredentials()
  if (!creds) {
    return NextResponse.json({ ok: false, login: "missing", error: "Set ELDORADO_CLIENT_ID and ELDORADO_CLIENT_SECRET in Vercel (Environment Variables), then redeploy." }, { status: 400 })
  }
  const auth = new EldoradoAuth(creds)
  try {
    await auth.token()
  } catch (e) {
    const msg = e instanceof EldoradoAuthError ? e.message : "Eldorado login failed"
    console.warn("eldorado spec: login failed")
    return NextResponse.json({ ok: false, login: "failed", error: msg }, { status: 502 })
  }
  const r = await fetchSellerSpec(auth, (u, i) => fetch(u, i) as never)
  if (new URL(req.url).searchParams.get("download") === "1") {
    if (!r.spec) return NextResponse.json({ ok: false, login: "ok", error: "Logged in, but the API description could not be found", attempts: r.attempts }, { status: 404 })
    return new NextResponse(JSON.stringify(r.spec, null, 2), {
      headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="eldorado-seller-api.json"' },
    })
  }
  console.log(`eldorado spec: login ok, spec ${r.spec ? "found" : "not found"} (${r.attempts.length} reads)`)
  return NextResponse.json({ ok: !!r.spec, login: "ok", url: r.url, summary: r.spec ? specSummary(r.spec) : undefined, attempts: r.attempts })
}
