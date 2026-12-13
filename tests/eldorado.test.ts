import test from "node:test"
import assert from "node:assert/strict"
import { EldoradoAuth, EldoradoAuthError, eldoradoCredentials, tokenFromResponse, type FetchLike } from "../lib/destinations/eldorado/auth"
import { fetchSellerSpec, specSummary, specUrlsIn } from "../lib/destinations/eldorado/spec"

const CREDS = { clientId: "cid-123", clientSecret: "secret-xyz" }
const reply = (status: number, body: string) => ({ ok: status < 400, status, text: async () => body })

test("eldorado login: JSON { clientId, clientSecret } to the documented endpoint; token cached ~15 min", async () => {
  const calls: { url: string; init?: Parameters<FetchLike>[1] }[] = []
  let t = 1_000_000
  const fetcher: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa", expiresIn: 900 }))
  }
  const auth = new EldoradoAuth(CREDS, fetcher, () => t)
  assert.equal(await auth.token(), "tok-aaaaaaaaaaaa")
  assert.equal(calls[0].url, "https://www.eldorado.gg/api/authentication/seller/token")
  assert.equal(calls[0].init?.method, "POST")
  assert.deepEqual(JSON.parse(calls[0].init!.body!), { clientId: "cid-123", clientSecret: "secret-xyz" })
  t += 10 * 60_000
  await auth.token()
  assert.equal(calls.length, 1, "still valid: no new login")
  t += 5 * 60_000
  await auth.token()
  assert.equal(calls.length, 2, "renewed before the 15 minutes run out")
})

test("eldorado login: refused credentials give a clear message without the secret", async () => {
  const auth = new EldoradoAuth(CREDS, async () => reply(401, '{"code":401,"messages":["Authentication failed."],"correlationId":null}'))
  await assert.rejects(auth.token(), (e: Error) => e instanceof EldoradoAuthError && /refused the credentials/.test(e.message) && !e.message.includes("secret-xyz"))
  assert.equal(eldoradoCredentials({}), null)
  assert.deepEqual(eldoradoCredentials({ ELDORADO_CLIENT_ID: " a ", ELDORADO_CLIENT_SECRET: " b " }), { clientId: "a", clientSecret: "b" })
})

test("eldorado token response: accepts the usual shapes", () => {
  assert.equal(tokenFromResponse({ accessToken: "abcdefghijkl" })?.token, "abcdefghijkl")
  assert.equal(tokenFromResponse({ access_token: "abcdefghijkl", expires_in: 900 })?.expiresInMs, 900_000)
  assert.equal(tokenFromResponse({ data: { token: "abcdefghijkl" } })?.token, "abcdefghijkl")
  assert.equal(tokenFromResponse({ nothing: 1 }), null)
})

test("eldorado spec: found via the Swagger page's initializer; READ-ONLY (only GET); summary lists operations", async () => {
  const methods: string[] = []
  const spec = { openapi: "3.0.1", info: { title: "Seller API", version: "v1" }, paths: { "/api/v1/offers": { post: { summary: "Create offer" }, get: {} }, "/api/v1/orders/me/{orderId}": { get: {} } } }
  const fetcher: FetchLike = async (url, init) => {
    if (url.endsWith("/token")) return reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa" }))
    methods.push(init?.method || "GET")
    assert.equal(init?.headers?.authorization, "Bearer tok-aaaaaaaaaaaa")
    if (url.endsWith("/swagger/seller/index.html")) return reply(200, '<script src="./swagger-initializer.js"></script>')
    if (url.endsWith("/swagger/seller/swagger-initializer.js")) return reply(200, 'SwaggerUIBundle({ url: "/swagger/seller-v1/openapi.json" })')
    if (url.endsWith("/swagger/seller-v1/openapi.json")) return reply(200, JSON.stringify(spec))
    return reply(403, "{}")
  }
  const r = await fetchSellerSpec(new EldoradoAuth(CREDS, fetcher), fetcher)
  assert.equal(r.url, "https://www.eldorado.gg/swagger/seller-v1/openapi.json")
  assert.ok(methods.every(m => m === "GET"), "never writes")
  assert.deepEqual(specSummary(r.spec).operations, ["POST /api/v1/offers — Create offer", "GET /api/v1/offers", "GET /api/v1/orders/me/{orderId}"])
  assert.deepEqual(specUrlsIn('url: "https://evil.example.com/x.json", u2: "/a/b.json"', "https://www.eldorado.gg/swagger/seller/index.html"), ["https://www.eldorado.gg/a/b.json"], "only eldorado.gg addresses")
})

test("eldorado spec: not found -> every attempt is reported", async () => {
  const fetcher: FetchLike = async url => (url.endsWith("/token") ? reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa" })) : reply(403, "{}"))
  const r = await fetchSellerSpec(new EldoradoAuth(CREDS, fetcher), fetcher)
  assert.equal(r.spec, undefined)
  assert.ok(r.attempts.length >= 5 && r.attempts.every(a => a.status === 403))
})

test("route /api/eldorado/spec needs a session; without credentials it says what to set", async () => {
  process.env.SESSION_SECRET ||= "test-secret"
  const { GET } = await import("../app/api/eldorado/spec/route")
  assert.equal((await GET(new Request("http://localhost/api/eldorado/spec"))).status, 401)
  const { createSessionToken, SESSION_COOKIE } = await import("../lib/session")
  delete process.env.ELDORADO_CLIENT_ID
  const res = await GET(new Request("http://localhost/api/eldorado/spec", { headers: { cookie: `${SESSION_COOKIE}=${await createSessionToken()}` } }))
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /ELDORADO_CLIENT_ID/)
})

test("eldorado spec: the seller-api-docs endpoint is tried first (GET); its answer is shown; a spec there is used", async () => {
  const { DOCS_ENDPOINTS } = await import("../lib/destinations/eldorado/spec")
  const spec = { openapi: "3.0.1", info: { title: "Seller API" }, paths: { "/api/v1/offers": { post: {} } } }
  const seen: string[] = []
  const fetcher: FetchLike = async (url, init) => {
    if (url.endsWith("/token")) return reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa" }))
    seen.push(`${init?.method} ${url.replace("https://www.eldorado.gg", "")}`)
    if (url.endsWith("/api/v1/orders/me/seller-api-eligibility")) return reply(200, JSON.stringify({ isEligible: true }))
    if (url.endsWith("/api/v1/orders/me/seller-api-docs")) return reply(200, JSON.stringify({ url: "https://www.eldorado.gg/docs/seller/openapi.json" }))
    if (url.endsWith("/docs/seller/openapi.json")) return reply(200, JSON.stringify(spec))
    return reply(404, "{}")
  }
  const r = await fetchSellerSpec(new EldoradoAuth(CREDS, fetcher), fetcher)
  assert.equal(r.url, "https://www.eldorado.gg/docs/seller/openapi.json")
  assert.equal(seen[0], `GET ${DOCS_ENDPOINTS[0]}`)
  assert.ok(seen.every(x => x.startsWith("GET ")))
  assert.match(r.attempts[0].note!, /isEligible/)
})

test("eldorado offer body: fields from the API description; delivery never faster; limits; same rounded USD price", async () => {
  const { buildAccountOffer, eldoradoDeliveryTime, fitTitle } = await import("../lib/destinations/eldorado/offer")
  assert.equal(eldoradoDeliveryTime(1, "hours"), "Hour1")
  assert.equal(eldoradoDeliveryTime(4, "hours"), "Hour5", "rounded UP to the next Eldorado option")
  assert.equal(eldoradoDeliveryTime(2, "days"), "Day2")
  assert.equal(eldoradoDeliveryTime(200, "days"), null)
  assert.ok(fitTitle("word ".repeat(60)).length <= 160)
  const imgs = Array.from({ length: 8 }, (_, i) => `https://i.postimg.cc/x/${i}.png`)
  const r = buildAccountOffer({
    title: "Fortnite account 200 skins", description: "Line one.\nLine two.", images: [...imgs, "http://insecure/x.png"], seller: "M",
    link: "https://funpay.com/en/lots/offer?id=82035328", price: 323.4, deliveryDuration: 3, deliveryUnit: "hours",
    game: { gameId: "16", tradeEnvironmentId: "16-1", attributeIds: ["a-1"] },
  })
  assert.ok(r.ok)
  if (!r.ok) return
  const d = (r.body as any).details
  assert.equal(r.price, 325)
  assert.deepEqual(d.pricing, { quantity: 1, minQuantity: 1, pricePerUnit: { amount: 325, currency: "USD" } })
  assert.equal(d.guaranteedDeliveryTime, "Hour3")
  assert.equal(d.offerImages.length, 5)
  assert.equal(d.mainOfferImage.originalSizeImage, imgs[0])
  assert.match(d.description, /Line two\.\n\n#M-82035328$/)
  assert.deepEqual((r.body as any).augmentedGame, { gameId: "16", category: "Account", tradeEnvironmentId: "16-1", offerAttributes: [{ id: "a-1" }] })
  assert.equal((r.body as any).accountDeliveryDetails, undefined, "manual delivery: no account data is ever sent")
  assert.ok(r.warnings.some(w => /3 image/.test(w)))
  const long = buildAccountOffer({ title: "t", description: "A sentence. ".repeat(300), images: imgs, seller: "M", link: "x/12345678", price: 10, deliveryDuration: 1, deliveryUnit: "days", game: { gameId: "1" } })
  assert.ok(long.ok && (long.body as any).details.description.length <= 2000 && long.warnings.some(w => /description/.test(w)))
  assert.equal(buildAccountOffer({ title: "t", description: "", images: [], seller: "M", link: "x", price: 10, deliveryDuration: 1, deliveryUnit: "days", game: { gameId: "1" } }).ok, false)
})

test("eldorado explore: GET only; offers summarised; route needs a session", async () => {
  const { explore } = await import("../lib/destinations/eldorado/explore")
  const methods: string[] = []
  const fetcher: FetchLike = async (url, init) => {
    if (url.endsWith("/token")) return reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa" }))
    methods.push(`${init?.method} ${url}`)
    return reply(200, JSON.stringify({ results: [{ offer: { id: "o1", gameId: "16", offerTitle: "T", offerAttributeIdValues: [{ id: "v1", attributeId: "a1", name: "Platform", value: "PC" }], mainOfferImage: { largeImage: "https://cdn/x.jpg" } } }] }))
  }
  const r = await explore(new EldoradoAuth(CREDS, fetcher), fetcher, "public-offers", new URLSearchParams("gameId=16"))
  assert.ok(methods.every(m => m.startsWith("GET ")))
  assert.match(methods[0], /account-management\/offers\?.*gameId=16/)
  assert.deepEqual(r.offers[0].attributes, ["Platform = PC [id v1, attr a1]"])
  const { GET } = await import("../app/api/eldorado/explore/route")
  assert.equal((await GET(new Request("http://localhost/api/eldorado/explore?what=my-offers"))).status, 401)
})

test("eldorado client: create is ALWAYS followed by a pause (testing phase); swagger header only on a retry", async () => {
  const { EldoradoClient } = await import("../lib/destinations/eldorado/client")
  const calls: string[] = []
  let first = true
  const fetcher: FetchLike = async (url, init) => {
    if (url.endsWith("/token")) return reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa" }))
    calls.push(`${init?.method} ${url.replace("https://www.eldorado.gg", "")}${init?.headers?.swagger ? " +swagger" : ""}`)
    if (init?.method === "POST" && first) {
      first = false
      return reply(400, '{"messages":["The swagger header is required"]}')
    }
    if (init?.method === "POST") return reply(201, JSON.stringify({ id: "11111111-2222-3333-4444-555555555555" }))
    return reply(200, "")
  }
  const c = new EldoradoClient(new EldoradoAuth(CREDS, fetcher), fetcher)
  const r = await c.createPaused({ details: {} })
  assert.equal(r.id, "11111111-2222-3333-4444-555555555555")
  assert.deepEqual(calls, [
    "POST /api/v1/account-management/me/offers",
    "POST /api/v1/account-management/me/offers +swagger",
    "PUT /api/v1/account-management/me/offers/11111111-2222-3333-4444-555555555555/pause",
  ])
  assert.ok(r.paused?.ok)
  const failed = await new EldoradoClient(new EldoradoAuth(CREDS, fetcher), async u => (u.endsWith("/token") ? reply(200, JSON.stringify({ accessToken: "tok-aaaaaaaaaaaa" })) : reply(400, '{"messages":["Title is required"]}'))).createPaused({})
  assert.equal(failed.id, undefined)
  assert.deepEqual(failed.created.messages, ["Title is required"])
})

test("eldorado: images already on Eldorado (file names) can be reused; details summary shows field + value ids", async () => {
  const { buildAccountOffer } = await import("../lib/destinations/eldorado/offer")
  const { offerSummary } = await import("../lib/destinations/eldorado/explore")
  const im = { smallImage: "u_Offer_1Small.png", largeImage: "u_Offer_1Large.png", originalSizeImage: "u_Offer_1Original.png" }
  const r = buildAccountOffer({ title: "t", description: "d", images: [], imageObjects: [im], seller: "M", link: "x/12345678", price: 5, deliveryDuration: 1, deliveryUnit: "days", game: { gameId: "73", rawAttributes: [{ id: "level-05" }] } })
  assert.ok(r.ok && (r.body as any).details.mainOfferImage === im && (r.body as any).augmentedGame.offerAttributes[0].id === "level-05")
  const s = offerSummary({ attributes: [{ id: "raid-shadow-legends-level", name: "Level", type: "Select", values: [{ id: "level-05", name: "0-5" }] }, { id: "raid-level-numeric", name: "Level", type: "Numeric", value: 1 }] })
  assert.deepEqual(s.details, ["Level = 0-5 [value id level-05] (list, field id raid-shadow-legends-level)", "Level = 1 (number, field id raid-level-numeric)"])
  for (const p of ["../app/api/eldorado/pause/route", "../app/api/eldorado/test-offer/route"]) {
    const { POST } = await import(p)
    assert.equal((await POST(new Request("http://localhost/x", { method: "POST", body: "{}" }))).status, 401)
  }
})
