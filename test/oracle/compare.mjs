// Uji piksel dari baris perintah, untuk saat server MCP yang berjalan belum punya pen_figma_compare.
// PNG Figma diekspor dulu dengan pen_figma_check (outDir, scale 2); berkasnya bernama <idFigma>.png.
//   node test/oracle/compare.mjs <folder PNG Figma> <idPen>=<idFigma> ...
// Acuan dan batas dibaca dari test/fixtures/pen-oracles (manifest.json). Gambar selisih ditulis ke
// test/fixtures/pen-oracles/hasil/.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePng, encodePng, comparePixels } from '../../server/lib/pixels.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(here, '..', 'fixtures', 'pen-oracles')
const [figDir, ...pairs] = process.argv.slice(2)
if (!figDir || !pairs.length) {
  console.error('Pakai: node test/oracle/compare.mjs <folder PNG Figma> <idPen>=<idFigma> ...')
  process.exit(2)
}
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
const limits = new Map(manifest.targets.map((t) => [t.penNodeId, t]))
const out = path.join(dir, 'hasil')
fs.mkdirSync(out, { recursive: true })
let failed = 0
for (const pair of pairs) {
  const [pen, fig] = pair.split('=')
  const t = limits.get(pen) ?? {}
  const limit = t.maxDifferentPercent ?? 1
  const figFile = path.join(figDir, fig.replace(/[:;]/g, '_') + '.png')
  const r = comparePixels(decodePng(fs.readFileSync(path.join(dir, pen + '.png'))), decodePng(fs.readFileSync(figFile)), { threshold: manifest.threshold ?? 24 })
  fs.writeFileSync(path.join(out, pen + '.selisih.png'), encodePng(r.diff))
  fs.copyFileSync(figFile, path.join(out, pen + '.figma.png'))
  const pass = r.differentPercent <= limit
  if (!pass) failed++
  const box = r.box ? ` area ${r.box.x},${r.box.y} ${r.box.width}x${r.box.height}` : ''
  console.log(`${pass ? 'lulus' : 'GAGAL'}  ${pen}  ${String(r.differentPercent).padStart(6)}% beda (batas ${limit}%)  rata ${r.meanDelta}${r.sizeMatch ? '' : '  UKURAN BEDA'}${box}  ${t.name ?? ''}`)
}
console.log(`${pairs.length - failed} lulus, ${failed} gagal`)
process.exit(failed ? 1 : 0)
