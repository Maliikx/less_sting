import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { google } from "googleapis"
import { makeSheetsRetryConfig, sheetsShouldRetry } from "../lib/sheetsRetry"

test("sheets retry rule: 429 always (nothing was written), 5xx / no answer only for reads, never past the last wait", () => {
  const e = (status: number | undefined, method: string, attempt = 0) => ({ response: status ? { status } : undefined, config: { method, retryConfig: { currentRetryAttempt: attempt } } })
  assert.equal(sheetsShouldRetry(e(429, "GET")), true)
  assert.equal(sheetsShouldRetry(e(429, "POST")), true, "append/batchUpdate refused by the quota: safe to resend")
  assert.equal(sheetsShouldRetry(e(503, "GET")), true)
  assert.equal(sheetsShouldRetry(e(503, "POST")), false, "a write that may have landed is never sent twice")
  assert.equal(sheetsShouldRetry(e(undefined, "POST")), false)
  assert.equal(sheetsShouldRetry(e(400, "GET")), false)
  assert.equal(sheetsShouldRetry(e(429, "GET", 4)), false, "gives up after the last wait")
})

test("the real googleapis sheets client waits out a 429 quota error and then succeeds", async () => {
  let calls = 0
  const server = createServer((req, res) => {
    calls++
    if (calls === 1) {
      res.writeHead(429, { "content-type": "application/json" })
      return res.end(JSON.stringify({ error: { code: 429, message: "Quota exceeded for quota metric 'Read requests'" } }))
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ range: "A1:B1", values: [["a", "b"]] }))
  })
  await new Promise<void>(r => server.listen(0, r))
  const port = (server.address() as { port: number }).port
  try {
    const sheets = google.sheets({ version: "v4", auth: "test-key", rootUrl: `http://127.0.0.1:${port}/`, retryConfig: makeSheetsRetryConfig([10, 10]) } as Parameters<typeof google.sheets>[0])
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: "x", range: "A1:B1" })
    assert.deepEqual(r.data.values, [["a", "b"]])
    assert.equal(calls, 2)
  } finally {
    server.close()
  }
})
