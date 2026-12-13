import test from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { makeCollage, gridFor, CELL } from "../lib/destinations/eldorado/collage"
import { eldoradoImagePlan } from "../lib/destinations/eldorado/offer"

test("eldorado image plan (option A): up to 5 as they are; more -> 4 + one collage of up to 9; the rest dropped", () => {
  const imgs = (n: number) => Array.from({ length: n }, (_, i) => `https://x/${i}.png`)
  assert.deepEqual(eldoradoImagePlan(imgs(5)), { singles: imgs(5), collage: [], dropped: 0 })
  const p = eldoradoImagePlan(imgs(10))
  assert.deepEqual([p.singles.length, p.collage.length, p.dropped], [4, 6, 0])
  assert.equal(p.collage[0], "https://x/4.png")
  const big = eldoradoImagePlan(imgs(20))
  assert.deepEqual([big.singles.length, big.collage.length, big.dropped], [4, 9, 7])
  assert.deepEqual(gridFor(2), { cols: 2, rows: 1 })
  assert.deepEqual(gridFor(4), { cols: 2, rows: 2 })
  assert.deepEqual(gridFor(7), { cols: 3, rows: 3 })
})

test("collage: one JPEG grid, every screenshot whole (letterboxed), well under 10 MB", async () => {
  const pics = await Promise.all(
    Array.from({ length: 7 }, (_, i) => sharp({ create: { width: 1280 + i * 50, height: 720 - i * 40, channels: 3, background: { r: 30 * i, g: 120, b: 200 - 20 * i } } }).png().toBuffer())
  )
  const out = await makeCollage(pics)
  const m = await sharp(out).metadata()
  assert.equal(m.format, "jpeg")
  assert.equal(m.width, 3 * CELL.width + 4 * CELL.gap)
  assert.equal(m.height, 3 * CELL.height + 4 * CELL.gap)
  assert.ok(out.length < 10 * 1024 * 1024)
  await assert.rejects(makeCollage([]))
})
