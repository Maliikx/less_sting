import { ELDORADO_LIMITS } from "../destinations/eldorado/offer"
import { descriptionTag } from "../offerRules"
import { validateAttributes } from "../destinations/eldorado/library"
import type { EldoradoPrep } from "../destinations/eldorado/destination"

export type EldCheck = { level: "error" | "warn" | "info"; message: string }

/** What Eldorado's rules will do to this offer, shown in the review before Publish. Pure (client-safe). */
export function eldoradoChecks(
  row: { title: string; description: string; images: string[]; seller: string; link: string; eldoradoPrep?: EldoradoPrep }
): EldCheck[] {
  const out: EldCheck[] = []
  const p = row.eldoradoPrep
  if (!p) out.push({ level: "info", message: "Eldorado details are being prepared…" })
  else if (p.status !== "ok") out.push({ level: "error", message: p.message })
  else {
    for (const e of validateAttributes(p.specs, p.attributes)) out.push({ level: "error", message: `Game details: ${e}` })
    if (p.defaulted.length) out.push({ level: "warn", message: `Not on the FunPay page, set to the lowest value: ${p.defaulted.join(", ")}` })
  }
  if (row.title.trim().length > ELDORADO_LIMITS.title) out.push({ level: "warn", message: `Title is ${row.title.trim().length} characters: shortened to ${ELDORADO_LIMITS.title} on Eldorado` })
  const descLen = row.description.trim().length + descriptionTag(row.seller, row.link).length + 2
  if (descLen > ELDORADO_LIMITS.description) out.push({ level: "warn", message: `Description is ${descLen} characters: shortened to ${ELDORADO_LIMITS.description} on Eldorado` })
  if (!row.images.length) out.push({ level: "error", message: "No images (Eldorado needs at least one)" })
  else if (row.images.length > ELDORADO_LIMITS.images) out.push({ level: "info", message: `${row.images.length} images: the first ${ELDORADO_LIMITS.images} are used on Eldorado` })
  return out
}
