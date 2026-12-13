import { NextResponse } from "next/server"
import { isAuthed } from "@/lib/session"
import { EldoradoAuth, EldoradoAuthError, eldoradoCredentials } from "@/lib/destinations/eldorado/auth"
import { EldoradoClient } from "@/lib/destinations/eldorado/client"
import { buildAccountOffer, type EldoradoImage } from "@/lib/destinations/eldorado/offer"
import { offerSummary } from "@/lib/destinations/eldorado/explore"

export const runtime = "nodejs"
export const maxDuration = 60

type Body = { title?: string; description?: string; price?: number; gameId?: string; imageUrl?: string; copyImagesFrom?: string; attributes?: string; seller?: string }

/**
 * POST /api/eldorado/test-offer — ONE live test offer, created and PAUSED at once (testing phase), then read back so we see
 * what Eldorado stored (images, game details). Answers what the API description can't: are outside image links accepted,
 * can an image already on Eldorado be reused, and how game details must be sent. Asked for on the page with a confirmation.
 */
export async function POST(req: Request) {
  if (!(await isAuthed(req))) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  const b = (await req.json().catch(() => ({}))) as Body
  const creds = eldoradoCredentials()
  if (!creds) return NextResponse.json({ error: "Set ELDORADO_CLIENT_ID and ELDORADO_CLIENT_SECRET in Vercel." }, { status: 400 })
  let rawAttributes: Record<string, unknown>[] | undefined
  if (b.attributes?.trim()) {
    try {
      const a = JSON.parse(b.attributes)
      if (!Array.isArray(a)) throw new Error()
      rawAttributes = a
    } catch {
      return NextResponse.json({ error: "Game details must be a JSON list, e.g. [{\"id\":\"level-05\"}]" }, { status: 400 })
    }
  }
  const client = new EldoradoClient(new EldoradoAuth(creds), (u, i) => fetch(u, i) as never)
  try {
    let imageObjects: EldoradoImage[] | undefined
    if (b.copyImagesFrom?.trim()) {
      const src = await client.getMyOffer(b.copyImagesFrom.trim())
      const o = (src.json as { offer?: { mainOfferImage?: EldoradoImage; offerImages?: EldoradoImage[] } } | undefined)?.offer
      if (!src.ok || !o?.mainOfferImage) return NextResponse.json({ error: `Could not read offer ${b.copyImagesFrom} (HTTP ${src.status})` }, { status: 400 })
      imageObjects = [o.mainOfferImage, ...(o.offerImages || [])]
    }
    const built = buildAccountOffer({
      title: b.title || "", description: b.description || "", images: b.imageUrl ? [b.imageUrl] : [], imageObjects,
      seller: b.seller || "TEST", link: "test-offer", price: Number(b.price), deliveryDuration: 1, deliveryUnit: "days",
      game: { gameId: String(b.gameId || "").trim(), rawAttributes },
    })
    if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 })
    const r = await client.createPaused(built.body)
    console.log(`eldorado test offer: create HTTP ${r.created.status}, pause ${r.paused?.status ?? "-"}`)
    const readBack = r.id ? await client.getMyOffer(r.id) : undefined
    const stored = (readBack?.json as { offer?: Parameters<typeof offerSummary>[0] & { offerImages?: unknown } } | undefined)?.offer
    return NextResponse.json({
      sent: built.body,
      create: { status: r.created.status, messages: r.created.messages },
      offerId: r.id,
      pause: r.paused ? { status: r.paused.status, ok: r.paused.ok, messages: r.paused.messages } : undefined,
      stored: stored ? { ...offerSummary(stored), mainImageStored: stored.mainOfferImage, imagesStored: stored.offerImages } : undefined,
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof EldoradoAuthError ? e.message : "Eldorado request failed" }, { status: 502 })
  }
}
