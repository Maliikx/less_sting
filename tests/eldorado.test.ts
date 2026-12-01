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
