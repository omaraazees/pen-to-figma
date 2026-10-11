// Mengambil SVG ikon library pen.dev dan membaca file gambar lokal.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const CACHE_DIR = path.join(os.homedir(), '.cache', 'pen-to-figma', 'icons')

const kebab = (s) => s.trim().replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[\s_]+/g, '-').toLowerCase()
const snake = (s) => s.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase()

/** URL kandidat untuk satu ikon. Dicoba berurutan sampai ada yang berhasil. */
export function iconUrls(library, icon, weight) {
  const lib = String(library).toLowerCase()
  const w = Number(weight) || 400
  if (lib === 'lucide') {
    return [`https://unpkg.com/lucide-static@0.460.0/icons/${kebab(icon)}.svg`]
  }
  if (lib === 'feather') {
    return [`https://unpkg.com/feather-icons@4.29.2/dist/icons/${kebab(icon)}.svg`]
  }
  if (lib === 'phosphor') {
    let name = kebab(icon)
    let style = null
    const m = name.match(/-(thin|light|regular|bold|fill|duotone)$/)
    if (m) { style = m[1]; name = name.slice(0, -m[0].length) }
    if (!style) style = w <= 150 ? 'thin' : w <= 350 ? 'light' : w <= 450 ? 'regular' : 'bold'
    const file = style === 'regular' ? `${name}.svg` : `${name}-${style}.svg`
    return [`https://unpkg.com/@phosphor-icons/core@2.1.1/assets/${style}/${file}`]
  }
  const ms = lib.match(/^material symbols (outlined|rounded|sharp)$/)
  if (ms) {
    const weightPkg = Math.min(700, Math.max(100, Math.round(w / 100) * 100))
    let name = snake(icon)
    let fill = false
    const f = name.match(/[_-]fill$/)
    if (f) { fill = true; name = name.slice(0, -f[0].length) }
    const base = `https://unpkg.com/@material-symbols/svg-${weightPkg}@0.27.0/${ms[1]}/${name}`
    return fill ? [`${base}-fill.svg`, `${base}.svg`] : [`${base}.svg`]
  }
  return []
}

async function fetchText(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  if (!text.includes('<svg')) throw new Error('bukan SVG')
  return text
}

/** keys: Set "library|icon|weight". Hasil: { icons: {key: svg}, failed: [key] } */
export async function fetchIcons(keys) {
  await fs.mkdir(CACHE_DIR, { recursive: true }).catch(() => {})
  const icons = {}
  const failed = []
  await Promise.all([...keys].map(async (key) => {
    const [library, icon, weight] = key.split('|')
    const cacheFile = path.join(CACHE_DIR, encodeURIComponent(key) + '.svg')
    try {
      icons[key] = await fs.readFile(cacheFile, 'utf8')
      return
    } catch {}
    for (const url of iconUrls(library, icon, weight)) {
      try {
        const svg = await fetchText(url)
        icons[key] = svg
        await fs.writeFile(cacheFile, svg).catch(() => {})
        return
      } catch {}
    }
    failed.push(key)
  }))
  return { icons, failed }
}

function sniffMime(buf, fallbackName = '') {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif'
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp'
  const head = buf.slice(0, 512).toString('utf8')
  if (head.includes('<svg') || /\.svg$/i.test(fallbackName)) return 'image/svg+xml'
  if (/ftypavif/.test(head)) return 'image/avif'
  return 'application/octet-stream'
}

/** urls: Set path absolut / http(s) / data:. Hasil: { images: {url: dataUri}, failed: [url] } */
export async function readImages(urls) {
  const images = {}
  const failed = []
  await Promise.all([...urls].map(async (url) => {
    try {
      if (url.startsWith('data:')) { images[url] = url; return }
      let buf
      if (/^https?:/.test(url)) {
        const res = await fetch(url)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        buf = Buffer.from(await res.arrayBuffer())
      } else {
        buf = await fs.readFile(url)
      }
      const mime = sniffMime(buf, url)
      images[url] = `data:${mime};base64,${buf.toString('base64')}`
    } catch {
      failed.push(url)
    }
  }))
  return { images, failed }
}
