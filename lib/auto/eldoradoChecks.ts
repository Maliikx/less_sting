import { ELDORADO_LIMITS, eldoradoDeliveryTime, DELIVERY_TIMES } from "../destinations/eldorado/offer"
import { descriptionTag } from "../offerRules"
import { validateAttributes } from "../destinations/eldorado/library"
import type { EldoradoPrep } from "../destinations/eldorado/destination"

export type EldCheck = { level: "error" | "warn" | "info"; message: string }

const human = (code: string) => {
  const m = code.match(/^(Minute|Hour|Day)(\d+)$/)
  return m ? `${m[2]} ${m[1].toLowerCase()}${m[2] === "1" ? "" : "s"}` : code
}

/** What Eldorado's rules will do to this offer, shown in the review before Publish. Pure (client-safe). */
export function eldoradoChecks(
  row: { title: string; description: string; images: string[]; seller: string; link: string; eldoradoPrep?: EldoradoPrep },
  delivery: { duration: number; unit: "minutes" | "hours" | "days" }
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
  const code = eldoradoDeliveryTime(delivery.duration, delivery.unit)
  if (!code) out.push({ level: "error", message: `Delivery time has no Eldorado option (max ${human(DELIVERY_TIMES.at(-1)![0])})` })
  else {
    const mins = delivery.duration * (delivery.unit === "days" ? 1440 : delivery.unit === "hours" ? 60 : 1)
    if (DELIVERY_TIMES.find(([c]) => c === code)![1] !== mins) out.push({ level: "info", message: `Delivery ${delivery.duration} ${delivery.unit} → Eldorado's nearest longer option: ${human(code)}` })
  }
  return out
}
