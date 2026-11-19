// Menggabungkan builder.js + render.js + src/main.js menjadi code.js (berkas yang dimuat Figma).
// Jalankan sesudah mengubah salah satunya: node plugin/build.mjs
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const builder = fs.readFileSync(path.join(dir, 'builder.js'), 'utf8')
const main = fs.readFileSync(path.join(dir, 'src', 'main.js'), 'utf8')
const render = fs.readFileSync(path.join(dir, 'render.js'), 'utf8')
// Sidik isi, supaya server bisa tahu kalau plugin yang sedang terbuka di Figma masih memuat kode lama.
const build = crypto.createHash('sha1').update(builder + '\n' + render + '\n' + main).digest('hex').slice(0, 8)
const out =
  '// BERKAS HASIL GABUNGAN. Edit builder.js atau src/main.js, lalu jalankan: node plugin/build.mjs\n' +
  "var PEN_BUILD = '" + build + "'\n" +
  builder + '\n' + render + '\n' + main
fs.writeFileSync(path.join(dir, 'code.js'), out)
console.log('code.js ditulis (' + out.length + ' karakter, build ' + build + ')')
