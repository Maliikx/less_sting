import { adapterFor } from "../sources/index"

/**
 * Fast, steady "offer not found" check for /manage (user 2026-12-31: the old check failed on most offers).
 *  - FunPay links are opened as their canonical English page (lots/offer?id=N).
 *  - Dead = HTTP 404/410, or the page heading "Offer not found" / "Лот не найден" (project rule: only the status/heading
 *    counts, never the description text; the old check matched the phrase anywhere in the page).
 *  - An open page (200) is "ok" as soon as the answer starts: the body is not downloaded (much lighter and faster).
 *  - Blocked / rate-limited / timed out (403, 429, 5xx, captcha, network) is retried with a pause, and is NEVER "dead".
 * Pure apart from the injected fetcher and sleep.
 */
export type LinkStatus = "ok" | "not_found" | "error"
export type LinkResult = { status: LinkStatus; http?: number; message?: string; blocked?: boolean; attempts: number }
export type LinkFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal; redirect: "follow" }) => Promise<{
  status: number
  text(): Promise<string>
  body?: { cancel(): Promise<void> } | null
}>

const DEAD_HEADING = /<h1[^>]*>\s*(?:offer not found|лот не найден|предложение не найдено|page not found|страница не найдена)\s*<\/h1>/i
const BLOCK_PAGE = /just a moment|cf-chl|captcha|attention required|access denied/i

/** The URL to open: FunPay's canonical page when it is a FunPay link, else the link itself. */
export function checkUrlFor(link: string): string {
  const a = adapterFor(link)
  if (a) {
    try {
      return a.adapter.canonicalUrl(a.url)
    } catch {
      /* fall through */
    }
  }
  return link
}

/** What one answer means. `head` = the start of the body (only read when it can decide something). */
export function classify(status: number, head = ""): { status: LinkStatus; blocked?: boolean; message?: string } {
  if (status === 404 || status === 410) return { status: "not_found", message: "Offer not found (page gone)" }
  if (DEAD_HEADING.test(head)) return { status: "not_found", message: "Offer not found (page heading)" }
  if (status === 403 || status === 429 || status >= 500 || BLOCK_PAGE.test(head.slice(0, 20000)))
    return { status: "error", blocked: true, message: `The site did not answer normally (HTTP ${status}): try again later` }
  if (status >= 400) return { status: "error", message: `HTTP ${status}` }
  return { status: "ok" }
}

export async function checkLink(
  link: string,
  deps: { fetcher?: LinkFetch; sleep?: (ms: number) => Promise<void>; waits?: number[]; timeoutMs?: number } = {}
): Promise<LinkResult> {
  const fetcher = deps.fetcher ?? ((u, i) => fetch(u, i) as unknown as ReturnType<LinkFetch>)
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  const waits = deps.waits ?? [2_000, 5_000]
  const url = checkUrlFor(link)
  let last: LinkResult = { status: "error", message: "not checked", attempts: 0 }
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    if (attempt) await sleep(waits[attempt - 1])
    try {
      const res = await fetcher(url, {
        headers: { "user-agent": "Mozilla/5.0 (compatible; LessSting/1.0)", "accept-language": "en-US,en;q=0.9", accept: "text/html" },
        signal: AbortSignal.timeout(deps.timeoutMs ?? 12_000),
        redirect: "follow",
      })
      // the body is only needed when it can change the answer (dead heading on a 200, block page); a normal 200 is not downloaded
      const needBody = res.status !== 200 || /funpay\.com/i.test(url) === false
      let head = ""
      if (needBody) head = (await res.text().catch(() => "")).slice(0, 60_000)
      else {
        // FunPay answers a dead offer with 404, so a 200 is an open offer: stop reading
        await res.body?.cancel().catch(() => undefined)
      }
      const c = classify(res.status, head)
      last = { ...c, http: res.status, attempts: attempt + 1 }
      if (!c.blocked) return last
    } catch (e) {
      const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")
      last = { status: "error", blocked: true, message: timeout ? "The page took too long to open" : `Could not open the page (${e instanceof Error ? e.message : e})`, attempts: attempt + 1 }
    }
  }
  return last
}

/** Run checks with a small number in flight at once. */
export async function checkLinks<T extends { link: string }>(items: T[], concurrency: number, check: (link: string) => Promise<LinkResult>) {
  const out: (T & LinkResult)[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = { ...items[k], ...(await check(items[k].link)) }
      }
    })
  )
  return out
}
