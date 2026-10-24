// Uji pembanding piksel: PNG bolak-balik, selisih warna, selisih ukuran, dan PNG buatan peramban lain (RGB, palet).
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { decodePng, encodePng, comparePixels } from '../server/lib/pixels.mjs'

const img = (w, h, f) => {
  const data = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4)
  return { width: w, height: h, data }
}

test('pixels: PNG bolak-balik tanpa kehilangan', () => {
  const a = img(7, 5, (x, y) => [x * 30, y * 50, 120, x === 3 ? 0 : 255])
  const b = decodePng(encodePng(a))
  assert.equal(b.width, 7)
  assert.equal(b.height, 5)
  assert.ok(b.data.equals(a.data))
})

test('pixels: filter Paeth dan RGB tanpa alfa terbaca', () => {
  // Satu baris RGB 3 piksel, filter 4 (Paeth) di baris kedua.
  const raw = Buffer.from([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1])
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(3, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
  const crc = (b) => { let c = -1; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }
  const mk = (t, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length); h.write(t, 4); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([h.subarray(4), body]))); return Buffer.concat([h, body, c]) }
  const png = Buffer.concat([sig, mk('IHDR', ihdr), mk('IDAT', zlib.deflateSync(raw)), mk('IEND', Buffer.alloc(0))])
  const d = decodePng(png)
  assert.deepEqual([...d.data.subarray(0, 4)], [10, 20, 30, 255])
  // Paeth: piksel pertama baris kedua = atas (10,20,30) + 1.
  assert.deepEqual([...d.data.subarray(12, 16)], [11, 21, 31, 255])
})

test('pixels: selisih warna, anti-alias, dan ukuran', () => {
  const a = img(10, 10, () => [255, 255, 255, 255])
  const same = comparePixels(a, img(10, 10, () => [250, 250, 250, 255]))
  assert.equal(same.differentPercent, 0, 'selisih kecil ditelan ambang')
  const b = img(10, 10, (x, y) => (x < 5 && y < 2 ? [255, 0, 0, 255] : [255, 255, 255, 255]))
  const r = comparePixels(a, b)
  assert.equal(r.differentPercent, 10)
  assert.deepEqual(r.box, { x: 0, y: 0, width: 5, height: 2 })
  // Transparan dibaca sebagai putih: transparan dan putih penuh dianggap sama.
  assert.equal(comparePixels(a, img(10, 10, () => [0, 0, 0, 0])).differentPercent, 0)
  const wide = comparePixels(a, img(12, 10, () => [255, 255, 255, 255]))
  assert.equal(wide.sizeMatch, false)
  assert.ok(wide.differentPercent > 16 && wide.differentPercent < 17)
})
