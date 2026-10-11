// Menggabungkan builder.js + src/main.js menjadi code.js (berkas yang dimuat Figma).
// Jalankan sesudah mengubah salah satunya: node plugin/build.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const builder = fs.readFileSync(path.join(dir, 'builder.js'), 'utf8')
const main = fs.readFileSync(path.join(dir, 'src', 'main.js'), 'utf8')
const out = '// BERKAS HASIL GABUNGAN. Edit builder.js atau src/main.js, lalu jalankan: node plugin/build.mjs\n' + builder + '\n' + main
fs.writeFileSync(path.join(dir, 'code.js'), out)
console.log('code.js ditulis (' + out.length + ' karakter)')
