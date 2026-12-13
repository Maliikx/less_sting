import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { LIBRARY_URL, accountGames, type LibraryGame } from "@/lib/destinations/eldorado/library"

export const runtime = "nodejs"

/** GET /api/eldorado/games -> { games: [{ gameId, name }] } (Eldorado's account games, for the one-time game pick). */
export async function GET(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  try {
    const res = await fetch(LIBRARY_URL, { headers: { accept: "application/json" }, next: { revalidate: 3600 } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return NextResponse.json({ games: accountGames((await res.json()) as LibraryGame[]) })
  } catch (e) {
    return NextResponse.json({ error: `Could not load Eldorado's games: ${e instanceof Error ? e.message : e}` }, { status: 502 })
  }
}
