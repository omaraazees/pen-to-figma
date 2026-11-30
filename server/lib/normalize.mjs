// Membaca dokumen .pen (format 2.26, https://docs.pencil.dev/for-developers/the-pen-format) lalu
// menghasilkan pohon "datar" yang siap dibangun plugin Figma:
//   - library `imports` (alias seperti `H:`) dimuat dan id-nya diberi awalan alias
//   - instance `ref` dikembangkan jadi pohon biasa, termasuk override `descendants`
//     (ubah properti, ganti node bila ada `type`, ganti anak bila ada `children`)
//   - variabel `$nama` dan tema diselesaikan sesuai konteks tema tiap node
//   - node `enabled: false` dibuang
//   - halaman (`page`, 2.26) diratakan: anak tiap halaman jadi node level atas
//   - `variants` (2.26) dibangun sebagai frame; ref ke `variants` memilih satu varian sesuai `variant`
//   - ikon library dan gambar dikumpulkan supaya bisa diambil server
import fs from 'node:fs/promises'
import path from 'node:path'
import { ICON_SOURCE } from './assets.mjs'

const SKIP_TYPES = new Set(['note', 'prompt', 'context', 'script', 'browser'])
const MAX_REF_DEPTH = 40

// Versi format yang sudah diuji (lihat spec/pen-format.ts). Kalau dokumen lebih baru, importer memberi peringatan
// supaya importer diperbarui (jalankan spec/check-spec.mjs).
export const TESTED_VERSION = '2.26'
const KNOWN_TYPES = new Set(['frame', 'group', 'rectangle', 'ellipse', 'polygon', 'path', 'text', 'icon', 'ref',
  'note', 'prompt', 'context', 'script', 'browser', 'line', 'icon_font', 'variants'])
// Properti yang dikenal (skema 2.26 plus bentuk lama). Properti di luar daftar ini dilaporkan sebagai peringatan.
const KNOWN_PROPS = new Set([
  'id', 'type', 'name', 'context', 'reusable', 'theme', 'enabled', 'opacity', 'flipX', 'flipY', 'layoutPosition',
  'metadata', 'rotation', 'x', 'y', 'width', 'height', 'fill', 'stroke', 'strokeWidth', 'strokeLinecap',
  'strokeLinejoin', 'strokeAlignment', 'effect', 'cornerRadius', 'innerRadius', 'startAngle', 'sweepAngle',
  'polygonCount', 'fillRule', 'geometry', 'viewBox', 'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing',
  'fontStyle', 'underline', 'lineHeight', 'textAlign', 'textAlignVertical', 'strikethrough', 'href', 'content',
  'textGrowth', 'children', 'layout', 'gap', 'layoutIncludeStroke', 'padding', 'justifyContent', 'alignItems',
  'clip', 'placeholder', 'slot', 'library', 'icon', 'weight', 'scriptUri', 'inputs', 'url', 'deviceId', 'zoom',
  'scrollX', 'scrollY', 'ref', 'descendants', 'model', 'color', 'strokeDash', 'variant',
  // bentuk lama / tambahan yang tetap ditangani
  'effects', 'iconFontName', 'iconFontFamily', 'size', 'd', 'windingRule', 'textTransform', 'textDecoration',
  'alignSelf', 'wrap', 'dashPattern', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'locked', 'visible',
  'arcStart', 'arcEnd', 'sides', 'segments',
])

// Sejak 2.26 anak dokumen adalah halaman (`page`) dan layar ada di dalamnya, dengan koordinat halaman itu.
// Importer meratakannya: anak semua halaman jadi node level atas. Dokumen lama (tanpa halaman) tidak berubah.
// Hasil: [{ node, page }] dengan page = node halaman atau null.
export function topEntries(doc) {
  const out = []
  for (const n of doc?.children ?? []) {
    if (n && typeof n === 'object' && n.type === 'page') for (const c of n.children ?? []) out.push({ node: c, page: n })
    else out.push({ node: n, page: null })
  }
  return out
}
export const topNodes = (doc) => topEntries(doc).map((e) => e.node)

function versionNewer(v, base) {
  const a = String(v).split('.').map(Number), b = base.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  }
  return false
}

// ── JSON dengan komentar ─────────────────────────────────────────────────────

export function parseJsonc(text) {
  let out = ''
  let i = 0
  let inStr = false
  while (i < text.length) {
    const c = text[i]
    if (inStr) {
      out += c
      if (c === '\\') { out += text[i + 1] ?? ''; i += 2; continue }
      if (c === '"') inStr = false
      i++
      continue
    }
    if (c === '"') { inStr = true; out += c; i++; continue }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += c
    i++
  }
  // koma gantung sebelum } atau ]
  out = out.replace(/,(\s*[}\]])/g, '$1')
  return JSON.parse(out)
}

// Berkas .pen hampir selalu JSON murni: JSON.parse bawaan sekitar 30 kali lebih cepat daripada parseJsonc
// (100 ms lawan 3 detik untuk 62 MB). parseJsonc hanya dipakai kalau ada komentar atau koma sisa.
// Hasil parse disimpan per berkas selama ukuran dan waktu ubahnya sama, jadi impor berikutnya tidak membaca ulang.
const penCache = new Map()
async function readPen(file) {
  const st = await fs.stat(file)
  const key = `${st.size}:${st.mtimeMs}`
  const hit = penCache.get(file)
  if (hit && hit.key === key) return structuredClone(hit.doc)
  const text = await fs.readFile(file, 'utf8')
  let doc
  try { doc = JSON.parse(text) } catch { doc = parseJsonc(text) }
  penCache.set(file, { key, doc })
  return structuredClone(doc)
}

// ── Pemuatan dokumen dan library ─────────────────────────────────────────────

/**
 * Memuat dokumen beserta semua library yang diimpornya (rekursif).
 * Node library diberi awalan alias pada id, ref, dan kunci descendants, sama seperti
 * pen.dev menampilkannya di dokumen pemakai (contoh `H:lO1EA`, `A0IWn/H:CcrTi`).
 */
export async function loadProject(file, warnings = []) {
  const absFile = path.resolve(file)
  const doc = await readPen(absFile)
  const project = {
    file: absFile,
    doc,
    roots: [],          // { prefix, file, children }
    variables: new Map(), // nama kanonik -> definisi
    themeAxes: {},      // axis -> nilai default
    aliasPrefixes: [],  // daftar awalan library, contoh ['H:']
    warnings,
  }
  const seen = new Set()
  await addScope(project, doc, absFile, '', seen)
  return project
}

async function addScope(project, doc, file, prefix, seen) {
  const key = file + '|' + prefix
  if (seen.has(key)) return
  seen.add(key)
  const dir = path.dirname(file)

  // Tema: nilai pertama tiap axis jadi default. Dokumen utama dimuat lebih dulu, jadi menang.
  for (const [axis, values] of Object.entries(doc.themes ?? {})) {
    if (!(axis in project.themeAxes) && Array.isArray(values) && values.length) {
      project.themeAxes[axis] = values[0]
    }
  }

  const localVarNames = new Set(Object.keys(doc.variables ?? {}))
  const renameVar = (name) => (prefix && localVarNames.has(name) ? prefix + name : name)

  for (const [name, def] of Object.entries(doc.variables ?? {})) {
    const canon = renameVar(name)
    if (!project.variables.has(canon)) {
      project.variables.set(canon, prefix ? rewriteVars(def, renameVar) : def)
    }
  }

  const entries = topEntries(doc)
  const children = entries.map((e) => prepareNode(e.node, prefix, dir, renameVar))
  if (!prefix) {
    project.pages = new Map() // id node level atas -> { id, name } halaman
    entries.forEach((e, i) => { if (e.page && typeof children[i]?.id === 'string') project.pages.set(children[i].id, { id: e.page.id, name: e.page.name ?? null }) })
    project.pageIds = new Map() // id halaman -> id anak level atasnya
    for (const n of doc.children ?? []) if (n?.type === 'page') project.pageIds.set(n.id, (n.children ?? []).map((c) => c?.id).filter((id) => typeof id === 'string'))
  }
  project.roots.push({ prefix, file, children })

  for (const [alias, rel] of Object.entries(doc.imports ?? {})) {
    const libFile = path.resolve(dir, rel)
    const libPrefix = prefix + alias + ':'
    project.aliasPrefixes.push(libPrefix)
    try {
      const lib = await readPen(libFile)
      await addScope(project, lib, libFile, libPrefix, seen)
    } catch (err) {
      project.warnings.push(`Library "${alias}" (${rel}) tidak bisa dibaca: ${err.message}`)
    }
  }
}

/** Salin node, beri awalan alias, jadikan URL gambar absolut, ganti nama variabel library. */
function prepareNode(node, prefix, dir, renameVar) {
  if (!node || typeof node !== 'object') return node
  const out = {}
  for (const [k, v] of Object.entries(node)) {
    if (k === 'children') continue
    if (k === 'descendants') continue
    out[k] = rewriteVars(v, renameVar)
  }
  if (prefix && typeof node.id === 'string') out.id = prefix + node.id
  if (node.type === 'ref' && typeof node.ref === 'string') out.ref = prefix ? prefix + node.ref : node.ref
  absolutizeImages(out, dir)
  if (Array.isArray(node.children)) {
    out.children = node.children.map((c) => prepareNode(c, prefix, dir, renameVar))
  }
  if (node.descendants && typeof node.descendants === 'object') {
    out.descendants = {}
    for (const [pathKey, ov] of Object.entries(node.descendants)) {
      const newKey = prefix ? pathKey.split('/').map((s) => prefix + s).join('/') : pathKey
      out.descendants[newKey] = prepareOverride(ov, prefix, dir, renameVar)
    }
  }
  return out
}

function prepareOverride(ov, prefix, dir, renameVar) {
  if (!ov || typeof ov !== 'object') return ov
  if ('type' in ov) return prepareNode(ov, prefix, dir, renameVar)
  const out = {}
  for (const [k, v] of Object.entries(ov)) {
    if (k === 'children' && Array.isArray(v)) {
      out.children = v.map((c) => prepareNode(c, prefix, dir, renameVar))
    } else {
      out[k] = rewriteVars(v, renameVar)
    }
  }
  absolutizeImages(out, dir)
  return out
}

function rewriteVars(value, renameVar) {
  if (typeof value === 'string') {
    return value.startsWith('$') ? '$' + renameVar(value.slice(1)) : value
  }
  if (Array.isArray(value)) return value.map((v) => rewriteVars(v, renameVar))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = rewriteVars(v, renameVar)
    return out
  }
  return value
}

function absolutizeImages(node, dir) {
  for (const key of ['fill', 'stroke']) {
    const v = node[key]
    const list = Array.isArray(v) ? v : v ? [v] : []
    for (const f of list) {
      if (f && typeof f === 'object' && f.type === 'image' && typeof f.url === 'string' && !f.url.startsWith('$')) {
        if (!/^(https?:|data:|\/)/.test(f.url)) f.url = path.resolve(dir, decodeURIComponentSafe(f.url))
      }
    }
  }
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s) } catch { return s }
}

// ── Indeks node ──────────────────────────────────────────────────────────────

function buildIndex(project) {
  const byId = new Map()
  const parentTheme = new Map() // id -> gabungan tema leluhur (belum termasuk tema node itu sendiri)
  const walk = (nodes, themes) => {
    for (const n of nodes ?? []) {
      if (!n || typeof n !== 'object') continue
      if (typeof n.id === 'string' && !byId.has(n.id)) {
        byId.set(n.id, n)
        parentTheme.set(n.id, themes)
      }
      const t = n.theme && typeof n.theme === 'object' ? { ...themes, ...n.theme } : themes
      walk(n.children, t)
    }
  }
  for (const r of project.roots) walk(r.children, {})
  return { byId, parentTheme }
}

// ── Pengembangan instance (struktur) ─────────────────────────────────────────

const clone = (v) => (v === undefined ? v : structuredClone(v))

function makeExpander(project, index) {
  const { byId } = index
  const warn = (m) => project.warnings.push(m)
  let missingRefs = 0
  let missingPaths = 0

  function lookup(id) {
    if (byId.has(id)) return byId.get(id)
    // Cadangan: id tanpa awalan atau dengan awalan library mana pun
    const bare = id.includes(':') ? id.slice(id.lastIndexOf(':') + 1) : id
    if (byId.has(bare)) return byId.get(bare)
    for (const p of project.aliasPrefixes) if (byId.has(p + bare)) return byId.get(p + bare)
    return null
  }

  function expand(node, depth = 0) {
    if (!node || typeof node !== 'object') return node
    if (node.type === 'ref') return expandRef(node, depth)
    const out = { ...node }
    if (Array.isArray(node.children)) out.children = node.children.map((c) => expand(c, depth))
    return out
  }

  function expandRef(inst, depth) {
    if (depth > MAX_REF_DEPTH) {
      warn(`Rantai komponen terlalu dalam di "${inst.ref}", dihentikan.`)
      return placeholder(inst)
    }
    const comp = lookup(inst.ref)
    if (!comp) {
      missingRefs++
      return placeholder(inst)
    }
    // 2.26: ref ke node `variants` memakai satu varian, bukan seluruh kumpulan varian.
    const target = comp.type === 'variants' ? pickVariant(comp, inst) : comp
    // Komponen sendiri bisa berupa ref (komponen turunan)
    let base = expand(clone(target), depth + 1)
    delete base.reusable
    delete base.descendants
    base.__inst = true

    // Override descendants milik instance ini
    for (const [pathKey, ov] of Object.entries(inst.descendants ?? {})) {
      const hit = findPath(base, pathKey.split('/'))
      if (!hit) { missingPaths++; continue }
      if (ov && typeof ov === 'object' && 'type' in ov) {
        const repl = expand(clone(ov), depth + 1)
        if (hit.parent) hit.parent.children[hit.index] = repl
        else base = repl
        continue
      }
      for (const [k, v] of Object.entries(ov ?? {})) {
        if (k === 'children' && Array.isArray(v)) hit.node.children = v.map((c) => expand(clone(c), depth + 1))
        else hit.node[k] = clone(v)
      }
    }

    // Properti instance menimpa akar komponen. x/y dan layoutPosition komponen adalah penempatannya di kanvas
    // atau di file library asalnya, bukan milik instance. Pen tidak mewariskannya: instance tetap ikut alur auto
    // layout kecuali instance sendiri memasang layoutPosition absolute.
    delete base.x
    delete base.y
    delete base.layoutPosition
    for (const [k, v] of Object.entries(inst)) {
      if (k === 'type' || k === 'ref' || k === 'descendants' || k === 'reusable' || k === 'variant') continue
      base[k] = clone(v)
    }
    if (!inst.name && comp.name) base.name = comp.name
    else if (!inst.name && target.name) base.name = target.name
    base.__inst = true
    return base
  }

  // Varian = keturunan reusable teratas dari node `variants` (tidak masuk ke dalam varian lain). Yang dipilih:
  // varian pertama yang nilai sumbunya cocok dengan `variant` milik ref; sumbu yang tidak disebut ref memakai nilai
  // pertamanya, sumbu yang tidak disebut varian cocok dengan nilai apa pun.
  function variantsOf(node) {
    const out = []
    const walk = (n) => {
      for (const c of n.children ?? []) {
        if (!c || typeof c !== 'object') continue
        if (c.reusable) out.push(c)
        else walk(c)
      }
    }
    walk(node)
    return out
  }
  function pickVariant(set, inst) {
    const axes = set.reusable && typeof set.reusable === 'object' ? set.reusable : {}
    const want = {}
    for (const [axis, values] of Object.entries(axes)) if (Array.isArray(values) && values.length) want[axis] = values[0]
    if (inst.variant && typeof inst.variant === 'object') Object.assign(want, inst.variant)
    const list = variantsOf(set)
    const hit = list.find((v) => {
      const own = v.reusable && typeof v.reusable === 'object' ? v.reusable : {}
      return Object.entries(want).every(([axis, val]) => own[axis] === undefined || own[axis] === val)
    })
    if (hit) return hit
    if (list.length) {
      warn(`Varian ${JSON.stringify(want)} tidak ada di "${set.name ?? set.id}"; dipakai varian pertama.`)
      return list[0]
    }
    warn(`"${set.name ?? set.id}" tidak punya varian; seluruh kumpulan dipakai.`)
    return set
  }

  function findPath(root, segs) {
    let cur = { node: root, parent: null, index: -1 }
    for (const seg of segs) {
      const next = findIn(cur.node, seg) ?? findIn(cur.node, ...altIds(seg))
      if (!next) return null
      cur = next
    }
    return cur
  }

  function altIds(seg) {
    const alts = []
    if (seg.includes(':')) alts.push(seg.slice(seg.lastIndexOf(':') + 1))
    else for (const p of project.aliasPrefixes) alts.push(p + seg)
    return alts
  }

  // Cari keturunan ber-id tertentu tanpa masuk ke dalam instance bersarang
  // (instance bersarang dicapai lewat id-nya sendiri sebagai segmen path).
  function findIn(node, ...ids) {
    if (!ids.length) return null
    const want = new Set(ids)
    const stack = [{ node, depth: 0 }]
    while (stack.length) {
      const { node: cur } = stack.shift()
      const kids = cur.children ?? []
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i]
        if (!k || typeof k !== 'object') continue
        if (want.has(k.id)) return { node: k, parent: cur, index: i }
      }
      for (const k of kids) {
        if (k && typeof k === 'object' && !k.__inst) stack.push({ node: k })
      }
    }
    return null
  }

  function placeholder(inst) {
    return {
      id: inst.id,
      type: 'frame',
      layout: 'none',
      name: inst.name ?? `Komponen hilang: ${inst.ref}`,
      width: typeof inst.width === 'number' ? inst.width : 48,
      height: typeof inst.height === 'number' ? inst.height : 48,
      fill: '#FF00FF33',
      x: inst.x,
      y: inst.y,
      layoutPosition: inst.layoutPosition,
      __missing: inst.ref,
    }
  }

  return {
    expand,
    stats: () => ({ missingRefs, missingPaths }),
  }
}

// ── Variabel dan tema ────────────────────────────────────────────────────────

function makeResolver(project) {
  const vars = project.variables

  function lookupVar(name) {
    if (vars.has(name)) return vars.get(name)
    if (!name.includes(':')) {
      for (const p of project.aliasPrefixes) if (vars.has(p + name)) return vars.get(p + name)
    } else {
      const bare = name.slice(name.lastIndexOf(':') + 1)
      if (vars.has(bare)) return vars.get(bare)
    }
    return null
  }

  function themeMatches(cond, ctx) {
    if (!cond) return true
    return Object.entries(cond).every(([axis, val]) => ctx[axis] === val)
  }

  function resolveValue(v, ctx, depth = 0) {
    if (depth > 20) return v
    if (typeof v === 'string' && v.startsWith('$')) {
      const def = lookupVar(v.slice(1))
      if (!def) return v
      let val = def.value
      if (Array.isArray(val)) {
        let picked
        for (const entry of val) {
          if (entry && typeof entry === 'object' && 'value' in entry && themeMatches(entry.theme, ctx)) picked = entry.value
        }
        if (picked === undefined && val.length) picked = val[0]?.value
        val = picked
      }
      return resolveValue(val, ctx, depth + 1)
    }
    if (Array.isArray(v)) return v.map((x) => resolveValue(x, ctx, depth))
    if (v && typeof v === 'object') {
      const out = {}
      for (const [k, x] of Object.entries(v)) out[k] = resolveValue(x, ctx, depth)
      return out
    }
    return v
  }

  return { resolveValue }
}

// ── Lintasan akhir: selesaikan variabel, buang node mati, kumpulkan aset ────

function finalize(node, ctx, env, isRoot = false) {
  if (!node || typeof node !== 'object') return null
  const themeHere = node.theme ? env.resolver.resolveValue(node.theme, ctx) : null
  const tctx = themeHere ? { ...ctx, ...themeHere } : ctx

  if (node.type && !KNOWN_TYPES.has(node.type)) env.stats.unknownTypes[node.type] = (env.stats.unknownTypes[node.type] ?? 0) + 1
  const out = {}
  for (const [k, v] of Object.entries(node)) {
    if (!KNOWN_PROPS.has(k) && !k.startsWith('__')) env.stats.unknownProps[k] = (env.stats.unknownProps[k] ?? 0) + 1
    if (k === 'children' || k === 'descendants' || k === '__inst' || k === 'theme' || k === 'context' || k === 'metadata') continue
    out[k] = env.resolver.resolveValue(v, tctx)
  }
  if (out.enabled === false) { env.stats.disabled++; return null }
  delete out.enabled

  // 2.26: kumpulan varian digambar sebagai frame biasa (default frame sama: horizontal, fit_content).
  if (out.type === 'variants') out.type = 'frame'
  // `reusable` berupa objek sumbu varian (2.26) tidak berpengaruh ke tampilan. Nilai boolean dibiarkan supaya kunci
  // layer hasil impor lama tetap sama.
  if (out.reusable && typeof out.reusable === 'object') delete out.reusable
  // 2.26: strokeDash. Pembangun sudah mengenal dashPattern (nama Figma), jadi dipetakan di sini.
  if (Array.isArray(out.strokeDash)) { if (out.dashPattern === undefined) out.dashPattern = out.strokeDash; delete out.strokeDash }

  let type = out.type
  if (SKIP_TYPES.has(type)) { env.stats.skipped[type] = (env.stats.skipped[type] ?? 0) + 1; return null }

  // Format lama (≤2.9): icon_font
  if (type === 'icon_font') {
    out.type = type = 'icon'
    out.library = out.library ?? out.iconFontFamily
    out.icon = out.icon ?? out.iconFontName
    if (out.size && out.width === undefined) out.width = out.height = out.size
  }
  if (type === 'icon') {
    const key = iconKey(out)
    if (key) { out.iconKey = key; env.icons.add(key) }
  }
  if (type === 'text') {
    const family = out.fontFamily || 'Inter'
    env.fonts.add(`${family}|${normWeight(out.fontWeight)}|${out.fontStyle === 'italic' ? 'italic' : 'normal'}`)
  }
  collectImages(out, env.images)
  if (out.__missing) env.stats.missing.add(out.__missing)

  if (Array.isArray(node.children)) {
    out.children = node.children.map((c) => finalize(c, tctx, env)).filter(Boolean)
  }
  env.stats.nodes++
  if (isRoot) { delete out.x; delete out.y }
  return out
}

export function normWeight(w) {
  if (w === undefined || w === null || w === '') return 400
  if (typeof w === 'number') return w
  const s = String(w).toLowerCase().replace(/[\s_-]/g, '')
  const map = { thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, normal: 400, regular: 400, book: 400, medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900 }
  return map[s] ?? (parseInt(s, 10) || 400)
}

function collectImages(node, set) {
  for (const key of ['fill', 'stroke']) {
    const v = node[key]
    const list = Array.isArray(v) ? v : v ? [v] : []
    for (const f of list) {
      if (f && typeof f === 'object' && f.type === 'image' && typeof f.url === 'string' && f.enabled !== false) set.add(f.url)
    }
  }
}

export function iconKey(n) {
  if (!n.library || !n.icon || typeof n.icon !== 'string') return null
  const lib = String(n.library).toLowerCase()
  const src = lib === 'lucide' ? ICON_SOURCE.lucide : /^material symbols /.test(lib) ? ICON_SOURCE.material : ''
  return `${n.library}|${n.icon}|${n.weight ?? ''}` + (src ? '|' + src : '')
}

// ── API publik ───────────────────────────────────────────────────────────────

/**
 * Hasil: { roots, icons:Set, images:Set, fonts:Set, warnings, stats }
 * `nodeIds` boleh id node mana pun di dokumen (bukan hanya level atas).
 */
export async function normalize(file, nodeIds) {
  const warnings = []
  const project = await loadProject(file, warnings)
  const index = buildIndex(project)
  const expander = makeExpander(project, index)
  const env = {
    resolver: makeResolver(project),
    icons: new Set(),
    images: new Set(),
    fonts: new Set(),
    stats: { nodes: 0, disabled: 0, skipped: {}, missing: new Set(), unknownTypes: {}, unknownProps: {} },
  }
  const docVersion = project.doc.version
  if (docVersion && versionNewer(docVersion, TESTED_VERSION)) {
    warnings.push(`Format .pen versi ${docVersion} lebih baru dari yang sudah diuji importer (${TESTED_VERSION}). Hasil mungkin kurang lengkap; perbarui importer (spec/check-spec.mjs).`)
  }
  const roots = []
  const ids = []
  for (const id of nodeIds) {
    if (project.pageIds?.has(id)) ids.push(...project.pageIds.get(id))
    else ids.push(id)
  }
  const pagesUsed = new Set()
  for (const id of ids) {
    const node = index.byId.get(id)
    if (!node) { warnings.push(`Node "${id}" tidak ditemukan di ${path.basename(file)}.`); continue }
    const ctx = { ...project.themeAxes, ...env.resolver.resolveValue(index.parentTheme.get(id) ?? {}, project.themeAxes) }
    const expanded = expander.expand(clone(node))
    const fin = finalize(expanded, ctx, env, true)
    if (fin) roots.push(fin)
    const pg = project.pages?.get(id)
    if (pg) pagesUsed.add(pg.name ?? pg.id)
  }
  if (pagesUsed.size > 1) warnings.push(`Node yang diimpor berasal dari ${pagesUsed.size} halaman (${[...pagesUsed].join(', ')}). Semuanya masuk ke halaman Figma yang sedang terbuka dengan koordinat halaman masing-masing, jadi bisa bertumpuk; impor per halaman kalau perlu.`)
  const { missingRefs, missingPaths } = expander.stats()
  if (missingRefs) warnings.push(`${missingRefs} instance merujuk komponen yang tidak ditemukan (ditandai kotak magenta): ${[...env.stats.missing].slice(0, 10).join(', ')}`)
  if (missingPaths) warnings.push(`${missingPaths} override descendants tidak menemukan targetnya (diabaikan).`)
  const skipped = Object.entries(env.stats.skipped).map(([t, n]) => `${n} ${t}`).join(', ')
  if (skipped) warnings.push(`Dilewati (tidak ada padanan di Figma): ${skipped}.`)
  const fmt = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => `${k} (${n}x)`).join(', ')
  if (Object.keys(env.stats.unknownTypes).length) warnings.push(`Tipe node baru yang belum dikenal importer: ${fmt(env.stats.unknownTypes)}. Importer perlu diperbarui.`)
  if (Object.keys(env.stats.unknownProps).length) warnings.push(`Properti .pen yang belum dikenal importer: ${fmt(env.stats.unknownProps)}. Importer perlu diperbarui.`)
  return {
    roots,
    icons: env.icons,
    images: env.images,
    fonts: env.fonts,
    warnings,
    stats: { nodes: env.stats.nodes, disabled: env.stats.disabled, missingRefs, missingPaths, unknownTypes: env.stats.unknownTypes, unknownProps: env.stats.unknownProps },
    project,
  }
}

/** Ringkasan anak dokumen (atau anak node tertentu) untuk memilih apa yang diimpor. */
// Id node level atas yang memuat node ini (null kalau tidak ada; id itu sendiri kalau sudah level atas).
export async function topLevelOf(file, id) {
  const doc = await readPen(path.resolve(file))
  for (const top of topNodes(doc)) if (top?.id === id || findById(top?.children ?? [], id)) return top.id
  return null
}

export async function listFrames(file, parentId) {
  const doc = await readPen(path.resolve(file))
  const entries = topEntries(doc)
  let list = entries.map((e) => e.node)
  const pageOf = new Map(entries.filter((e) => e.page).map((e) => [e.node, e.page]))
  if (parentId) {
    const found = findById(doc.children ?? [], parentId)
    if (!found) throw new Error(`Node "${parentId}" tidak ditemukan.`)
    list = found.children ?? []
  }
  return {
    version: doc.version,
    imports: doc.imports ?? {},
    items: list.map((n) => ({
      id: n.id,
      name: n.name ?? null,
      type: n.type,
      x: n.x ?? 0,
      y: n.y ?? 0,
      width: n.width ?? null,
      height: n.height ?? null,
      children: Array.isArray(n.children) ? n.children.length : 0,
      reusable: !!n.reusable,
      ...(pageOf.has(n) ? { page: pageOf.get(n).name ?? pageOf.get(n).id } : {}),
    })),
  }
}

function findById(nodes, id) {
  for (const n of nodes) {
    if (n?.id === id) return n
    const hit = n?.children && findById(n.children, id)
    if (hit) return hit
  }
  return null
}
