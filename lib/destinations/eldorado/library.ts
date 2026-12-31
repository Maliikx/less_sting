import { matchOption } from "../../optionMatch"
/**
 * Eldorado's public game library and per-game offer details, as used by Eldorado's own website (found in its page code
 * 2026-12-02, checked live from the container):
 *   GET https://www.eldorado.gg/api/library?locale=en                          -> all games/categories (gameId, category, gameName, synonymNames)
 *   GET https://www.eldorado.gg/api/library/{gameId}/Account/attributes/offers?locale=en -> the offer details of that game
 * The website sends details as offerAttributes [{ id, type: "Select", values: [valueId...] } | { id, type: "Numeric", value }].
 * PURE helpers here: matching a game, filling details from the FunPay parameters. Never a fuzzy guess.
 */

export type LibraryGame = { gameId: string; category: string; gameName: string; synonymNames?: string[] | null }
export type NumericAttr = { id: string; name: string; type: "Numeric"; isRequired?: boolean; minValue?: number; maxValue?: number; units?: string | null; precision?: number; defaultNumericValue?: number }
export type SelectAttr = { id: string; name: string; type: "Select"; isRequired?: boolean; isMultiselect?: boolean; selectValues: { id: string; name: string }[] }
export type AttrSpec = NumericAttr | SelectAttr
export type OfferAttribute = { id: string; type: "Select"; values: string[] } | { id: string; type: "Numeric"; value: number }
export type EldoradoGame = { gameId: string; name: string }

export const LIBRARY_URL = "https://www.eldorado.gg/api/library?locale=en"
export const attributesUrl = (gameId: string) => `https://www.eldorado.gg/api/library/${encodeURIComponent(gameId)}/Account/attributes/offers?locale=en`

const norm = (s: string) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[’'`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()

/** Account games only, sorted by name (for the picker). */
export function accountGames(library: LibraryGame[]): EldoradoGame[] {
  return library
    .filter(g => g.category === "Account" && g.gameId != null)
    .map(g => ({ gameId: String(g.gameId), name: g.gameName }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Exactly one Account game whose name or synonym equals one of the names (ignoring case/punctuation); else null. */
export function matchEldoradoGame(names: (string | undefined)[], library: LibraryGame[]): EldoradoGame | null {
  const wanted = names.filter(Boolean).map(n => norm(n!)).filter(Boolean)
  if (!wanted.length) return null
  const hits = library.filter(g => g.category === "Account" && [g.gameName, ...(g.synonymNames || [])].some(n => wanted.includes(norm(n))))
  const ids = [...new Set(hits.map(h => String(h.gameId)))]
  return ids.length === 1 ? { gameId: ids[0], name: hits[0].gameName } : null
}

/* ------------------------------------------------------------ details from FunPay parameters */

const STOP = new Set(["of", "the", "a", "number", "amount", "count", "total", "account", "in", "on"])
const words = (s: string) => new Set(norm(s).split(" ").map(w => w.replace(/s$/, "")).filter(w => w && !STOP.has(w)))

/** The ONE parameter label whose words contain all the detail's words ("Level" ~ "Account level"); else undefined. */
export function paramFor(name: string, params: Record<string, string>): string | undefined {
  const exact = Object.keys(params).filter(k => norm(k) === norm(name))
  if (exact.length === 1) return exact[0]
  const need = words(name)
  if (!need.size) return undefined
  const hits = Object.keys(params).filter(k => {
    const have = words(k)
    return [...need].every(w => have.has(w))
  })
  return hits.length === 1 ? hits[0] : undefined
}

/** "15 000", "1,234", "15k", "1.5M" -> the real count (15000, 1234, 15000, 1500000). null when there is no number. */
export function parseCount(text: string): number | null {
  const m = String(text).replace(/(\d)[\s,](?=\d{3}\b)/g, "$1").match(/(\d+(?:\.\d+)?)\s*([kmкм])?/i)
  if (!m) return null
  const n = parseFloat(m[1])
  const suf = (m[2] || "").toLowerCase()
  return suf === "k" || suf === "к" ? n * 1e3 : suf === "m" || suf === "м" ? n * 1e6 : n
}

const unitFactor = (u?: string | null) => (u === "K" ? 1e3 : u === "M" ? 1e6 : u === "B" ? 1e9 : 1)

/** Option names like "0-19", "50001+", "0-1m", "1m-5m" -> [lo, hi] in real counts. null for "Other" etc. */
export function optionRange(name: string): [number, number] | null {
  const s = name.toLowerCase().replace(/\s+/g, "")
  const num = (x: string) => {
    const m = x.match(/^(\d+(?:\.\d+)?)([km]?)$/)
    return m ? parseFloat(m[1]) * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1) : NaN
  }
  let m = s.match(/^([\d.]+[km]?)\+$/)
  if (m && !isNaN(num(m[1]))) return [num(m[1]), Infinity]
  m = s.match(/^([\d.]+[km]?)-([\d.]+[km]?)$/)
  if (m) {
    const hiSuffix = m[2].match(/[km]$/)?.[0] || ""
    const lo = num(/[km]$/.test(m[1]) ? m[1] : m[1] + hiSuffix)
    const hi = num(m[2]) // gaps such as 19,500 between "10K-19K" and "20K-29K" are handled by optionForCount
    if (!isNaN(lo) && !isNaN(hi)) return [lo, hi]
  }
  return null
}

export type FillResult = { attributes: OfferAttribute[]; defaulted: string[]; found: string[] }

/**
 * Other words sellers use for a detail (user, 2026-12-03: "29 HYPERS" = Hypercharge). Keyed by the detail's base name,
 * lower case. Used for the title/description text and the FunPay parameter labels. Add words here as they show up.
 */
export const DETAIL_SYNONYMS: Record<string, string[]> = {
  hypercharge: ["hyper", "hypers", "hypercharges"],
  trophies: ["cups", "trophy"],
  brawlers: ["fighters"],
  "legendary skins": ["legendaries"],
  heirloom: ["heirlooms", "relic", "relics"],
  "adventure rank": ["ar"],
  "current rank": ["rank"],
}

/** The detail's base name and its synonyms, normalised. */
export const namesFor = (name: string) => [norm(baseName(name)), ...(DETAIL_SYNONYMS[norm(baseName(name))] || []).map(norm)].filter(Boolean)

/** "Heirloom Count" -> "Heirloom", "Legendary Skins Count" -> "Legendary Skins" (the list and number versions of one detail). */
export const baseName = (name: string) => String(name).replace(/\b(count|numeric|amount|number of|total)\b/gi, " ").replace(/\s+/g, " ").trim() || name

// thousands with "," or a non-breaking space ("15 000"); a plain space is NOT joined ("Level 30 100 skins")
const NUM = String.raw`(\d{1,3}(?:[,\u00a0\u202f]\d{3})+|\d+(?:\.\d+)?)[ \t]*([kKmM](?![a-zA-Z]))?`
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * A count written in the title/description next to the detail's name: "354 Legendary Skins", "10 Heirlooms",
 * "2 Universal Heirlooms", "Level 636", "Level: 741". Only when every mention gives the SAME number (never a guess).
 */
export function textCount(name: string, text?: string): number | null {
  if (!text) return null
  const names = namesFor(name)
  const nameRe = names
    .map(n => n.split(" ").filter(Boolean))
    .filter(p => p.length)
    .map(parts => parts.map((w, i) => (i === parts.length - 1 ? `${esc(w.replace(/s$/, ""))}(?:e?s)?` : esc(w))).join("[\\s_-]+"))
    .join("|")
  if (!nameRe) return null
  const nameGroup = `(?:${nameRe})`
  // same line only; at most one word between ("2 Universal Heirlooms")
  const before = new RegExp(String.raw`(?<![\w.])${NUM}\+?[ \t]*(?:x[ \t]*)?(?:[a-z]+[ \t]+)?${nameGroup}\b`, "gi")
  const after = new RegExp(String.raw`\b${nameGroup}[ \t]*[:\-–=]?[ \t]*${NUM}(?![\w.])`, "gi")
  const seen = new Set<number>()
  for (const re of [before, after]) for (const m of text.matchAll(re)) {
    const n = parseCount(`${m[1].replace(/[,\u00a0\u202f]/g, "")}${m[2] || ""}`)
    if (n !== null) seen.add(n)
  }
  return seen.size === 1 ? [...seen][0] : null
}

/** The option whose range holds the count; gaps between ranges ("10K-19K", "20K-29K") belong to the lower one. */
export function optionForCount(opts: { id: string; name: string }[], count: number): { id: string; name: string } | null {
  const ranged = opts.map(o => ({ o, r: optionRange(o.name) })).filter((x): x is { o: { id: string; name: string }; r: [number, number] } => !!x.r).sort((a, b) => a.r[0] - b.r[0])
  let pick: (typeof ranged)[number] | undefined
  for (const x of ranged) if (x.r[0] <= count) pick = x
  if (!pick) return null
  const next = ranged[ranged.indexOf(pick) + 1]
  return count <= pick.r[1] || (next && count < next.r[0]) ? pick.o : null
}

/**
 * Fill the game's details from the FunPay parameters, then the title/description text. Numbers: read and converted to the
 * detail's unit (K, M), kept only inside the allowed range. Lists: the option whose range holds the number of the
 * same detail (list and number versions share a name, "Heirloom" ~ "Heirloom Count"), or the option the parameter
 * text names. Required and not found -> the LOWEST value (number = min, list = first option), reported in `defaulted`
 * (same rule as GameBoost). Optional and not found -> left out.
 */
export function fillAttributes(specs: AttrSpec[], params: Record<string, string>, text?: string): FillResult {
  const out: OfferAttribute[] = []
  const defaulted: string[] = []
  const found: string[] = []
  const countOf = (name: string): number | null => {
    const label = paramFor(name, params) ?? paramFor(baseName(name), params) ?? namesFor(name).slice(1).map(n => paramFor(n, params)).find(Boolean)
    const fromParam = label ? parseCount(params[label]) : null
    return fromParam ?? textCount(name, text)
  }
  const counts = new Map<string, number>() // base name -> real count
  for (const s of specs.filter((x): x is NumericAttr => x.type === "Numeric")) {
    const count = countOf(s.name)
    const p = 10 ** (s.precision ?? 0)
    const value = count === null ? null : Math.round((count / unitFactor(s.units)) * p) / p
    const inRange = value !== null && value >= (s.minValue ?? -Infinity) && value <= (s.maxValue ?? Infinity)
    if (inRange) {
      counts.set(norm(baseName(s.name)), count!)
      out.push({ id: s.id, type: "Numeric", value: value! })
      found.push(s.name)
    } else if (s.isRequired) {
      out.push({ id: s.id, type: "Numeric", value: s.minValue ?? s.defaultNumericValue ?? 0 })
      defaulted.push(s.name)
    }
  }
  for (const s of specs.filter((x): x is SelectAttr => x.type === "Select")) {
    const opts = s.selectValues || []
    let ids: string[] = []
    const count = counts.get(norm(baseName(s.name))) ?? countOf(s.name)
    if (count !== null && count !== undefined) {
      const hit = optionForCount(opts, count)
      if (hit) ids = [hit.id]
    }
    if (!ids.length) {
      const label = paramFor(s.name, params)
      if (label) {
        const t = norm(params[label])
        const named = matchOption(params[label], opts.map(o => o.name)) // "EU West" = "Europe West"
        const exact = named ? opts.filter(o => o.name === named) : opts.filter(o => norm(o.name) === t)
        const inside = opts.filter(o => norm(o.name).length > 2 && ` ${t} `.includes(` ${norm(o.name)} `))
        if (exact.length === 1) ids = [exact[0].id]
        else if (s.isMultiselect && inside.length) ids = inside.map(o => o.id)
        else if (inside.length === 1) ids = [inside[0].id]
      }
    }
    if (ids.length) {
      out.push({ id: s.id, type: "Select", values: ids })
      found.push(s.name)
    } else if (s.isRequired && opts.length) {
      out.push({ id: s.id, type: "Select", values: [opts[0].id] })
      defaulted.push(s.name)
    }
  }
  return { attributes: out, defaulted: [...new Set(defaulted)], found: [...new Set(found)] }
}

/** Problems with details before sending: unknown field/value ids, out-of-range numbers, required ones missing. */
export function validateAttributes(specs: AttrSpec[], attrs: OfferAttribute[]): string[] {
  const errors: string[] = []
  const byId = new Map(specs.map(s => [s.id, s]))
  for (const a of attrs) {
    const s = byId.get(a.id)
    if (!s) { errors.push(`unknown detail ${a.id}`); continue }
    if (s.type === "Numeric") {
      const v = (a as { value?: unknown }).value
      if (typeof v !== "number" || !Number.isFinite(v)) errors.push(`${s.name}: not a number`)
      else if ((s.minValue !== undefined && v < s.minValue) || (s.maxValue !== undefined && v > s.maxValue)) errors.push(`${s.name}: must be ${s.minValue}-${s.maxValue}${s.units ? ` ${s.units}` : ""}`)
    } else {
      const vals = (a as { values?: unknown }).values
      const ok = new Set(s.selectValues.map(o => o.id))
      if (!Array.isArray(vals) || !vals.length || vals.some(v => !ok.has(String(v)))) errors.push(`${s.name}: choose one of the listed options`)
      else if (!s.isMultiselect && vals.length > 1) errors.push(`${s.name}: only one option allowed`)
    }
  }
  const have = new Set(attrs.map(a => a.id))
  for (const s of specs) if (s.isRequired && !have.has(s.id)) errors.push(`${s.name} is required`)
  return errors
}

/** "Level: 62", "Energy: 10001-20000" for the review table. */
export function describeAttribute(specs: AttrSpec[], a: OfferAttribute): string {
  const s = specs.find(x => x.id === a.id)
  if (!s) return a.id
  if (a.type === "Numeric") return `${s.name}: ${a.value}${s.type === "Numeric" && s.units ? s.units : ""}`
  const names = a.values.map(v => (s.type === "Select" ? s.selectValues.find(o => o.id === v)?.name : v) || v)
  return `${s.name}: ${names.join(", ")}`
}

/* ------------------------------------------------------------ servers / regions ("trade environments") */

/**
 * Some games have servers on Eldorado that are NOT game details but the offer's "trade environment" (League of Legends:
 * Server = Europe West / Europe Nordic & East / ...; checked live 2026-12-17 on GET /api/library/17/Account). An offer
 * sends the chosen (lowest) one as augmentedGame.tradeEnvironmentId, like Eldorado's own website.
 */
export type TradeEnv = { id: string; name?: string; value?: string; isDefault?: boolean; isHidden?: boolean; childTradeEnvironments?: TradeEnv[] | null }
export type ServerOption = { id: string; label: string; value: string }
export const gameCategoryUrl = (gameId: string) => `https://www.eldorado.gg/api/library/${encodeURIComponent(gameId)}/Account?locale=en`

/** Every selectable (lowest) server, labelled with its parents ("Region: Europe › Server: EU West"). Hidden ones left out. */
export function serverOptions(tree: TradeEnv[] | null | undefined, parents: string[] = []): ServerOption[] {
  const out: ServerOption[] = []
  for (const t of tree || []) {
    if (t.isHidden) continue
    const here = [...parents, String(t.value ?? t.id)]
    if (t.childTradeEnvironments?.length) out.push(...serverOptions(t.childTradeEnvironments, here))
    else out.push({ id: String(t.id), label: here.join(" › "), value: String(t.value ?? "") })
  }
  return out
}

/** The server named by the FunPay parameter of the same name ("Server: EU West" -> "Europe West"); a lone/default one; else none. */
export function matchServer(tree: TradeEnv[] | null | undefined, params: Record<string, string>): string | undefined {
  const opts = serverOptions(tree)
  if (!opts.length) return undefined
  if (opts.length === 1) return opts[0].id
  const names = [...new Set((tree || []).map(t => t.name).filter((n): n is string => !!n)), "Server", "Region"]
  for (const n of names) {
    const label = paramFor(n, params)
    if (!label) continue
    const hit = matchOption(params[label], opts.map(o => o.value))
    if (hit) {
      const same = opts.filter(o => o.value === hit)
      if (same.length === 1) return same[0].id
    }
  }
  const defaults = (tree || []).filter(t => t.isDefault && !t.childTradeEnvironments?.length)
  return defaults.length === 1 ? String(defaults[0].id) : undefined
}
