import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { bulkTargets, createdDay, filterOffers, sheetIndex, type ManagedOffer } from "../lib/manage/offers"
import { checkLink, checkLinks, checkUrlFor, classify, type LinkFetch } from "../lib/manage/linkCheck"

const at = (d: string) => Math.floor(new Date(`${d}T12:00:00`).getTime() / 1000)
const O = (id: number, status: string, day: string, extra: Partial<ManagedOffer> = {}): ManagedOffer => ({ id, title: `Offer ${id}`, status, created_at: at(day), sheet: { row: id, employee: id % 2 ? "M" : "V", link: `https://funpay.com/lots/offer?id=${id}000`, note: "" }, ...extra })
const LIST = [O(1, "listed", "2026-12-01"), O(2, "draft", "2026-12-10"), O(3, "listed", "2026-12-20"), O(4, "sold", "2026-12-20"), O(5, "listed", "2026-12-25", { account_order_ids: [9] })]

test("manage filters: status, created date range, seller, text, FunPay link result", () => {
  assert.equal(createdDay(O(1, "listed", "2026-12-01")), "2026-12-01")
  assert.equal(createdDay({ created_at: at("2026-12-01") * 1000 }), "2026-12-01", "milliseconds too")
  const ids = (l: ManagedOffer[]) => l.map(o => o.id)
  assert.deepEqual(ids(filterOffers(LIST, { statuses: ["listed"] })), [1, 3, 5])
  assert.deepEqual(ids(filterOffers(LIST, { statuses: [], from: "2026-12-05", to: "2026-12-20" })), [2, 3, 4])
  assert.deepEqual(ids(filterOffers(LIST, { statuses: ["listed", "draft"], seller: "M" })), [1, 3, 5])
  assert.deepEqual(ids(filterOffers(LIST, { statuses: [], text: "offer 2" })), [2])
  const links = new Map([[1, "not_found" as const], [3, "ok" as const]])
  assert.deepEqual(ids(filterOffers(LIST, { statuses: [], link: "not_found" }, links)), [1])
  assert.deepEqual(ids(filterOffers(LIST, { statuses: [], link: "unchecked" }, links)), [2, 4, 5])
})

test("manage bulk: List only drafts, Move to draft only listed, Delete never sold or with orders", () => {
  const t = bulkTargets(LIST, new Set([1, 2, 3, 4, 5]))
  assert.deepEqual(t.list.map(o => o.id), [2])
  assert.deepEqual(t.draft.map(o => o.id), [1, 3, 5])
  assert.deepEqual(t.remove.map(o => o.id), [1, 2, 3], "sold #4 and #5 with an order are never deleted")
  assert.equal(t.check.length, 5)
})

test("manage sheet join: GB id, external id, else a UNIQUE title for older rows", () => {
  const COL = { GB_OFFER_ID: 6, EXTERNAL_ID: 8, TITLE: 3 }
  const row = (n: number, title: string, id = "", ext = "") => ({ rowNumber: n, cells: ["link", "", "M", title, "", "", id, "", ext] })
  const idx = sheetIndex([row(2, "Old Fortnite acc"), row(3, "Twice"), row(4, "Twice"), row(5, "New", "777"), row(6, "Ext", "", "ls-9")], COL)
  assert.equal(idx.find({ id: 777, title: "whatever" })?.rowNumber, 5)
  assert.equal(idx.find({ id: 1, external_id: "ls-9", title: "x" })?.rowNumber, 6)
  assert.equal(idx.find({ id: 2, title: "old fortnite  ACC" })?.rowNumber, 2)
  assert.equal(idx.find({ id: 3, title: "Twice" }), undefined, "two rows with that title: no guess")
})

function fakeFetch(answers: Record<string, ({ status: number; body?: string } | Error)[]>) {
  const calls: string[] = []
  let bodyReads = 0
  const fetcher: LinkFetch = async url => {
    calls.push(url)
    const a = (answers[url] || []).shift() ?? { status: 200 }
    if (a instanceof Error) throw a
    return { status: a.status, text: async () => (bodyReads++, a.body ?? ""), body: { cancel: async () => {} } }
  }
  return { fetcher, calls, bodyReads: () => bodyReads }
}
const noSleep = async () => {}

test("link check: canonical FunPay page; open page = ok without downloading it; 404 or the heading = not found", async () => {
  assert.equal(checkUrlFor("https://funpay.com/lots/offer?id=83901915"), "https://funpay.com/en/lots/offer?id=83901915")
  const dead = readFileSync("tests/fixtures/real/dead-71122224.html", "utf8")
  assert.equal(classify(404).status, "not_found")
  assert.equal(classify(200, dead).status, "not_found", "the real dead page heading")
  assert.equal(classify(200, "<p>the seller says: offer not found in other shops</p>").status, "ok", "the phrase in the text is NOT a dead page (old false positive)")
  const f = fakeFetch({ "https://funpay.com/en/lots/offer?id=1": [{ status: 200, body: "<html>big page</html>" }], "https://funpay.com/en/lots/offer?id=2": [{ status: 404, body: dead }] })
  const ok = await checkLink("https://funpay.com/lots/offer?id=1", { fetcher: f.fetcher, sleep: noSleep })
  assert.equal(ok.status, "ok")
  assert.equal(f.bodyReads(), 0, "an open FunPay page is not downloaded")
  assert.equal((await checkLink("https://funpay.com/lots/offer?id=2", { fetcher: f.fetcher, sleep: noSleep })).status, "not_found")
})

test("link check: rate limit / timeout are retried and NEVER counted as dead", async () => {
  const u = "https://funpay.com/en/lots/offer?id=3"
  let f = fakeFetch({ [u]: [{ status: 429 }, { status: 200 }] })
  const r = await checkLink(u, { fetcher: f.fetcher, sleep: noSleep })
  assert.deepEqual([r.status, r.attempts], ["ok", 2])
  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" })
  f = fakeFetch({ [u]: [timeout, timeout, timeout] })
  const t = await checkLink(u, { fetcher: f.fetcher, sleep: noSleep })
  assert.deepEqual([t.status, t.blocked, t.attempts], ["error", true, 3])
  assert.match(t.message!, /too long/)
  f = fakeFetch({ [u]: [{ status: 403, body: "Just a moment..." }, { status: 403, body: "Just a moment..." }, { status: 403, body: "Just a moment..." }] })
  assert.equal((await checkLink(u, { fetcher: f.fetcher, sleep: noSleep })).status, "error")
})

test("link check: several at once, results in order", async () => {
  const f = fakeFetch({})
  const r = await checkLinks([{ link: "https://funpay.com/lots/offer?id=7", gbId: 7 }, { link: "https://funpay.com/lots/offer?id=8", gbId: 8 }], 4, l => checkLink(l, { fetcher: f.fetcher, sleep: noSleep }))
  assert.deepEqual(r.map(x => [x.gbId, x.status]), [[7, "ok"], [8, "ok"]])
})
