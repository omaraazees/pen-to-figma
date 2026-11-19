// Mode render: HTML hasil ekspor pen.dev (Export "html-css" dengan includeLayerIds) dirender di Chromium lokal,
// lalu posisi, ukuran, dan gaya tiap elemen diambil dari hasil render. Plugin membangun layer dari data ini,
// jadi tata letak tidak dihitung ulang (cara yang sama dengan html.to.design), gratis dan tanpa kuota.
import { execSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

let pw = null
async function playwright() {
  if (pw) return pw
  const tries = []
  try { tries.push(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright', 'index.mjs')) } catch {}
  tries.push('/opt/homebrew/lib/node_modules/playwright/index.mjs', '/usr/local/lib/node_modules/playwright/index.mjs')
  for (const p of tries) {
    try { await fs.access(p); pw = await import(pathToFileURL(p).href); return pw } catch {}
  }
  throw new Error('Playwright tidak ditemukan. Pasang sekali: npm i -g playwright && npx playwright install chromium')
}

// Ekspor pen memberi box-sizing content-box pada frame ber-stroke, sehingga lebarnya bertambah sebesar padding.
// Di kanvas pen ukurannya sudah termasuk padding, jadi diganti border-box (sama dengan pipa html.to.design lama).
function fixHtml(html) {
  return html.replace(/box-sizing:\s*content-box/g, 'box-sizing: border-box')
}

// Dijalankan di halaman. Mengembalikan pohon node untuk tiap root.
function captureInPage(rootIds) {
  const num = (v) => parseFloat(v) || 0
  const rgba = (s) => {
    const m = s && s.match(/rgba?\(([^)]+)\)/)
    if (!m) return null
    const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat)
    return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1]
  }
  // Pisahkan daftar CSS pada koma di level atas (tidak di dalam kurung).
  const splitTop = (s) => {
    const out = []; let depth = 0, cur = ''
    for (const ch of s) {
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
      cur += ch
    }
    if (cur.trim()) out.push(cur.trim())
    return out
  }
  const stopsOf = (parts) => {
    const stops = []
    for (const p of parts) {
      const m = p.match(/^(rgba?\([^)]+\))\s*([-\d.]+%)?/)
      if (!m) continue
      stops.push({ c: rgba(m[1]), pos: m[2] != null ? parseFloat(m[2]) / 100 : null })
    }
    stops.forEach((s, i) => { if (s.pos == null) s.pos = stops.length === 1 ? 0 : i / (stops.length - 1) })
    return stops
  }
  const gradient = (g, w, h) => {
    let m = g.match(/^linear-gradient\((.*)\)$/s)
    if (m) {
      const parts = splitTop(m[1])
      let angle = 180
      if (/deg$/.test(parts[0])) angle = parseFloat(parts.shift())
      else if (/^to /.test(parts[0])) {
        const d = parts.shift()
        angle = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270 }[d] ?? 180
      }
      const a = angle * Math.PI / 180
      const L = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))
      const dx = Math.sin(a) * L / 2, dy = -Math.cos(a) * L / 2
      return { type: 'linear', p0: [(w / 2 - dx) / w, (h / 2 - dy) / h], p1: [(w / 2 + dx) / w, (h / 2 + dy) / h], stops: stopsOf(parts) }
    }
    m = g.match(/^radial-gradient\((.*)\)$/s)
    if (m) {
      const parts = splitTop(m[1])
      let cx = 0.5, cy = 0.5, rx = Math.SQRT1_2, ry = Math.SQRT1_2
      if (!/^rgba?\(/.test(parts[0])) {
        const shape = parts.shift()
        const at = shape.match(/at\s+([-\d.]+)%\s+([-\d.]+)%/)
        if (at) { cx = parseFloat(at[1]) / 100; cy = parseFloat(at[2]) / 100 }
        const px = shape.match(/^(?:ellipse\s+)?([-\d.]+)px\s+([-\d.]+)px/)
        const pc = shape.match(/^(?:ellipse\s+)?([-\d.]+)%\s+([-\d.]+)%\s+at/)
        if (px) { rx = parseFloat(px[1]) / w; ry = parseFloat(px[2]) / h }
        else if (pc) { rx = parseFloat(pc[1]) / 100; ry = parseFloat(pc[2]) / 100 }
        else if (/closest-side/.test(shape)) { rx = Math.min(cx, 1 - cx); ry = Math.min(cy, 1 - cy) }
        else if (/circle/.test(shape)) { const r = Math.hypot(Math.max(cx, 1 - cx) * w, Math.max(cy, 1 - cy) * h); rx = r / w; ry = r / h }
        else { rx = Math.max(cx, 1 - cx) * Math.SQRT2; ry = Math.max(cy, 1 - cy) * Math.SQRT2 }
      }
      return { type: 'radial', c: [cx, cy], r: [rx, ry], stops: stopsOf(parts) }
    }
    m = g.match(/^conic-gradient\((.*)\)$/s)
    if (m) {
      const parts = splitTop(m[1])
      let from = 0
      if (!/^rgba?\(/.test(parts[0])) { const f = parts.shift().match(/from\s+([-\d.]+)deg/); if (f) from = parseFloat(f[1]) }
      return { type: 'angular', from, stops: stopsOf(parts) }
    }
    m = g.match(/^url\("?(.*?)"?\)$/)
    if (m) return { type: 'image', src: m[1] }
    return null
  }
  const shadows = (cs) => {
    const out = []
    const box = cs.boxShadow
    if (box && box !== 'none') {
      for (const s of splitTop(box)) {
        const col = s.match(/rgba?\([^)]+\)/)
        const rest = s.replace(/rgba?\([^)]+\)/, '').trim()
        const inset = /inset/.test(rest)
        const n = rest.replace('inset', '').trim().split(/\s+/).map(num)
        out.push({ inset, x: n[0] || 0, y: n[1] || 0, blur: n[2] || 0, spread: n[3] || 0, c: rgba(col && col[0]) })
      }
    }
    const filt = cs.filter
    if (filt && filt !== 'none') {
      const re = /drop-shadow\((rgba?\([^)]+\))\s+([-\d.]+)px\s+([-\d.]+)px\s+([-\d.]+)px\)/g
      let m
      // filter drop-shadow memakai deviasi standar, sedangkan blur Figma setara blur box-shadow (2x).
      while ((m = re.exec(filt))) out.push({ inset: false, x: num(m[2]), y: num(m[3]), blur: num(m[4]) * 2, spread: 0, c: rgba(m[1]) })
    }
    return out
  }
  const blurOf = (cs) => {
    const out = {}
    const b = cs.filter && cs.filter.match(/blur\(([-\d.]+)px\)/)
    if (b) out.layer = num(b[1]) * 2
    const bb = cs.backdropFilter && cs.backdropFilter.match(/blur\(([-\d.]+)px\)/)
    if (bb) out.backdrop = num(bb[1]) * 2
    return out
  }

  // Isi tiap baris persis seperti dipatah Chrome, supaya Figma bisa diatur memakai patahan yang sama.
  const textLines = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    const lines = []
    let top = null, cur = ''
    for (let tn = walker.nextNode(); tn; tn = walker.nextNode()) {
      const str = tn.textContent
      for (let i = 0; i < str.length; i++) {
        range.setStart(tn, i); range.setEnd(tn, i + 1)
        const rects = range.getClientRects()
        if (!rects.length) continue
        const t = rects[0].top
        if (top === null || Math.abs(t - top) > 2) {
          if (top !== null) lines.push(cur)
          top = t; cur = ''
        }
        cur += str[i]
      }
    }
    if (top !== null) lines.push(cur)
    return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  }

  function visit(el, parentRect) {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden') return null
    const r = el.getBoundingClientRect()
    const bw0 = r.width, bh0 = r.height
    const node = {
      id: el.getAttribute('data-pencil-id') || null,
      name: el.getAttribute('data-pencil-name') || el.tagName.toLowerCase(),
      x: r.left - parentRect.left, y: r.top - parentRect.top, w: r.width, h: r.height,
    }
    const tf = transforms.get(el)
    if (tf) { node.matrix = tf.m; node.origin = tf.o }
    const op = num(cs.opacity)
    if (op < 1) node.opacity = op
    const tag = el.tagName.toLowerCase()

    if (tag === 'svg') {
      node.t = 'svg'
      const clone = el.cloneNode(true)
      const color = cs.color
      clone.setAttribute('width', r.width); clone.setAttribute('height', r.height)
      let svg = clone.outerHTML.replace(/currentColor/g, color)
      node.svg = svg
      const sh = shadows(cs); if (sh.length) node.shadows = sh
      return node
    }

    if (tag === 'img') {
      node.t = 'frame'
      node.fills = [{ type: 'image', src: el.currentSrc || el.src, fit: cs.objectFit }]
      node.radius = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(num)
      node.clip = true
      return node
    }

    const kids = [...el.children]
    const ownText = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())
    if (ownText || (kids.length && kids.every((k) => /^(span|b|strong|i|em|a|br)$/i.test(k.tagName)) && el.innerText.trim())) {
      node.t = 'text'
      node.text = el.innerText.replace(/ /g, ' ')
      node.font = { family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), weight: num(cs.fontWeight) || 400, italic: cs.fontStyle === 'italic', size: num(cs.fontSize) }
      node.lineTexts = textLines(el)
      node.lines = Math.max(1, node.lineTexts.length)
      node.lineHeight = cs.lineHeight === 'normal' ? null : num(cs.lineHeight)
      // Tinggi baris terukur dari hasil render: lebih tepat daripada "normal" yang bergantung metrik font.
      node.lineHeightMeasured = r.height / node.lines
      node.letterSpacing = cs.letterSpacing === 'normal' ? 0 : num(cs.letterSpacing)
      node.align = cs.textAlign === 'start' ? 'left' : cs.textAlign === 'end' ? 'right' : cs.textAlign
      node.wrap = !/nowrap|pre$/.test(cs.whiteSpace)
      node.color = rgba(cs.color)
      // Teks bergradien: warna teks transparan, gradien latar dipotong ke bentuk huruf.
      if (/text/.test(cs.webkitBackgroundClip || cs.backgroundClip || '') && cs.backgroundImage !== 'none') {
        node.textFills = splitTop(cs.backgroundImage).reverse().map((g) => gradient(g, r.width, r.height)).filter((f) => f && f.type !== 'image')
      }
      node.underline = /underline/.test(cs.textDecorationLine)
      node.strike = /line-through/.test(cs.textDecorationLine)
      node.transform = cs.textTransform
      // Kotak elemen (latar, garis, padding) tetap jadi frame pembungkus kalau ada.
      const hasBox = rgba(cs.backgroundColor)?.[3] > 0 || num(cs.borderTopWidth) || num(cs.paddingLeft) || num(cs.paddingTop)
      if (!hasBox) return node
      const inner = { ...node, id: null, name: node.name, x: num(cs.borderLeftWidth) + num(cs.paddingLeft), y: num(cs.borderTopWidth) + num(cs.paddingTop) }
      inner.w = r.width - inner.x - num(cs.borderRightWidth) - num(cs.paddingRight)
      inner.h = r.height - inner.y - num(cs.borderBottomWidth) - num(cs.paddingBottom)
      inner.lineHeightMeasured = inner.h / inner.lines
      for (const k of ['t', 'text', 'font', 'lineTexts', 'lines', 'lineHeight', 'lineHeightMeasured', 'letterSpacing', 'align', 'wrap', 'color', 'textFills', 'matrix', 'origin', 'underline', 'strike', 'transform']) delete node[k]
      delete inner.opacity
      node.children = [inner]
    }

    node.t = 'frame'
    const fills = []
    const bg = rgba(cs.backgroundColor)
    if (bg && bg[3] > 0) fills.push({ type: 'solid', c: bg })
    if (cs.backgroundImage && cs.backgroundImage !== 'none') {
      for (const g of splitTop(cs.backgroundImage).reverse()) {
        const f = gradient(g, r.width, r.height)
        if (f) { if (f.type === 'image') f.fit = cs.backgroundSize; fills.push(f) }
      }
    }
    if (fills.length) node.fills = fills
    const rawR = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]
    // Radius persen: 50% pada kotak tidak persegi = elips (Figma tidak punya radius elips pada frame).
    if (rawR.every((v) => /%/.test(v) && parseFloat(v) >= 50) && Math.abs(bw0 - bh0) > 0.5) node.ellipse = true
    const radius = rawR.map((v) => /%/.test(v) ? parseFloat(v) / 100 * Math.min(bw0, bh0) : num(v))
    if (!node.ellipse && radius.some(Boolean)) node.radius = radius.map((v) => Math.min(v, bw0 / 2, bh0 / 2))
    const bw = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(num)
    if (bw.some(Boolean)) {
      const sides = ['Top', 'Right', 'Bottom', 'Left']
      const col = sides.map((s) => rgba(cs['border' + s + 'Color'])).find((c, i) => bw[i] > 0 && c && c[3] > 0)
      const bimg = cs.borderImageSource && cs.borderImageSource !== 'none' ? gradient(cs.borderImageSource, bw0, bh0) : null
      if (bimg && bimg.type !== 'image') node.border = { w: bw, c: [0, 0, 0, 1], grad: bimg, dashed: false }
      else if (col) node.border = { w: bw, c: col, dashed: /dash|dot/.test(cs.borderTopStyle + cs.borderBottomStyle) }
    }
    const ow = num(cs.outlineWidth)
    if (ow > 0 && cs.outlineStyle !== 'none') node.outline = { w: ow, c: rgba(cs.outlineColor), offset: num(cs.outlineOffset), dashed: /dash|dot/.test(cs.outlineStyle) }
    const sh = shadows(cs); if (sh.length) node.shadows = sh
    const bl = blurOf(cs); if (bl.layer || bl.backdrop) node.blur = bl
    if (/hidden|clip/.test(cs.overflowX + cs.overflowY)) node.clip = true
    if (!node.children) {
      node.children = []
      for (const k of kids) {
        const c = visit(k, r)
        if (c) node.children.push(c)
      }
    }
    return node
  }

  // Transform tidak mengubah tata letak. Semua transform dilepas dulu supaya kotak terukur tanpa rotasi atau skala,
  // lalu matriksnya diterapkan lagi di Figma.
  const transforms = new Map()
  for (const el of document.querySelectorAll('body *')) {
    const t = getComputedStyle(el).transform
    if (!t || t === 'none') continue
    const m = t.match(/matrix\(([^)]+)\)/)
    if (!m) continue
    const v = m[1].split(',').map(parseFloat)
    const o = getComputedStyle(el).transformOrigin.split(' ').map(parseFloat)
    transforms.set(el, { m: v, o: [o[0] || 0, o[1] || 0] })
  }
  for (const el of transforms.keys()) el.style.setProperty('transform', 'none', 'important')

  const out = []
  for (const id of rootIds) {
    const el = document.querySelector(`[data-pencil-id="${id}"]`)
    if (!el) { out.push({ id, missing: true }); continue }
    const r = el.getBoundingClientRect()
    const n = visit(el, { left: r.left, top: r.top })
    n.x = 0; n.y = 0
    out.push(n)
  }
  return out
}

/**
 * Render HTML lalu ambil pohon node.
 * @param {string} htmlFile
 * @param {{ nodeIds?: string[] }} opts nodeIds kosong = semua elemen ber-data-pencil-id di tingkat atas body
 */
export async function captureHtml(htmlFile, opts = {}) {
  const abs = path.resolve(htmlFile)
  const raw = await fs.readFile(abs, 'utf8')
  const tmp = path.join(path.dirname(abs), '.render-' + path.basename(abs))
  let html = fixHtml(raw)
  // Aset dirujuk relatif ke folder file .pen; base mengarahkannya ke sana walau HTML ada di folder lain.
  if (opts.assetDir) html = html.replace(/<head>/i, `<head><base href="${pathToFileURL(path.resolve(opts.assetDir)).href}/">`)
  await fs.writeFile(tmp, html)
  const { chromium } = await playwright()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 8000, height: 1200 }, deviceScaleFactor: 1 })
    await page.goto(pathToFileURL(tmp).href, { waitUntil: 'load', timeout: 180000 })
    await page.evaluate(() => document.fonts.ready)
    // Root di body dirender sesuai lebarnya sendiri; viewport lebar supaya tidak ada yang menyempit.
    const ids = opts.nodeIds?.length ? opts.nodeIds : await page.evaluate(() =>
      [...document.body.children].filter((e) => e.hasAttribute('data-pencil-id')).map((e) => e.getAttribute('data-pencil-id')))
    await page.evaluate(() => { for (const e of document.body.children) e.style.flexShrink = '0' })
    const roots = await page.evaluate(captureInPage, ids)
    const fontsMissing = await page.evaluate(() => {
      const fams = new Set()
      document.querySelectorAll('*').forEach((e) => fams.add(getComputedStyle(e).fontFamily.split(',')[0].replace(/["']/g, '').trim()))
      return [...fams].filter((f) => f && !document.fonts.check(`16px "${f}"`))
    })
    return { roots, fontsMissing, dir: opts.assetDir ? path.resolve(opts.assetDir) : path.dirname(abs) }
  } finally {
    await browser.close()
    await fs.rm(tmp, { force: true })
  }
}

// Gambar lokal dibaca ke byte supaya plugin bisa membuat image paint.
export async function loadImages(roots, dir) {
  const images = {}
  const walk = async (n) => {
    for (const f of n.fills ?? []) {
      if (f.type !== 'image' || !f.src || images[f.src]) continue
      try {
        const u = new URL(f.src, pathToFileURL(dir + '/'))
        let buf
        if (u.protocol === 'file:') buf = await fs.readFile(decodeURIComponent(u.pathname))
        else if (u.protocol === 'data:') buf = Buffer.from(f.src.split(',')[1], 'base64')
        else buf = Buffer.from(await (await fetch(u)).arrayBuffer())
        images[f.src] = [...buf]
      } catch { images[f.src] = null }
    }
    for (const c of n.children ?? []) await walk(c)
  }
  for (const r of roots) await walk(r)
  return images
}
