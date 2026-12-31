/**
 * Matching a value written one way (FunPay, the AI, an offer text) to an option list written another way (GameBoost,
 * Eldorado). User 2026-12-17: "EU West" must become "Europe West" (League of Legends server), "Iter" -> "Aether (male)"
 * (Genshin), and the AI must not fail on such small naming differences either. Pure; never a guess between two options.
 */

/** Whole values with another name (lower case). Add more here. */
export const VALUE_SYNONYMS: Record<string, string> = {
  iter: "aether", "итэр": "aether", "итер": "aether", "люмин": "lumine",
}

/** Short forms of single words (servers / regions mostly). Expanded before comparing. Add more here. */
export const WORD_ABBREVIATIONS: Record<string, string> = {
  eu: "europe", euw: "europe west", eune: "europe nordic east", na: "north america", oce: "oceania", lan: "latin america north",
  las: "latin america south", br: "brazil", tr: "turkey", ru: "russia", jp: "japan", kr: "korea", me: "middle east",
  mena: "middle east", sea: "southeast asia", sg: "singapore", ph: "philippines", vn: "vietnam", th: "thailand", tw: "taiwan",
  us: "united states", usa: "united states", uk: "united kingdom", gb: "united kingdom", w: "west", e: "east",
  ne: "nordic east", sa: "south america", as: "asia", ww: "global", worldwide: "global", intl: "international",
  ps: "playstation", xb: "xbox", ns: "nintendo switch",
}

/** Words that never decide a match ("EU Nordic & East" = "Europe Nordic and East"). */
const FILLER = new Set(["and", "the", "of", "server", "servers", "region", "regions"])

const plain = (s: string) => String(s ?? "").toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim()

/** The words a value stands for: abbreviations expanded, filler dropped. */
export function optionWords(s: string): string[] {
  const out: string[] = []
  for (const w of plain(VALUE_SYNONYMS[plain(s)] ?? s).split(" ").filter(Boolean)) {
    for (const x of (WORD_ABBREVIATIONS[w] ?? w).split(" ")) if (x && !FILLER.has(x)) out.push(x)
  }
  return out
}

/**
 * The ONE option the value names, tried in order (each step must give exactly one option, two = no answer):
 *  1. same text  2. same words after short forms ("EU West" = "Europe West")  3. the option's words start with the value's
 *  ("Lumine" -> "Lumine (female)")  4. every word of the value is in the option  5. every word of the option is in the value.
 */
export function matchOption(raw: string, opts: string[]): string | undefined {
  const value = String(raw ?? "").trim()
  if (!value || !opts.length) return undefined
  const v = optionWords(value)
  const vs = v.join(" ")
  if (!vs) return undefined
  const prepared = opts.map(o => ({ o, w: optionWords(o) }))
  const steps: ((p: { o: string; w: string[] }) => boolean)[] = [
    p => plain(p.o) === plain(value),
    p => p.w.length === v.length && [...p.w].sort().join(" ") === [...v].sort().join(" "),
    p => p.w.join(" ").startsWith(`${vs} `),
    p => v.every(x => p.w.includes(x)),
    p => p.w.length > 0 && p.w.every(x => v.includes(x)),
  ]
  for (const step of steps) {
    const hits = [...new Set(prepared.filter(step).map(p => p.o))]
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) return undefined // ambiguous: never guess
  }
  return undefined
}
