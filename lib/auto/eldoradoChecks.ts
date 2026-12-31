import { ELDORADO_LIMITS, eldoradoImagePlan } from "../destinations/eldorado/offer"
import { descriptionTag } from "../offerRules"
import { validateAttributes } from "../destinations/eldorado/library"
import type { EldoradoPrep } from "../destinations/eldorado/destination"

export type EldCheck = { level: "error" | "warn" | "info"; message: string }

/** What Eldorado's rules will do to this offer, shown in the review before Publish. Pure (client-safe). */
export function eldoradoChecks(
  row: { title: string; description: string; images: string[]; imgurUrls?: string[]; seller: string; link: string; eldoradoPrep?: EldoradoPrep }
): EldCheck[] {
  const images = row.images.length ? row.images : row.imgurUrls || []
  const p = row.eldoradoPrep
  const out: EldCheck[] = []
  if (!p) out.push({ level: "info", message: "Eldorado details are being prepared…" })
  else if (p.status !== "ok") out.push({ level: "error", message: p.message })
  else {
    for (const e of validateAttributes(p.specs, p.attributes)) out.push({ level: "error", message: `Game details: ${e}` })
    if (p.servers?.length && !p.servers.some(s => s.id === p.tradeEnvironmentId)) out.push({ level: "error", message: "Pick the Eldorado server (the FunPay server could not be matched)" })
    if (p.defaulted.length) out.push({ level: "warn", message: `Not on the FunPay page, set to the lowest value: ${p.defaulted.join(", ")}` })
  }
  if (row.title.trim().length > ELDORADO_LIMITS.title) out.push({ level: "warn", message: `Title is ${row.title.trim().length} characters: shortened to ${ELDORADO_LIMITS.title} on Eldorado` })
  const descLen = row.description.trim().length + descriptionTag(row.seller, row.link).length + 2
  if (descLen > ELDORADO_LIMITS.description) out.push({ level: "warn", message: `Description is ${descLen} characters: shortened to ${ELDORADO_LIMITS.description} on Eldorado` })
  if (!images.length) out.push({ level: "error", message: "No images (Eldorado needs at least one)" })
  else {
    if (!row.images.length) out.push({ level: "info", message: `Screenshots only on imgur: ${images.length} imgur image(s) are uploaded to Eldorado (GameBoost cannot use them)` })
    const plan = eldoradoImagePlan(images)
    if (plan.collage.length)
      out.push({ level: "info", message: `${images.length} images: Eldorado gets ${plan.singles.length} pictures + picture ${ELDORADO_LIMITS.images} = a collage of ${plan.collage.length}${plan.dropped ? ` (${plan.dropped} more left out)` : ""}` })
    const checked = p?.status === "ok" ? p.images : undefined
    if (checked) {
      const bad = checked.filter(c => !c.ok)
      if (bad.length === checked.length) out.push({ level: "error", message: `No image can be used: ${bad[0].problem}` })
      else if (bad.length) out.push({ level: "warn", message: `${bad.length} image(s) skipped: ${[...new Set(bad.map(b => b.problem))].join("; ")}` })
    }
  }
  return out
}
