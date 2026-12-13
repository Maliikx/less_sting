import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { prepareForEldorado } from "@/lib/destinations/eldorado/destination"
import { checkImage, eldoradoLibraryDeps } from "@/lib/destinations/eldorado/server"
import type { EldoradoGame } from "@/lib/destinations/eldorado/library"

export const runtime = "nodejs"
export const maxDuration = 60

/**
 * POST /api/eldorado/prepare { items: [{ ref, categoryId, category, gameNames, params }] (max 30), eldoradoPicks? }
 *   -> { results: EldoradoPrep[] }
 * Prepare step for Eldorado: the Eldorado game and its required details filled from the FunPay parameters and the title /
 * description text, plus a download check of the first 5 images, so they can be reviewed/edited before Publish.
 * Reads Eldorado's PUBLIC library only (no login, nothing is written to Eldorado).
 */
export async function POST(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const b = (await req.json().catch(() => null)) as { items?: Record<string, unknown>[]; eldoradoPicks?: Record<string, { gameId?: unknown; name?: unknown }> } | null
  if (!Array.isArray(b?.items) || !b!.items.length || b!.items.length > 30) return NextResponse.json({ error: "1 to 30 offers" }, { status: 400 })
  const picks: Record<string, EldoradoGame> = {}
  for (const [cat, g] of Object.entries(b!.eldoradoPicks || {})) if (g && typeof g.gameId === "string") picks[cat] = { gameId: g.gameId, name: String(g.name || g.gameId) }
  const deps = { ...eldoradoLibraryDeps(), checkImage }
  const results = []
  for (const it of b!.items) {
    const params: Record<string, string> = {}
    if (it.params && typeof it.params === "object") for (const [k, v] of Object.entries(it.params as Record<string, unknown>)) if (typeof v === "string") params[k.slice(0, 100)] = v.slice(0, 300)
    results.push(
      await prepareForEldorado(
        {
          ref: String(it.ref || ""),
          categoryId: typeof it.categoryId === "string" ? it.categoryId : undefined,
          category: typeof it.category === "string" ? it.category : undefined,
          gameNames: Array.isArray(it.gameNames) ? (it.gameNames as unknown[]).filter((x): x is string => typeof x === "string") : [],
          params,
          images: Array.isArray(it.images) ? (it.images as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 5) : [],
          text: typeof it.text === "string" ? it.text.slice(0, 4000) : undefined,
        },
        deps,
        picks
      )
    )
  }
  return NextResponse.json({ results })
}
