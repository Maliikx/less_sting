import sharp from "sharp"

/**
 * One picture made of several screenshots (Eldorado's 5-picture limit, option A): a grid (2 -> 2x1, 3-4 -> 2x2, 5-9 -> 3x3)
 * of equal cells; each screenshot is shown WHOLE (letterboxed, never cropped, so no account detail is cut off) on a dark
 * background, with a thin gap. JPEG, well under Eldorado's 10 MB. Server only (sharp).
 */
export const CELL = { width: 800, height: 450, gap: 8, background: { r: 24, g: 24, b: 27 } } as const

export function gridFor(n: number): { cols: number; rows: number } {
  const cols = n <= 1 ? 1 : n <= 4 ? 2 : 3
  return { cols, rows: Math.ceil(n / cols) }
}

export async function makeCollage(pictures: Buffer[]): Promise<Buffer> {
  if (!pictures.length) throw new Error("no pictures for the collage")
  const { cols, rows } = gridFor(pictures.length)
  const { width, height, gap, background } = CELL
  const cells = await Promise.all(
    pictures.map(p => sharp(p, { failOn: "none" }).rotate().resize(width, height, { fit: "contain", background }).toBuffer())
  )
  return sharp({
    create: { width: cols * width + (cols + 1) * gap, height: rows * height + (rows + 1) * gap, channels: 3, background },
  })
    .composite(cells.map((input, i) => ({ input, left: gap + (i % cols) * (width + gap), top: gap + Math.floor(i / cols) * (height + gap) })))
    .jpeg({ quality: 85 })
    .toBuffer()
}
