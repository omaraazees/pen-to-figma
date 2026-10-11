// Mengecek apakah sebuah keluarga font tersedia di Figma untuk semua orang (font bawaan, font Google, font
// organisasi), bukan hanya terpasang di komputer ini. Acuan: spec/figma-fonts.json, filter Bloom yang diambil dari
// server Figma. Plugin sendiri tidak bisa membedakannya, karena aplikasi desktop ikut melihat font lokal.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SPEC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec', 'figma-fonts.json')

export function fnv(str, seed) {
  let h = seed >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff
    h = Math.imul(h, 16777619) >>> 0
    h ^= str.charCodeAt(i) >>> 8
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

let cached
export async function loadCatalog(file = SPEC) {
  if (cached && file === SPEC) return cached
  const spec = JSON.parse(await fs.readFile(file, 'utf8'))
  if (fnv(spec.b64, 2166136261) !== spec.check) throw new Error('spec/figma-fonts.json rusak (sidik tidak cocok).')
  const bits = Buffer.from(spec.b64, 'base64')
  const catalog = {
    taken: spec.diambil,
    count: spec.count,
    has(family) {
      const s = String(family).trim().toLowerCase()
      const a = fnv(s, 2166136261)
      const b = fnv(s, 3339675911) | 1
      for (let i = 0; i < spec.k; i++) {
        const idx = ((a + Math.imul(i, b)) >>> 0) % spec.m
        if (!(bits[idx >> 3] & (1 << (idx & 7)))) return false
      }
      return true
    },
  }
  if (file === SPEC) cached = catalog
  return catalog
}

const STYLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec', 'figma-font-styles.json')
let stylesCache
async function loadStyles() {
  if (stylesCache) return stylesCache
  try {
    const raw = JSON.parse(await fs.readFile(STYLES, 'utf8'))
    const families = new Map(Object.entries(raw.families ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
    stylesCache = { families, extra: new Set((raw.tambahan ?? []).map((f) => String(f).trim().toLowerCase())) }
  } catch {
    stylesCache = { families: new Map(), extra: new Set() }
  }
  return stylesCache
}

/**
 * Bobot yang dipakai desain tapi tidak ada di Figma, untuk keluarga yang daftar bobotnya diketahui.
 * uses: daftar "keluarga|bobot|italic atau normal" (bentuk norm.fonts). Hasil: [{ family, weight, italic, available }].
 */
export async function weightsNotInFigma(uses) {
  const { families } = await loadStyles()
  const out = []
  for (const u of new Set(uses)) {
    const [family, w, slant] = String(u).split('|')
    const known = families.get(String(family).trim().toLowerCase())
    if (!known) continue
    const italic = slant === 'italic'
    const list = italic ? known.italic : known.normal
    if (!list.includes(Number(w))) out.push({ family, weight: Number(w), italic, available: list })
  }
  return out
}

/** Keluarga font yang tidak ada di Figma. Mengembalikan [] kalau acuan tidak bisa dibaca. */
export async function notInFigma(families) {
  try {
    const cat = await loadCatalog()
    const { extra } = await loadStyles()
    return [...new Set(families)].filter((f) => f && !cat.has(f) && !extra.has(String(f).trim().toLowerCase()))
  } catch {
    return []
  }
}
