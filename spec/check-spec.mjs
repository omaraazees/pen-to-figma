// Membandingkan skema TypeScript format .pen di dokumentasi resmi dengan salinan yang dipakai importer.
//   node spec/check-spec.mjs          -> keluar 0 kalau sama, 1 kalau berubah (diff ringkas dicetak)
//   node spec/check-spec.mjs --write  -> simpan skema terbaru sebagai acuan baru (lakukan SESUDAH importer diperbarui)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const URL_SPEC = 'https://docs.pencil.dev/for-developers/the-pen-format'
const dir = path.dirname(fileURLToPath(import.meta.url))
const stored = path.join(dir, 'pen-format.ts')

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, '&')

export function extractSchema(html) {
  let t = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '')
  t = t.replace(/<(br|\/p|\/h\d|\/li|\/pre|\/div|\/tr)[^>]*>/g, '\n').replace(/<[^>]+>/g, '')
  t = decode(t)
  const start = t.indexOf('/** Theme axis')
  const endMarker = t.indexOf('export interface Document')
  if (start < 0 || endMarker < 0) throw new Error('Skema tidak ditemukan di halaman dokumentasi (struktur halaman berubah?)')
  const end = t.indexOf('\n', t.indexOf('children:', endMarker))
  return t.slice(start, end < 0 ? undefined : end).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).join('\n') + '\n'
}

const res = await fetch(URL_SPEC)
if (!res.ok) { console.error(`Gagal mengambil ${URL_SPEC}: HTTP ${res.status}`); process.exit(2) }
const latest = extractSchema(await res.text())
const version = (latest.match(/version:\s*"([\d.]+)"/) || [])[1]

if (process.argv.includes('--write')) {
  fs.writeFileSync(stored, latest)
  console.log(`Skema disimpan (versi ${version}).`)
  process.exit(0)
}
const current = fs.existsSync(stored) ? fs.readFileSync(stored, 'utf8') : ''
if (current === latest) { console.log(`Skema .pen tidak berubah (versi ${version}).`); process.exit(0) }
const a = new Set(current.split('\n')), b = new Set(latest.split('\n'))
console.log(`SKEMA .pen BERUBAH (versi dokumentasi: ${version}). Baris baru/berubah:`)
for (const l of latest.split('\n')) if (!a.has(l)) console.log('+ ' + l.slice(0, 300))
console.log('Baris yang hilang:')
for (const l of current.split('\n')) if (!b.has(l)) console.log('- ' + l.slice(0, 300))
process.exit(1)
