// Uji piksel: membaca dan menulis PNG tanpa pustaka luar, lalu membandingkan dua gambar piksel demi piksel.
// Acuannya ekspor PNG dari pen.dev sendiri; yang diuji ekspor PNG node hasil impor di Figma, pada skala yang sama.
import zlib from 'node:zlib'

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** PNG → { width, height, data } dengan data RGBA 8 bit per kanal. Hanya PNG tanpa interlace. */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('bukan berkas PNG')
  let pos = 8
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0
  let palette = null, trns = null
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const body = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4)
      depth = body[8]; colorType = body[9]; interlace = body[12]
    } else if (type === 'PLTE') palette = body
    else if (type === 'tRNS') trns = body
    else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (interlace) throw new Error('PNG ber-interlace belum didukung')
  if (depth !== 8 && !(colorType === 3 && depth <= 8)) throw new Error('PNG ' + depth + ' bit belum didukung')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
  if (!channels) throw new Error('jenis warna PNG ' + colorType + ' tidak dikenal')
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const bitsPerPixel = channels * depth
  const stride = Math.ceil((width * bitsPerPixel) / 8)
  const bpp = Math.max(1, bitsPerPixel >> 3)
  const lines = Buffer.alloc(stride * height)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const line = lines.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let v = src[x]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      line[x] = v & 255
    }
    prev = line
  }
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const line = lines.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (colorType === 6) line.copy(data, o, x * 4, x * 4 + 4)
      else if (colorType === 2) { data[o] = line[x * 3]; data[o + 1] = line[x * 3 + 1]; data[o + 2] = line[x * 3 + 2]; data[o + 3] = 255 }
      else if (colorType === 0) { data[o] = data[o + 1] = data[o + 2] = line[x]; data[o + 3] = 255 }
      else if (colorType === 4) { data[o] = data[o + 1] = data[o + 2] = line[x * 2]; data[o + 3] = line[x * 2 + 1] }
      else {
        const bit = x * depth
        const idx = (line[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
        data[o] = palette[idx * 3]; data[o + 1] = palette[idx * 3 + 1]; data[o + 2] = palette[idx * 3 + 2]
        data[o + 3] = trns && idx < trns.length ? trns[idx] : 255
      }
    }
  }
  return { width, height, data }
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(type, body) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, crc])
}

/** { width, height, data RGBA } → PNG. */
export function encodePng({ width, height, data }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 6
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// Piksel di atas latar putih: pen.dev dan Figma sama-sama mengekspor area kosong sebagai transparan, tapi nilai RGB
// di piksel transparan tidak berarti apa-apa, jadi keduanya digabung dengan putih dulu.
function over(d, o) {
  const a = d[o + 3] / 255
  return [d[o] * a + 255 * (1 - a), d[o + 1] * a + 255 * (1 - a), d[o + 2] * a + 255 * (1 - a)]
}

/**
 * Membandingkan dua gambar. Piksel dianggap beda kalau selisih terbesar di salah satu kanal melebihi `threshold`
 * (0-255, bawaan 24: menelan perbedaan anti-alias dan pembulatan warna). Ukuran berbeda dibandingkan di bagian yang
 * sama-sama ada; sisanya dihitung beda.
 * Hasil: persen piksel beda, rata-rata selisih, kotak area beda, dan gambar selisih (merah = beda, abu = sama).
 */
export function comparePixels(a, b, { threshold = 24 } = {}) {
  const width = Math.max(a.width, b.width), height = Math.max(a.height, b.height)
  const diff = Buffer.alloc(width * height * 4)
  let different = 0, sum = 0
  let x0 = width, y0 = height, x1 = -1, y1 = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const inA = x < a.width && y < a.height, inB = x < b.width && y < b.height
      let d = 255, gray = 255
      if (inA && inB) {
        const pa = over(a.data, (y * a.width + x) * 4), pb = over(b.data, (y * b.width + x) * 4)
        d = Math.max(Math.abs(pa[0] - pb[0]), Math.abs(pa[1] - pb[1]), Math.abs(pa[2] - pb[2]))
        gray = 255 - (255 - (pa[0] + pa[1] + pa[2]) / 3) * 0.25
      }
      sum += d
      if (d > threshold) {
        different++
        diff[o] = 230; diff[o + 1] = 30; diff[o + 2] = 30
        if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y
      } else {
        diff[o] = diff[o + 1] = diff[o + 2] = gray
      }
      diff[o + 3] = 255
    }
  }
  const total = width * height || 1
  return {
    width, height,
    sizeMatch: a.width === b.width && a.height === b.height,
    differentPercent: Math.round((different / total) * 10000) / 100,
    meanDelta: Math.round((sum / total) * 100) / 100,
    box: x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 },
    diff: { width, height, data: diff },
  }
}
