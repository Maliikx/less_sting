import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { matchOption, optionWords } from "../lib/optionMatch"

// FunPay's League of Legends server filter (read live 2026-12-17) vs GameBoost / Eldorado names
const FUNPAY_LOL = ["EU Nordic & East", "EU West", "Japan", "Latin America North", "Latin America South", "North America", "Russia", "Turkey"]
const ELDORADO_LOL = ["Brazil", "Europe Nordic & East", "Europe West", "Latin America North", "Latin America South", "Oceania", "Turkey", "Japan", "North America", "PBE", "Singapore", "Philippines", "Vietnam", "Thailand", "Taiwan", "Middle East", "Korea"]

test("user 2026-12-17: 'EU West' is always 'Europe West' (and the other short forms)", () => {
  assert.equal(matchOption("EU West", ELDORADO_LOL), "Europe West")
  assert.equal(matchOption("EU Nordic & East", ELDORADO_LOL), "Europe Nordic & East")
  assert.equal(matchOption("EUW", ELDORADO_LOL), "Europe West")
  assert.equal(matchOption("EUNE", ELDORADO_LOL), "Europe Nordic & East")
  assert.equal(matchOption("NA", ELDORADO_LOL), "North America")
  assert.equal(matchOption("OCE", ELDORADO_LOL), "Oceania")
  for (const v of FUNPAY_LOL.filter(v => v !== "Russia")) assert.ok(matchOption(v, ELDORADO_LOL), v)
  assert.equal(matchOption("Russia", ELDORADO_LOL), undefined, "not on Eldorado: no guess")
  assert.equal(matchOption("Europe", ELDORADO_LOL), undefined, "two Europe servers: no guess")
  assert.equal(matchOption("Gold", ["Gold I", "Gold II"]), undefined)
  assert.equal(matchOption("Iter", ["Aether (male)", "Lumine (female)"]), "Aether (male)")
  assert.equal(matchOption("Lumine", ["Aether(male)", "Lumine(female)"]), "Lumine(female)")
  assert.equal(matchOption("europe west", ["Europe West", "EU West"]), "Europe West", "exact text wins first")
  assert.deepEqual(optionWords("EU Nordic & East"), ["europe", "nordic", "east"])
})

test("the AI's answer with a small naming difference is kept, not thrown away", async () => {
  const { validateFields } = await import("../lib/ai/extract")
  const spec = [{ key: "server", type: "string", options: ["Europe West", "Europe Nordic & East", "North America"] }] as any
  const r = validateFields({ server: { value: "EU West", evidence: "Server: EU West" } }, spec, "Server: EU West. Level 30.")
  assert.deepEqual(r.fields, { server: "Europe West" })
  assert.deepEqual(r.rejected, [])
})

test("GameBoost fields from FunPay: 'EU West' -> 'Europe West'", async () => {
  const { fieldsFromParams } = await import("../lib/pipeline/prepare")
  const spec = [{ key: "server", type: "string", options: ["Europe West", "Europe Nordic & East", "North America"] }] as any
  assert.deepEqual(fieldsFromParams(spec, { Server: "EU West" }), { server: "Europe West" })
  assert.deepEqual(fieldsFromParams(spec, { Server: "EU Nordic & East" }), { server: "Europe Nordic & East" })
})

test("Eldorado server (trade environment): League of Legends 'EU West' -> Europe West id; a server is required", async () => {
  const { matchServer, serverOptions } = await import("../lib/destinations/eldorado/library")
  const { tradeEnvironments } = JSON.parse(readFileSync("tests/fixtures/eldorado/library-17-lol.json", "utf8"))
  const opts = serverOptions(tradeEnvironments)
  const id = matchServer(tradeEnvironments, { Server: "EU West", Rank: "Gold" })
  assert.equal(opts.find(o => o.id === id)?.value, "Europe West")
  assert.equal(matchServer(tradeEnvironments, { Server: "Russia" }), undefined)
  assert.equal(matchServer([], { Server: "EU West" }), undefined)
  const { eldoradoChecks } = await import("../lib/auto/eldoradoChecks")
  const prep = { ref: "k", status: "ok", game: { gameId: "17", name: "League of Legends" }, specs: [], attributes: [], defaulted: [], found: [], servers: opts, tradeEnvironmentId: undefined } as any
  const base = { title: "LoL acc", description: "d", images: ["https://x/a.png"], seller: "M", link: "x/12345678" }
  assert.ok(eldoradoChecks({ ...base, eldoradoPrep: prep }).some(c => c.level === "error" && /server/.test(c.message)))
  assert.ok(!eldoradoChecks({ ...base, eldoradoPrep: { ...prep, tradeEnvironmentId: id } }).some(c => c.level === "error"))
})
