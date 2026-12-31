import { NextResponse } from "next/server"
import { listOffers, publicOffer } from "@/lib/gameboost"
import { errorResponse } from "@/lib/apiHelpers"
import { COL, googleErrorDetails, readRows } from "@/lib/sheets"
import { sheetIndex } from "@/lib/manage/offers"

/** The sheet is read at most every 30 s per instance: /manage loads all offers in pages of 100 (Google's read quota). */
const sheetCache = globalThis as unknown as { __lsManageRows?: { at: number; rows: Promise<Awaited<ReturnType<typeof readRows>>> } }
function cachedRows() {
  const c = sheetCache.__lsManageRows
  if (c && Date.now() - c.at < 30_000) return c.rows
  const rows = readRows()
  sheetCache.__lsManageRows = { at: Date.now(), rows }
  rows.catch(() => (sheetCache.__lsManageRows = undefined))
  return rows
}

export const runtime = "nodejs"

/**
 * GET /api/gameboost/offers?search=&status=&page=<links.next URL>&perPage=25 (max 100)
 * Offers straight from GameBoost (the live truth), joined with the sheet row
 * (employee, source link) via GB_OFFER_ID / EXTERNAL_ID.
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  try {
    const page = await listOffers({
      search: sp.get("search") || undefined,
      status: sp.get("status") || undefined,
      pageUrl: sp.get("page") || undefined,
      perPage: Math.min(100, Math.max(1, Number(sp.get("perPage")) || 25)),
    })

    let rows: Awaited<ReturnType<typeof readRows>> = []
    try {
      rows = await cachedRows()
    } catch (err) {
      console.error("offers list: sheet read failed", googleErrorDetails(err))
    }

    const index = sheetIndex(rows, COL)
    const offers = (page.data || []).map(o => {
      // by GB id / external id, or (older rows without an id) by a unique title
      const row = index.find(o)
      return {
        ...publicOffer(o),
        sheet: row
          ? {
              row: row.rowNumber,
              employee: row.cells[COL.EMPLOYEE] || "",
              link: row.cells[COL.LINK] || "",
              note: row.cells[COL.NOTE] || "",
              createdAt: row.cells[COL.CREATED_AT] || "",
            }
          : null,
      }
    })

    return NextResponse.json({
      offers,
      total: page.meta?.total ?? null,
      currentPage: page.meta?.current_page ?? null,
      lastPage: page.meta?.last_page ?? null,
      next: page.links?.next || null,
      prev: page.links?.prev || null,
    })
  } catch (e) {
    return errorResponse(e, "GET /api/gameboost/offers")
  }
}
