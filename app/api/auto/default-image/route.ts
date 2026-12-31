import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { defaultImageProblem } from "@/lib/auto/defaultImages"
import { getDefaultImageStore } from "@/lib/auto/defaultImagesServer"

export const runtime = "nodejs"

/** "text/html" when the link answers with a page; null when it is a picture or could not be checked (never blocks on a network error). */
async function isWebPage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { range: "bytes=0-1023", "user-agent": "Mozilla/5.0 (compatible; LessSting/1.0)" }, signal: AbortSignal.timeout(8000) })
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
    await res.arrayBuffer().catch(() => undefined)
    return res.ok && /^text\/html|^application\/xhtml/.test(type) ? type : null
  } catch {
    return null
  }
}

/** GET /api/auto/default-image -> { images: [{ gameId, gameName, url, updatedAt }] } */
export async function GET(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  try {
    return NextResponse.json({ images: [...(await getDefaultImageStore().all()).values()] })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

/**
 * POST /api/auto/default-image { gameId, gameName, url }
 * Saves (or replaces) the default image for one game in the sheet's own DEFAULT_IMG tab.
 */
export async function POST(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const b = (await req.json().catch(() => ({}))) as { gameId?: unknown; gameName?: unknown; url?: unknown }
  const gameId = Number(b.gameId)
  const url = typeof b.url === "string" ? b.url.trim() : ""
  const gameName = typeof b.gameName === "string" ? b.gameName.trim().slice(0, 120) : ""
  if (!Number.isInteger(gameId) || gameId <= 0) return NextResponse.json({ error: "gameId is required" }, { status: 400 })
  const problem = defaultImageProblem(url)
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })
  // the link must open a picture, not a web page (a reddit post link was saved once: GameBoost then refused to list)
  const html = await isWebPage(url)
  if (html) return NextResponse.json({ error: `This link opens a web page (${html}), not a picture. Open the picture itself and copy its IMAGE address (it usually ends in .jpg or .png).` }, { status: 400 })
  try {
    await getDefaultImageStore().set({ gameId, gameName, url })
    return NextResponse.json({ ok: true, image: { gameId, gameName, url } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
