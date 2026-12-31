import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fillAttributes, matchEldoradoGame, optionRange, parseCount, accountGames, type AttrSpec, type LibraryGame } from "../lib/destinations/eldorado/library"
import { publishToEldorado, type EldoradoDeps, type EldoradoItem } from "../lib/destinations/eldorado/destination"
import { uploadedImage, logRow } from "../lib/destinations/eldorado/server"
import { publishTargets, canEldoradoRow, type ResultRow } from "../lib/auto/rows"

const LIB = JSON.parse(readFileSync("tests/fixtures/eldorado/library-accounts.json", "utf8")) as LibraryGame[]
const RAID = JSON.parse(readFileSync("tests/fixtures/eldorado/attributes-73.json", "utf8")) as AttrSpec[]

test("eldorado game: exact name or synonym of an ACCOUNT game only; never fuzzy", () => {
  assert.deepEqual(matchEldoradoGame(["Fortnite"], LIB), { gameId: "16", name: "Fortnite" }, "Fortnite exists in 5 categories: the Account one")
  assert.equal(matchEldoradoGame(["Raid Shadow Legends"], LIB)?.gameId, "73", "punctuation ignored")
  assert.equal(matchEldoradoGame(["Raid"], LIB), null)
  assert.equal(matchEldoradoGame([undefined, ""], LIB), null)
  assert.ok(accountGames(LIB).every(g => g.gameId) && accountGames(LIB).length > 100)
})

test("eldorado details: numbers parsed and converted (K/M), ranges chosen from the number, required missing -> lowest + reported", () => {
  assert.equal(parseCount("15 000"), 15000)
  assert.equal(parseCount("1.5M"), 1500000)
  assert.equal(parseCount("12k energy"), 12000)
  assert.deepEqual(optionRange("50001+"), [50001, Infinity])
  assert.deepEqual(optionRange("0-1m"), [0, 1e6])
  assert.deepEqual(optionRange("0-19"), [0, 19])
  assert.equal(optionRange("Other"), null)
  const r = fillAttributes(RAID, { "Account level": "62", Energy: "12000", "Legendary champions": "25" })
  const by = (id: string) => r.attributes.find(a => a.id === id)
  assert.deepEqual(by("raid-level-numeric"), { id: "raid-level-numeric", type: "Numeric", value: 62 })
  assert.deepEqual(by("raid-energy-numeric"), { id: "raid-energy-numeric", type: "Numeric", value: 12 }, "Energy is in K")
  assert.deepEqual(by("raid-shadow-legends-energy"), { id: "raid-shadow-legends-energy", type: "Select", values: ["10001-20000"] })
  assert.deepEqual(by("raid-shadow-legends-legendary-champions")?.type, "Select")
  // every required detail is sent; the missing ones are reported
  assert.equal(r.attributes.length, RAID.filter(a => a.isRequired).length)
  assert.ok(r.defaulted.includes("Power") && r.defaulted.includes("Mythical Champions") && !r.defaulted.includes("Level"))
  const none = fillAttributes(RAID, {})
  assert.deepEqual(none.attributes.find(a => a.id === "raid-shadow-legends-energy"), { id: "raid-shadow-legends-energy", type: "Select", values: ["0-5000"] })
})

const ITEM: EldoradoItem = {
  ref: "r1", link: "https://funpay.com/en/lots/offer?id=12345678", seller: "M", title: "Raid acc lvl 62", description: "Nice account.",
  images: Array.from({ length: 7 }, (_, i) => `https://i.postimg.cc/a/${i}.png`), price: 325, priceInput: "x2",
  categoryId: "900", category: "Raid: Shadow Legends Accounts", gameNames: ["RAID: Shadow Legends"], params: { Level: "62" },
}

function fakeDeps(over: Partial<EldoradoDeps> = {}) {
  const log: string[] = []
  const saved = new Map<string, { gameId: string; name: string }>()
  let body: Record<string, any> | undefined
  const deps: EldoradoDeps = {
    library: async () => LIB,
    attributes: async () => RAID,
    servers: async () => [],
    savedGame: async c => saved.get(c) || null,
    saveGame: async (c, g, by) => void (saved.set(c, g), log.push(`save ${c}=${g.gameId} ${by}`)),
    findByTitle: async () => null,
    uploadImage: async url => (log.push(`upload ${url}`), { image: { smallImage: `${url}-s`, largeImage: `${url}-l`, originalSizeImage: `${url}-o` } }),
    uploadCollage: async urls => (log.push(`collage ${urls.length}`), { image: { smallImage: "c-s", largeImage: "c-l", originalSizeImage: "c-o" }, used: urls.length }),
    create: async (b, pause) => ((body = b), log.push(pause ? "create+pause" : "create"), { status: 201, messages: [], id: "uuid-1", paused: pause ? true : undefined }),
    log: async (_i, r) => void log.push(`log ${r.status}`),
    ...over,
  }
  return { deps, log, saved, body: () => body }
}
const SETTINGS = { listNow: false, deliveryDuration: 4, deliveryUnit: "hours" as const }

test("eldorado publish: link+price+seller is enough: game matched + remembered, 5 images uploaded, details filled, created PAUSED, logged", async () => {
  const f = fakeDeps()
  const [r] = await publishToEldorado([ITEM], SETTINGS, f.deps)
  assert.equal(r.status, "created")
  assert.equal(r.paused, true)
  assert.deepEqual(r.game, { gameId: "73", name: "Raid: Shadow Legends" })
  assert.equal(f.log.filter(l => l.startsWith("upload")).length, 4, "7 screenshots: 4 uploaded as they are...")
  assert.ok(f.log.includes("collage 3"), "...and the other 3 as ONE collage (option A)")
  assert.ok(f.log.includes("save 900=73 auto") && f.log.at(-1) === "log created")
  const d = f.body()!.details
  assert.equal(d.offerImages.length, 5)
  assert.equal(d.mainOfferImage.largeImage, "https://i.postimg.cc/a/0.png-l")
  assert.equal(d.guaranteedDeliveryTime, "Day1", "Eldorado account offers: 20 minutes or 1 day; default 1 day")
  assert.equal(d.pricing.pricePerUnit.amount, 325)
  assert.ok(f.body()!.augmentedGame.offerAttributes.some((a: any) => a.id === "raid-level-numeric" && a.value === 62))
  assert.equal(d.offerImages[4].largeImage, "c-l", "picture 5 = the collage")
  assert.ok(r.warnings!.some(w => /picture 5 is a collage of 3/.test(w)) && r.warnings!.some(w => /lowest value/.test(w)))
})

test("eldorado publish: unknown game asks once; duplicate title not created; refused upload / create / pause are reported", async () => {
  let f = fakeDeps()
  const unknown = await publishToEldorado([{ ...ITEM, gameNames: ["Some Game"], category: "Some Game Accounts" }], SETTINGS, f.deps)
  assert.equal(unknown[0].status, "needs_game")
  assert.ok(!f.log.includes("create+pause"))
  const picked = await publishToEldorado([{ ...ITEM, gameNames: ["Some Game"] }], SETTINGS, f.deps, { "900": { gameId: "73", name: "Raid: Shadow Legends" } })
  assert.equal(picked[0].status, "created")
  assert.ok(f.log.includes("save 900=73 user"))

  f = fakeDeps({ findByTitle: async () => ({ id: "old", state: "Paused" }) })
  const dup = await publishToEldorado([ITEM], SETTINGS, f.deps)
  assert.equal(dup[0].status, "duplicate")
  assert.ok(!f.log.includes("create+pause") && f.log.includes("log duplicate"))

  f = fakeDeps({ uploadImage: async () => ({ error: "Eldorado image upload HTTP 403" }), uploadCollage: async () => ({ error: "Eldorado image upload HTTP 403", used: 0 }) })
  const noImg = await publishToEldorado([ITEM], SETTINGS, f.deps)
  assert.equal(noImg[0].status, "failed")
  assert.match(noImg[0].error!, /403/)
  assert.ok(!f.log.includes("create+pause"))

  f = fakeDeps({ create: async () => ({ status: 400, messages: ["Required attribute 'Energy' is not set."] }) })
  assert.match((await publishToEldorado([ITEM], SETTINGS, f.deps))[0].error!, /Energy/)

  f = fakeDeps({ create: async () => ({ status: 201, messages: [], id: "u2", paused: false, pauseError: "HTTP 500" }) })
  const live = (await publishToEldorado([ITEM], SETTINGS, f.deps))[0]
  assert.equal(live.status, "created")
  assert.equal(live.paused, false)
  assert.ok(live.warnings!.some(w => /NOT paused/.test(w)))
  assert.equal(logRow(ITEM, live, "now")[7], "ACTIVE (pause failed)")
})

test("eldorado upload answer: the stored image is found in any wrapper", () => {
  // live answer 2026-12-02: folder paths; offers store bare file names
  assert.deepEqual(uploadedImage({ localPaths: ["/offerimages/u_Offer_1_1Small.jpeg", "/offerimages/u_Offer_1_2Large.jpeg", "/offerimages/u_Offer_1_3Original.jpeg"] }),
    { smallImage: "u_Offer_1_1Small.jpeg", largeImage: "u_Offer_1_2Large.jpeg", originalSizeImage: "u_Offer_1_3Original.jpeg" })
  assert.deepEqual(uploadedImage({ data: { smallImage: "a", largeImage: "b", originalSizeImage: "c" } }), { smallImage: "a", largeImage: "b", originalSizeImage: "c" })
  assert.equal(uploadedImage({ ok: true }), null)
})

test("publish targets: GameBoost and Eldorado tracked separately; a row on GameBoost can still go to Eldorado", () => {
  const base = { status: "ready", game: { id: 1, slug: "g", name: "G" }, flags: [], defaulted: [], removed: [], images: ["https://x/1.png"] } as unknown as ResultRow
  const a = { ...base, key: "a", eldoradoPrep: { ref: "a", status: "ok" } } as unknown as ResultRow
  const b = { ...base, key: "b", eldoradoPrep: { ref: "b", status: "ok" }, result: { ref: "b", status: "created", offerId: 5, offerStatus: "draft" } } as ResultRow
  const prep = { ref: "x", status: "ok" } as any
  const c = { ...base, key: "c", eldoradoPrep: prep, eldorado: { ref: "c", status: "created", offerId: "x", paused: true } } as ResultRow
  const sel = new Set(["a", "b", "c"])
  assert.deepEqual(publishTargets([a, b, c], sel, "gameboost").gameboost.map(r => r.key), ["a", "c"])
  assert.deepEqual(publishTargets([a, b, c], sel, "eldorado").eldorado.map(r => r.key), ["a", "b"])
  assert.equal(publishTargets([a, b, c], sel, "both").count, 3)
  assert.equal(canEldoradoRow({ ...c, eldorado: { ref: "c", status: "needs_game" } } as ResultRow), true)
})

test("routes need a session", async () => {
  process.env.SESSION_SECRET ||= "test-secret"
  for (const p of ["../app/api/auto/eldorado/route"]) {
    const { POST } = await import(p)
    assert.equal((await POST(new Request("http://localhost/x", { method: "POST", body: "{}" }))).status, 401)
  }
  const { GET } = await import("../app/api/eldorado/games/route")
  assert.equal((await GET(new Request("http://localhost/x"))).status, 401)
})

test("eldorado title lookup: short plain-word searches (Eldorado refuses long search text)", async () => {
  const { searchQueries } = await import("../lib/destinations/eldorado/server")
  const q = searchQueries("🔵380+ Ancient 🟣36 🔴27 🟡4 Ninja + 20 Legy, level 70, lots of champions and more")
  assert.ok(q.every(x => x.length <= 40 && !/[🔵+,]/u.test(x)))
  assert.equal(q[0], "380 Ancient 36 27 4 Ninja 20 Legy level")
  assert.ok(q.length >= 2 && q.at(-1)!.length <= 10)
})

test("eldorado prepare: game + required details ready for review; unknown game asks; checks show Eldorado's rules", async () => {
  const { prepareForEldorado } = await import("../lib/destinations/eldorado/destination")
  const { eldoradoChecks } = await import("../lib/auto/eldoradoChecks")
  const { validateAttributes } = await import("../lib/destinations/eldorado/library")
  const f = fakeDeps()
  const p = await prepareForEldorado(ITEM, f.deps)
  assert.equal(p.status, "ok")
  if (p.status !== "ok") return
  assert.equal(p.game.gameId, "73")
  assert.deepEqual(validateAttributes(p.specs, p.attributes), [], "every required detail is there and valid")
  assert.ok(p.found.includes("Level") && p.defaulted.includes("Power"))
  assert.equal((await prepareForEldorado({ ...ITEM, categoryId: "901", gameNames: ["Nope"], category: "Nope Accounts" }, f.deps)).status, "needs_game")

  const checks = eldoradoChecks({ ...ITEM, title: "t".repeat(170), eldoradoPrep: p })
  const text = checks.map(c => c.message).join(" | ")
  assert.match(text, /shortened to 160/)
  assert.match(text, /4 pictures \+ picture 5 = a collage of 3/)
  assert.match(text, /lowest value: .*Power/)
  assert.ok(!checks.some(c => c.level === "error"))
  assert.ok(eldoradoChecks({ ...ITEM, images: [], eldoradoPrep: p }).some(c => c.level === "error"))

  assert.deepEqual(validateAttributes(RAID, [{ id: "raid-level-numeric", type: "Numeric", value: 500 }]).slice(0, 1), ["Level: must be 0-100"])
  assert.ok(validateAttributes(RAID, []).some(e => /Energy is required/.test(e)))
  assert.ok(validateAttributes(RAID, [{ id: "raid-shadow-legends-level", type: "Select", values: ["nope"] }]).some(e => /choose one/.test(e)))
})

test("eldorado publish: details reviewed on the page are used (checked against Eldorado's spec), broken ones never sent", async () => {
  const { prepareForEldorado } = await import("../lib/destinations/eldorado/destination")
  let f = fakeDeps()
  const p = await prepareForEldorado(ITEM, f.deps)
  if (p.status !== "ok") throw new Error("prep")
  const edited = p.attributes.map(a => (a.id === "raid-power-numeric" ? { ...a, value: 4.5 } : a))
  const [ok] = await publishToEldorado([{ ...ITEM, eldorado: { gameId: "73", attributes: edited } }], SETTINGS, f.deps)
  assert.equal(ok.status, "created")
  assert.ok(f.body()!.augmentedGame.offerAttributes.some((a: any) => a.id === "raid-power-numeric" && a.value === 4.5))
  f = fakeDeps()
  const [bad] = await publishToEldorado([{ ...ITEM, eldorado: { gameId: "73", attributes: [] } }], SETTINGS, f.deps)
  assert.equal(bad.status, "failed")
  assert.match(bad.error!, /Energy is required/)
  assert.ok(!f.log.includes("create+pause"))
})

test("eldorado request: reviewed details are parsed safely", async () => {
  const { parseEldoradoRequest } = await import("../lib/auto/eldoradoRequest")
  const r = parseEldoradoRequest({
    items: [{ ref: "a", link: "https://funpay.com/en/lots/offer?id=12345678", seller: "M", title: "Raid acc", description: "d", images: ["https://i.postimg.cc/a.png"], priceInput: "10",
      game: { id: 1, slug: "raid", name: "Raid" }, params: { Level: "5", x: 3 }, categoryId: "900",
      eldorado: { gameId: "73", attributes: [{ id: "raid-level-numeric", type: "Numeric", value: 5 }, { id: "bad" }, { id: "s", type: "Select", values: ["v1"] }] } }],
    settings: { deliveryDuration: 1, deliveryUnit: "days" },
  })
  assert.ok(!("error" in r))
  if ("error" in r) return
  assert.deepEqual(r.items[0].params, { Level: "5" })
  assert.deepEqual(r.items[0].eldorado, { gameId: "73", attributes: [{ id: "raid-level-numeric", type: "Numeric", value: 5 }, { id: "s", type: "Select", values: ["v1"] }] })
  assert.equal(r.items[0].price, 10)
  assert.equal(r.settings.eldoradoDelivery, "Day1")
  const fast = parseEldoradoRequest({ items: [{ ref: "a", link: "https://funpay.com/en/lots/offer?id=12345678", seller: "M", title: "Raid acc", description: "d", images: ["https://i.postimg.cc/a.png"], priceInput: "10", game: { id: 1, slug: "raid", name: "Raid" } }], settings: { deliveryDuration: 1, deliveryUnit: "days", eldoradoDelivery: "Minute20" } })
  assert.ok(!("error" in fast) && fast.settings.eldoradoDelivery === "Minute20")
  const bad = parseEldoradoRequest({ items: [{ ref: "a", link: "https://funpay.com/en/lots/offer?id=12345678", seller: "M", title: "Raid acc", description: "d", images: ["https://i.postimg.cc/a.png"], priceInput: "10", game: { id: 1, slug: "raid", name: "Raid" } }], settings: { deliveryDuration: 1, deliveryUnit: "days", eldoradoDelivery: "Hour5" } })
  assert.ok("error" in bad)
  const { POST } = await import("../app/api/eldorado/prepare/route")
  assert.equal((await POST(new Request("http://localhost/x", { method: "POST", body: "{}" }))).status, 401)
})

test("live test 2026-12-03 (offers 83609189, 83901900, 69567283): album links without https, details from the title/description", async () => {
  const { externalMediaLinks } = await import("../lib/sources/funpay")
  assert.deepEqual(externalMediaLinks("\"Screenshots: imgur.com/a/k5dmYEB\n\nAn absolute monster"), ["https://imgur.com/a/k5dmYEB"])
  assert.deepEqual(externalMediaLinks("see https://imgur.com/a/x1 or imgur.com/a/x1"), ["https://imgur.com/a/x1"], "not twice")
  const { textCount, optionForCount, baseName } = await import("../lib/destinations/eldorado/library")
  const t = "#P96 GOD-TIER APEX LEGENDS ACCOUNT | Level 636 | 518 Legendary Skins | 10 Heirlooms\nLevel 636\n518 Legendary Skins\n10 Heirlooms:\n2x Wraith Kunai"
  assert.equal(textCount("Level", t), 636)
  assert.equal(textCount("Legendary Skins Count", t), 518)
  assert.equal(textCount("Heirloom Count", t), 10)
  assert.equal(textCount("Exotic Shards", t), null)
  assert.equal(textCount("Heirloom", "Level 330 | 167 Legendary Skins | 2 Universal Heirlooms"), 2)
  assert.equal(textCount("Level", "Level 5 and Level 7"), null, "two different numbers: no guess")
  assert.equal(textCount("Level", "Level 30 100 skins"), 30)
  assert.equal(baseName("Legendary Skins Count"), "Legendary Skins")
  const opts = ["0-9K", "10K-19K", "20K-29K"].map(n => ({ id: n, name: n }))
  assert.equal(optionForCount(opts, 19500)?.id, "10K-19K", "gap between ranges -> the lower one")
  assert.equal(optionForCount(opts, 15685)?.id, "10K-19K")
  // Apex (game 33) spec as read live: list + number versions
  const apex = [
    { type: "Select", id: "apex-legends-heirloom", name: "Heirloom", isRequired: true, selectValues: ["0-3", "4-7", "8-11"].map(n => ({ id: n, name: n })) },
    { type: "Numeric", id: "apex-legends-heirloom-count", name: "Heirloom Count", isRequired: true, minValue: 0, maxValue: 30 },
    { type: "Numeric", id: "apex-legends-legendary-skins-count", name: "Legendary Skins Count", isRequired: true, minValue: 0, maxValue: 1500 },
    { type: "Select", id: "apex-legends-legendary-skins", name: "Legendary Skins", isRequired: true, selectValues: ["0-19", "200-449", "450-749"].map(n => ({ id: n, name: n })) },
  ] as AttrSpec[]
  const f = fillAttributes(apex, { Rank: "Silver", Level: "636" }, t)
  assert.deepEqual(f.defaulted, [])
  assert.deepEqual(f.attributes.find(a => a.id === "apex-legends-heirloom"), { id: "apex-legends-heirloom", type: "Select", values: ["8-11"] })
  assert.deepEqual(f.attributes.find(a => a.id === "apex-legends-legendary-skins"), { id: "apex-legends-legendary-skins", type: "Select", values: ["450-749"] })
})

test("imgur-only offer: blocked for GameBoost, goes to Eldorado (screenshots uploaded); lanes speak per site", async () => {
  const { eldoradoItemOf } = await import("../lib/auto/review")
  const { gameboostLane, eldoradoLane, laneSummary } = await import("../lib/auto/lanes")
  const prep = { ref: "k", status: "ok", game: { gameId: "33", name: "Apex Legends" }, specs: [], attributes: [], defaulted: [], found: [], images: [{ url: "https://i.imgur.com/a.png", ok: true }] }
  const row = {
    key: "k", link: "https://funpay.com/en/lots/offer?id=83609189", seller: "M", title: "Apex acc", description: "d", priceInput: "x1", sourcePrice: 1342.42,
    status: "needs_review", game: null, images: [], imgurUrls: ["https://i.imgur.com/a.png"], imgurImages: true, category: "Apex Legends Accounts", categoryId: "1",
    flags: [{ level: "error", code: "imgur_images", message: "imgur" }, { level: "error", code: "game_unknown", message: "pick" }], defaulted: [], removed: [], original: {}, accountData: {}, eldoradoPrep: prep,
  } as unknown as ResultRow
  assert.equal(canEldoradoRow(row), true)
  assert.equal(gameboostLane(row).label, "check")
  assert.equal(eldoradoLane(row).label, "ready")
  assert.equal(eldoradoLane(row).game, "Apex Legends")
  const item = eldoradoItemOf(row)
  assert.deepEqual(item.images, ["https://i.imgur.com/a.png"])
  assert.equal(item.game, undefined)
  const { parseEldoradoRequest } = await import("../lib/auto/eldoradoRequest")
  const parsed = parseEldoradoRequest({ items: [item], settings: { deliveryDuration: 1, deliveryUnit: "days" } })
  assert.ok(!("error" in parsed), "no GameBoost game needed for Eldorado")
  if (!("error" in parsed)) assert.deepEqual(parsed.items[0].gameNames, [])
  const blocked = { ...row, flags: [...row.flags, { level: "error", code: "violation", message: "Still contains: funpay" }] } as ResultRow
  assert.equal(canEldoradoRow(blocked), false, "banned words stop both sites")
  assert.match(eldoradoLane(blocked).note!, /funpay/)
  const created = { ...row, eldorado: { ref: "k", status: "created", offerId: "abcdef12-3456", paused: true, game: { gameId: "33", name: "Apex Legends" } } } as ResultRow
  assert.deepEqual([eldoradoLane(created).label, eldoradoLane(created).id], ["paused", "abcdef12"])
  assert.equal(eldoradoLane({ ...created, eldorado: { ...created.eldorado!, paused: false } } as ResultRow).tone, "alert")
  assert.deepEqual(laneSummary([row, created], eldoradoLane), { ready: 1, paused: 1 })
  const bad = { ...row, eldoradoPrep: { ...prep, images: [{ url: "x", ok: false, problem: "download refused (HTTP 429)" }] } } as unknown as ResultRow
  assert.equal(eldoradoLane(bad).label, "check")
  assert.match(eldoradoLane(bad).note!, /429/)
})

test("user 2026-12-03: '29 HYPERS' = Hypercharge, '15685 CUPS' = Trophies (synonyms)", async () => {
  const { textCount } = await import("../lib/destinations/eldorado/library")
  const t = "💎15685 CUPS💎29 HYPERS💎EVIL GENIE"
  assert.equal(textCount("Hypercharge", t), 29)
  assert.equal(textCount("Trophies", t), 15685)
  const brawl = [{ type: "Numeric", id: "brawl-stars-hypercharge-numeric", name: "Hypercharge", isRequired: true, minValue: 0, maxValue: 110 }] as AttrSpec[]
  assert.deepEqual(fillAttributes(brawl, { Trophies: "15685" }, t).attributes, [{ id: "brawl-stars-hypercharge-numeric", type: "Numeric", value: 29 }])
})

test("user 2026-12-03: 'List immediately' lists on Eldorado too (no pause); 'Create as draft' = paused", async () => {
  const { eldoradoLane } = await import("../lib/auto/lanes")
  let f = fakeDeps()
  const [listed] = await publishToEldorado([ITEM], { ...SETTINGS, listNow: true }, f.deps)
  assert.equal(listed.status, "created")
  assert.equal(listed.listed, true)
  assert.equal(listed.paused, false)
  assert.ok(f.log.includes("create") && !f.log.includes("create+pause"))
  assert.ok(!listed.warnings!.some(w => /NOT paused/.test(w)))
  assert.equal(logRow(ITEM, listed, "now")[7], "listed")
  assert.equal(eldoradoLane({ key: "r1", status: "ready", flags: [], images: ["x"], eldorado: listed } as unknown as ResultRow).label, "listed")
  f = fakeDeps()
  const [draft] = await publishToEldorado([ITEM], SETTINGS, f.deps)
  assert.ok(draft.paused && !draft.listed && f.log.includes("create+pause"))
})

test("user 2026-12-03: imgur-only + Eldorado accepts the screenshots -> GameBoost gets the game's default image (marked); Eldorado keeps imgur", async () => {
  const { defaultForImgurPatch, imgurAcceptedByEldorado, eldoradoImages, canPublishRow } = await import("../lib/auto/rows")
  const { revalidate, toPublishItem, eldoradoItemOf } = await import("../lib/auto/review")
  const { gameboostLane } = await import("../lib/auto/lanes")
  const imgur = ["https://i.imgur.com/aaaaaaa.png", "https://i.imgur.com/bbbbbbb.png"]
  const prep = (ok: boolean) => ({ ref: "k", status: "ok", game: { gameId: "33", name: "Apex Legends" }, specs: [], attributes: [], defaulted: [], found: [], images: imgur.map(url => ({ url, ok, problem: ok ? undefined : "download refused (HTTP 429)" })) })
  const row = {
    key: "k", link: "https://funpay.com/en/lots/offer?id=83609189", seller: "M", title: "Apex acc", description: "d", priceInput: "100", status: "needs_review",
    game: { id: 5, slug: "apex", name: "Apex Legends" }, images: [], imgurUrls: imgur, imgurImages: true, gameDefaultImage: "https://cdn.example.com/apex.png",
    flags: [{ level: "error", code: "imgur_images", message: "imgur" }], defaulted: [], removed: [], original: {}, accountData: {}, eldoradoPrep: prep(true),
  } as unknown as ResultRow
  assert.equal(imgurAcceptedByEldorado(row), true)
  const patch = defaultForImgurPatch(row)!
  assert.deepEqual(patch.images, ["https://cdn.example.com/apex.png"])
  const after = { ...(revalidate({ ...row, ...patch } as any) as ResultRow), key: "k" }
  assert.equal(after.status, "ready", "the imgur flag no longer blocks GameBoost")
  assert.equal(canPublishRow(after), true)
  assert.match(gameboostLane(after).note!, /default image/)
  assert.deepEqual(eldoradoImages(after), imgur, "Eldorado still gets the real screenshots")
  assert.deepEqual(eldoradoItemOf(after).images, imgur)
  assert.match(toPublishItem(after).notes!.join(" "), /default image \(real screenshots only on imgur/)
  // not when Eldorado refused the imgur downloads, nor without a default image for the game
  assert.equal(defaultForImgurPatch({ ...row, eldoradoPrep: prep(false) } as unknown as ResultRow), null)
  assert.equal(defaultForImgurPatch({ ...row, gameDefaultImage: undefined } as ResultRow), null)
  assert.ok(defaultForImgurPatch({ ...row, gameDefaultImage: undefined } as ResultRow, "https://cdn.example.com/x.png"), "a default image saved on the page is used")
})

test("collage refused -> the offer still goes out with the 4 pictures, and says why", async () => {
  const f = fakeDeps({ uploadCollage: async () => ({ error: "image download HTTP 429", used: 0 }) })
  const [r] = await publishToEldorado([ITEM], SETTINGS, f.deps)
  assert.equal(r.status, "created")
  assert.equal(f.body()!.details.offerImages.length, 4)
  assert.ok(r.warnings!.some(w => /could not be uploaded/.test(w)))
})

test("Eldorado publish: a game with servers gets the matched server (tradeEnvironmentId); none matched -> not created", async () => {
  const lol = JSON.parse(readFileSync("tests/fixtures/eldorado/library-17-lol.json", "utf8")).tradeEnvironments
  let f = fakeDeps({ servers: async () => lol })
  const [ok] = await publishToEldorado([{ ...ITEM, params: { ...ITEM.params, Server: "EU West" } }], SETTINGS, f.deps)
  assert.equal(ok.status, "created")
  assert.equal(f.body()!.augmentedGame.tradeEnvironmentId, "2", "Europe West")
  f = fakeDeps({ servers: async () => lol })
  const [bad] = await publishToEldorado([{ ...ITEM, params: { ...ITEM.params, Server: "Russia" } }], SETTINGS, f.deps)
  assert.equal(bad.status, "failed")
  assert.match(bad.error!, /Pick the Eldorado server/)
  assert.ok(!f.log.includes("create+pause"))
  // a server chosen on the page wins
  f = fakeDeps({ servers: async () => lol })
  const { prepareForEldorado } = await import("../lib/destinations/eldorado/destination")
  const p = await prepareForEldorado({ ...ITEM, params: { Server: "Russia" } }, f.deps)
  assert.ok(p.status === "ok" && p.servers!.length > 10 && p.tradeEnvironmentId === undefined)
  const [picked] = await publishToEldorado([{ ...ITEM, params: { Server: "Russia" }, eldorado: { gameId: "73", attributes: (p as any).attributes, tradeEnvironmentId: "8" } }], SETTINGS, f.deps)
  assert.equal(picked.status, "created")
  assert.equal(f.body()!.augmentedGame.tradeEnvironmentId, "8")
})
