import test from "node:test"
import assert from "node:assert/strict"
import {
  actionTargets, canPublishRow, isSelectable, newRow, pruneSelection, rowProblem, rowsFromPaste, rowsToPrepare,
  selectAll, selectCreated, selectReady, type ResultRow,
} from "../lib/auto/rows"

const L = (id: string) => `https://funpay.com/en/lots/offer?id=${id}`

/* ------------------------------------------------------------ input rows: link + price (seller once per batch) */

test("input rows: link + price (number or multiplier); rows without a link are unused; problems named", () => {
  assert.equal(rowProblem(newRow()), null, "an empty row is not an error")
  assert.equal(rowProblem(newRow({ price: "10" })), null, "a row with only the shared price is just unused")
  assert.equal(rowProblem(newRow({ link: L("81847225"), price: "x1.5" })), null)
  assert.equal(rowProblem(newRow({ link: L("81847225"), price: "12,5" })), null)
  assert.equal(rowProblem(newRow({ link: L("81847225"), price: "2x" })), null)
  assert.equal(rowProblem(newRow({ link: "https://funpay.com/en/lots/346/", price: "10" })), "not a FunPay single-offer link")
  assert.equal(rowProblem(newRow({ link: L("81847225") })), "price is missing")
  assert.equal(rowProblem(newRow({ link: L("81847225"), price: "ten" })), "price must be a number or a multiplier like x2")
})

test("input rows: one seller for the whole batch; the same link twice is NOT blocked (titles decide); nothing without a seller", () => {
  const rows = [
    newRow({ link: L("111222"), price: "10" }),
    newRow({ link: "https://funpay.com/ru/lots/offer?id=111222", price: "20" }),
    newRow({ link: L("333444"), price: "x2" }),
    newRow({ link: L("555666"), price: "" }),
    newRow(),
  ]
  const out = rowsToPrepare(rows, "GS")
  assert.deepEqual(out.map(r => [r.link, r.price, r.seller]), [
    [L("111222"), "10", "GS"],
    ["https://funpay.com/ru/lots/offer?id=111222", "20", "GS"],
    [L("333444"), "x2", "GS"],
  ])
  assert.deepEqual(out.map(r => r.key), [rows[0].id, rows[1].id, rows[2].id], "each row keeps its own key")
  assert.deepEqual(rowsToPrepare(rows, ""), [], "no seller chosen -> nothing to prepare")
})

test("paste many links: price optional per line (else 'Price for all'); other words ignored", () => {
  const rows = rowsFromPaste([`${L("111222")} x1.5 Ms`, L("333444"), "", `${L("555666")}\t30`, "no link here"].join("\n"), "x2")
  assert.deepEqual(rows.map(r => [r.link, r.price]), [[L("111222"), "x1.5"], [L("333444"), "x2"], [L("555666"), "30"]])
})

test("title diff: shows exactly the words cleaning removed; spacing/emoji spacing is not a change", async () => {
  const { diffWords, titleChanged } = await import("../lib/auto/diff")
  const emoji = diffWords("🔥Fortnite Account | Instant Delivery", "🔥 Fortnite Account")
  assert.deepEqual(emoji.filter(p => p.kind === "removed").map(p => p.text).join(" "), "| Instant Delivery", "emoji spacing is not a removal")
  const parts = diffWords("Fortnite Account | Instant Delivery | 200 skins | Warranty", "Fortnite Account | 200 skins")
  assert.deepEqual(parts.filter(p => p.kind === "removed").map(p => p.text), ["Instant Delivery |", "| Warranty"])
  assert.equal(parts.filter(p => p.kind === "same").map(p => p.text).join(" "), "Fortnite Account | 200 skins")
  assert.equal(titleChanged("Blood  Raven X-Suit", "Blood Raven X-Suit"), false)
  assert.equal(titleChanged("Blood Raven | FunPay", "Blood Raven"), true)
})

/* ------------------------------------------------------------ buttons: selection + action targets */

function row(key: string, o: Partial<ResultRow> = {}): ResultRow {
  return {
    key, canonicalId: key, link: L(key), seller: "M", priceInput: "10", status: "ready", title: `t${key}`, description: "d", images: ["https://x/1.jpg"],
    accountData: {}, defaulted: [], removed: [], original: {}, flags: [], language: "en", aiUsed: false, tokens: 0,
    game: { id: 1, slug: "g", name: "G" }, ...o,
  } as ResultRow
}
const created = (key: string, offerStatus: string, o: Partial<ResultRow> = {}) => row(key, { result: { ref: key, status: "created", offerId: Number(key.replace(/\D/g, "")) || 1, offerStatus }, ...o })

const ROWS: ResultRow[] = [
  row("r1"), // ready
  row("r2", { status: "needs_review" }),
  row("r3", { game: null }), // ready but no game -> not publishable
  row("r4", { status: "duplicate" }),
  created("c5", "draft"),
  created("c6", "listed"),
  created("c7", "draft", { deleted: true }),
  row("f8", { result: { ref: "f8", status: "failed", error: "x" } }),
]

test("buttons: Select all ready / Select created / header 'select all' pick exactly the right rows", () => {
  assert.deepEqual([...selectReady(ROWS)], ["r1", "f8"], "a failed publish can be fixed and published again")
  assert.deepEqual([...selectCreated(ROWS)], ["c5", "c6"])
  assert.deepEqual([...selectAll(ROWS)], ["r1", "c5", "c6", "f8"])
  assert.deepEqual(ROWS.filter(isSelectable).map(r => r.key), ["r1", "c5", "c6", "f8"])
  assert.equal(canPublishRow(row("x", { result: { ref: "x", status: "created", offerId: 1, offerStatus: "draft" } })), false, "already published")
})

test("buttons: Publish / List now / Back to draft / Delete each act only on rows they fit", () => {
  const all = new Set(ROWS.map(r => r.key))
  const t = actionTargets(ROWS, all)
  assert.deepEqual(t.publish.map(r => r.key), ["r1", "f8"])
  assert.deepEqual(t.listNow.map(r => r.key), ["c5"])
  assert.deepEqual(t.unlist.map(r => r.key), ["c6"])
  assert.deepEqual(t.remove.map(r => r.key), ["c5", "c6"], "deleted rows are not deleted twice")
  const none = actionTargets(ROWS, new Set())
  assert.deepEqual([none.publish.length, none.listNow.length, none.unlist.length, none.remove.length], [0, 0, 0, 0])
  const working = actionTargets([created("c9", "draft", { busy: true })], new Set(["c9"]))
  assert.equal(working.listNow.length, 0, "a row being worked on is not acted on twice")
})

test("buttons: after publishing or deleting, the selection drops rows that can no longer be acted on", () => {
  const sel = new Set(["r1", "c5", "c7", "r2"])
  assert.deepEqual([...pruneSelection(ROWS, sel)], ["r1", "c5"])
})

test("failed publish: GameBoost's complaints are read per field; typed values keep the field's type", async () => {
  const { badFieldsOf, parseFieldInput } = await import("../lib/auto/rows")
  const failed = row("f9", {
    result: { ref: "f9", status: "failed", error: "The selected account data.server is invalid. (and 1 more error) | account_data.server: ... | request_id 51ee | check: server, is_ranked_ready" },
  })
  assert.deepEqual(badFieldsOf(failed), ["server", "is_ranked_ready"])
  assert.deepEqual(badFieldsOf(row("x", { result: { ref: "x", status: "failed", error: "422 | missing: rank" } })), ["rank"])
  assert.deepEqual(badFieldsOf(row("y")), [])
  assert.equal(parseFieldInput("true", false), true)
  assert.equal(parseFieldInput("no", true), false)
  assert.equal(parseFieldInput("42", 0), 42)
  assert.equal(parseFieldInput("abc", 7), 7, "not a number: keep the old value")
  assert.deepEqual(parseFieldInput("PC, PlayStation", ["PC"]), ["PC", "PlayStation"])
  assert.equal(parseFieldInput(" EUW ", "Europe"), "EUW")
})

test("user 2026-12-17: a draft already on GameBoost stays editable; the edits become one PATCH with only the changed fields", async () => {
  const { gbFieldsOf, gameboostPatchOf, canUpdateGameBoost, actionTargets } = await import("../lib/auto/rows")
  const { gameboostLane } = await import("../lib/auto/lanes")
  assert.deepEqual(gbFieldsOf({ images: ["x"], accountData: {} }), ["image_urls", "account_data"])
  const row = {
    key: "k", link: "https://funpay.com/en/lots/offer?id=78914396", seller: "M", title: "Dota acc", description: "MMR 1232", images: ["https://i.postimg.cc/a/b.png"],
    priceInput: "x1.8", priceEur: 56.12, status: "ready", game: { id: 1, slug: "dota-2", name: "Dota 2" }, flags: [], defaulted: [], removed: [], accountData: { mmr_count: 1232 },
    result: { ref: "k", status: "created", offerId: 10612137, offerStatus: "draft", warning: "Created as draft but could not list it: At least one gallery image is required" },
    gbChanges: ["image_urls", "account_data"],
  } as unknown as ResultRow
  assert.equal(canUpdateGameBoost(row), true)
  assert.deepEqual(gameboostPatchOf(row), { image_urls: ["https://i.postimg.cc/a/b.png"], account_data: { mmr_count: 1232 } })
  assert.match(String(gameboostPatchOf({ ...row, gbChanges: ["description"] } as ResultRow).description), /MMR 1232\n\n#M-78914396$/, "description keeps the seller tag")
  assert.equal(gameboostPatchOf({ ...row, gbChanges: ["price"] } as ResultRow).price, 56.12, "the final rounded price")
  assert.deepEqual(actionTargets([row], new Set(["k"])).gameboostUpdate.map(r => r.key), ["k"])
  assert.match(gameboostLane(row).note!, /Update on GameBoost/)
  assert.equal(canUpdateGameBoost({ ...row, gbChanges: undefined } as ResultRow), false)
})

test("live 2026-12-17: a web page given as the image (reddit post) is caught before publishing", async () => {
  const { imagePageProblem } = await import("../lib/auto/imageLinks")
  const { defaultImageProblem } = await import("../lib/auto/defaultImages")
  assert.match(imagePageProblem("https://www.reddit.com/r/DotA2/comments/12tyyxa/introducing_the_new_733_dota_2_logo/")!, /web page, not a picture/)
  assert.match(imagePageProblem("https://imgur.com/a/Zysq7eD")!, /web page/)
  assert.match(imagePageProblem("https://postimg.cc/YGHwR0J6")!, /web page/)
  for (const ok of ["https://i.imgur.com/abc.png", "https://i.postimg.cc/x/y.jpg", "https://sfunpay.com/s/offer/aa/bb/x.jpg", "https://cdn.example.com/pic.webp", "https://i.redd.it/abc"])
    assert.equal(imagePageProblem(ok), null, ok)
  assert.match(defaultImageProblem("https://www.reddit.com/r/DotA2/comments/12tyyxa/x/")!, /web page/)
  const { parsePublishRequest } = await import("../lib/auto/publishRequest")
  const r = parsePublishRequest({ items: [{ ref: "a", link: "https://funpay.com/en/lots/offer?id=78914396", seller: "M", title: "Dota acc", description: "d", images: ["https://www.reddit.com/r/DotA2/comments/x/"], priceInput: "10", game: { id: 1, slug: "dota-2", name: "Dota 2" } }], settings: { deliveryDuration: 1, deliveryUnit: "days" } })
  assert.ok("error" in r && /no real picture/.test(r.error))
})

test("live 2027-01-01: created on GameBoost but the sheet write failed -> the reason is shown and 'Write to sheet' can add the row", async () => {
  const { mapAnswer, sheetReason } = await import("../lib/destinations/gameboost")
  const { needsSheetRow, actionTargets } = await import("../lib/auto/rows")
  const { gameboostLane } = await import("../lib/auto/lanes")
  const err = "Created 1 offer(s) on GameBoost (ids 11677332) but could NOT write them to the sheet. Do not resubmit - add them to the sheet by hand or use Manage offers. Google Sheet error: Range ('Sheet1'!A2001:L2001) exceeds grid limits. Max rows: 2000, max columns: 12 -> The sheet tab is out of rows"
  assert.match(sheetReason(err), /exceeds grid limits/)
  const item = { ref: "k", link: "https://funpay.com/lots/offer?id=1", seller: "M", title: "Dota acc", description: "d", images: [], priceInput: "10", accountData: {}, defaulted: [], game: { id: 1, slug: "dota-2", name: "Dota 2" } }
  const [r] = mapAnswer([item], 500, { error: err, published: [{ title: "dota acc", id: 11677332, status: "listed" }] })
  assert.equal(r.status, "created")
  assert.equal(r.sheetMissing, true)
  assert.match(r.warning!, /exceeds grid limits.*Write to sheet/)
  const row = { key: "k", status: "ready", flags: [], result: r } as unknown as ResultRow
  assert.equal(needsSheetRow(row), true)
  assert.deepEqual(actionTargets([row], new Set(["k"])).sheetFix.map(x => x.key), ["k"])
  assert.equal(gameboostLane(row).tone, "alert")
  assert.equal(needsSheetRow({ ...row, result: { ...r, sheetMissing: false } } as ResultRow), false)
})

test("live 2027-01-01: a Google Play store page as the (default) image is flagged, like reddit", async () => {
  const { imagePageProblem } = await import("../lib/auto/imageLinks")
  assert.match(imagePageProblem("https://play.google.com/store/apps/details?id=com.supercell.clashofclans")!, /web page/)
  assert.match(imagePageProblem("https://apps.apple.com/us/app/clash-of-clans/id529479190")!, /web page/)
  assert.equal(imagePageProblem("https://i.postimg.cc/abc/coc.png"), null)
})
