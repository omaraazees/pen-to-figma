// Metrik vertikal font (ascent dan descent per em), untuk menyamakan letak baseline teks dengan pen.dev.
// Diambil dari berkas font Google Fonts (tabel hhea) dan disimpan di cache. Font yang tidak ada di Google Fonts
// tidak punya metrik, dan teksnya dibangun tanpa koreksi.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const CACHE = path.join(os.homedir(), '.cache', 'pen-to-figma', 'font-metrics.json')

/** Ascent dan descent (positif) per em dari berkas TrueType/OpenType. */
export function readMetrics(buf) {
  const n = buf.readUInt16BE(4)
  const t = {}
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16
    t[buf.toString('ascii', o, o + 4)] = buf.readUInt32BE(o + 8)
  }
  if (t.head === undefined || t.hhea === undefined) throw new Error('tabel head atau hhea tidak ada')
  const upem = buf.readUInt16BE(t.head + 18)
  return { ascent: buf.readInt16BE(t.hhea + 4) / upem, descent: -buf.readInt16BE(t.hhea + 6) / upem }
}

let memo = null
async function loadCache() {
  if (memo) return memo
  try { memo = JSON.parse(await fs.readFile(CACHE, 'utf8')) } catch { memo = {} }
  return memo
}

/** families: iterable nama keluarga. Hasil: { keluarga: { ascent, descent } } untuk yang ditemukan. */
export async function fontMetrics(families) {
  const cache = await loadCache()
  const out = {}
  let changed = false
  await Promise.all([...new Set(families)].map(async (fam) => {
    const key = String(fam).trim().toLowerCase()
    if (key in cache) { if (cache[key]) out[fam] = cache[key]; return }
    try {
      const css = await (await fetch('https://fonts.googleapis.com/css2?family=' + encodeURIComponent(fam).replace(/%20/g, '+'))).text()
      const url = (css.match(/url\((https:[^)]+\.ttf)\)/) || [])[1]
      if (!url) { cache[key] = null; changed = true; return }
      const buf = Buffer.from(await (await fetch(url)).arrayBuffer())
      cache[key] = readMetrics(buf)
      out[fam] = cache[key]
      changed = true
    } catch { /* jaringan gagal: tidak dicatat, dicoba lagi lain kali */ }
  }))
  if (changed) {
    await fs.mkdir(path.dirname(CACHE), { recursive: true }).catch(() => {})
    await fs.writeFile(CACHE, JSON.stringify(cache, null, 1)).catch(() => {})
  }
  return out
}

/**
 * Geser baseline (px) supaya huruf jatuh di tempat yang sama dengan pen.dev, untuk teks satu baris dengan tinggi
 * baris bawaan font. Kotak teks di keduanya setinggi bulatkan(tinggi baris asli). Pen menaruh baseline di
 * bulatkan(ascent) dari atas kotak; Figma membagi sisa pembulatan kotak ke atas dan bawah, jadi baseline-nya
 * bulatkan(ascent + (kotak - tinggi asli) / 2). Hasil positif: huruf di Figma perlu turun.
 */
export function baselineShift(m, fontSize) {
  const asc = m.ascent * fontSize
  const natural = (m.ascent + m.descent) * fontSize
  const box = Math.round(natural)
  return Math.round(asc) - Math.round(asc + (box - natural) / 2)
}
