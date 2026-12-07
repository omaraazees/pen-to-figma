#!/usr/bin/env node
// Server MCP "pen-to-figma": membaca dokumen .pen dari disk lalu menyuruh plugin Figma
// "Pen to Figma" (terbuka di Figma desktop) membangun layernya. Gratis, tanpa kuota.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { normalize, topLevelOf, listFrames, normWeight } from './lib/normalize.mjs'
import { fetchIcons, readImages } from './lib/assets.mjs'
import { Bridge } from './lib/bridge.mjs'
import { notInFigma, weightsNotInFigma } from './lib/fonts.mjs'
import { decodePng, encodePng, comparePixels } from './lib/pixels.mjs'
import { fontMetrics, baselineShift } from './lib/metrics.mjs'
import { fileKeyOf, rememberedKey, rememberKey, commentAnchors } from './lib/comments.mjs'
import { captureHtml, loadImages } from './lib/render.mjs'

const PORT = Number(process.env.PEN_TO_FIGMA_PORT) || 3056
const bridge = new Bridge(PORT)

const expand = (p) => path.resolve(p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p)
const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] })
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true })

async function waitForPlugin(ms = 4000) {
  await bridge.ensure()
  if (bridge.role !== 'leader') return
  const end = Date.now() + ms
  while (!bridge.pluginConnected() && Date.now() < end) await new Promise((r) => setTimeout(r, 200))
}

// Impor dan rapikan sama-sama bisa menunggu lama saat Figma sedang menggambar ulang file besar.
const LONG_TIMEOUT = 15 * 60 * 1000

// Pemakaian font di pohon node. fontMap (kalau ada) mengganti keluarga di tempat.
// Hasil: { use: keluarga -> jumlah teks, combos: "keluarga|bobot|italic atau normal" -> jumlah teks }
function fontUsage(roots, fontMap) {
  const use = new Map()
  const combos = new Map()
  const walk = (n) => {
    if (n.type === 'text') {
      const from = n.fontFamily || 'Inter'
      const to = fontMap?.[from]
      if (to) n.fontFamily = to
      const fam = to || from
      use.set(fam, (use.get(fam) ?? 0) + 1)
      const key = `${fam}|${normWeight(n.fontWeight)}|${n.fontStyle === 'italic' ? 'italic' : 'normal'}`
      combos.set(key, (combos.get(key) ?? 0) + 1)
    }
    for (const c of n.children ?? []) walk(c)
  }
  roots.forEach(walk)
  return { use, combos }
}
// Font atau bobot yang tidak ada di Figma akan terlihat hilang bagi semua orang yang tidak memasangnya sendiri.
async function fontReport({ use, combos }) {
  const missing = await notInFigma([...use.keys()])
  const weights = (await weightsNotInFigma([...combos.keys()])).filter((w) => !missing.includes(w.family))
  const notes = []
  if (missing.length) {
    notes.push(`Font tidak ada di Figma: ${missing.map((f) => `${f} (${use.get(f)} teks)`).join(', ')}. Di komputer ini tampil benar karena terpasang lokal, tapi orang lain akan melihat font hilang. Jalan keluar: minta admin memasangnya sebagai font organisasi di Figma, atau ganti saat impor dengan fontMap (misalnya {"${missing[0]}": "Inter"}).`)
  }
  if (weights.length) {
    const list = weights.map((w) => `${w.family} ${w.weight}${w.italic ? ' italic' : ''} (${combos.get(`${w.family}|${w.weight}|${w.italic ? 'italic' : 'normal'}`)} teks; di Figma hanya ${w.available.join(', ') || 'tanpa italic'})`).join('; ')
    notes.push(`Bobot font tidak ada di Figma: ${list}. Plugin memakai bobot terdekat yang terpasang di komputer ini, jadi orang lain bisa melihat font hilang atau bobot berbeda.`)
  }
  return {
    fonts: [...use].map(([family, texts]) => ({ family, texts, inFigma: !missing.includes(family) })),
    missing,
    missingWeights: weights.map(({ family, weight, italic }) => ({ family, weight, italic })),
    warning: notes.length ? notes.join(' ') : null,
  }
}

// Sidik kode plugin di disk (baris PEN_BUILD di plugin/code.js) dibandingkan dengan yang dilaporkan plugin.
// Figma memuat code.js sekali saat plugin dijalankan, jadi sesudah build ulang plugin harus dijalankan lagi.
const CODE_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'code.js')
async function diskBuild() {
  try {
    const head = (await fs.readFile(CODE_JS, 'utf8')).slice(0, 400)
    return head.match(/PEN_BUILD = '([0-9a-f]+)'/)?.[1] ?? null
  } catch {
    return null
  }
}
async function staleNote(pluginBuild) {
  const disk = await diskBuild()
  if (!disk || pluginBuild === disk) return null
  return `Plugin di Figma masih memuat kode lama (build ${pluginBuild ?? 'tidak dikenal'}, di disk ${disk}). Tutup lalu jalankan lagi Plugins → Development → Pen to Figma supaya perbaikan terbaru dipakai.`
}

const server = new McpServer({ name: 'pen-to-figma', version: '0.1.0' })

server.registerTool(
  'pen_figma_status',
  {
    title: 'Status plugin Figma',
    description:
      'Cek apakah plugin "Pen to Figma" tersambung, file dan page Figma yang sedang terbuka, daftar page, dan node yang sedang dipilih (untuk mode replace). Dijawab juga saat plugin sedang bekerja: busy=true beserta aksi yang berjalan, lama berjalan, dan progresnya, jadi plugin sibuk bisa dibedakan dari plugin mati.',
    inputSchema: {},
  },
  async () => {
    try {
      await waitForPlugin()
      const info = await bridge.request('status', {}, { timeoutMs: 10000 })
      const stale = await staleNote(info.build ?? null)
      return text({ connected: true, bridgeRole: bridge.role, ...info, ...(stale ? { pluginStale: true, note: stale } : {}) })
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_list',
  {
    title: 'Daftar node di file .pen',
    description:
      'Membaca file .pen dan menampilkan node level atas (atau anak dari parentId): id, nama, tipe, posisi, ukuran. Pakai untuk menemukan id root/frame yang akan diimpor. Sejak format 2.26 node level atas diambil dari dalam page (hasil memuat `pages`); id page boleh dipakai sebagai parentId. Tidak butuh plugin.',
    inputSchema: {
      file: z.string().describe('Path file .pen, boleh diawali ~/'),
      parentId: z.string().optional().describe('Kalau diisi, tampilkan anak dari node ini'),
    },
  },
  async ({ file, parentId }) => {
    try {
      return text(await listFrames(expand(file), parentId))
    } catch (err) {
      return fail(err.message)
    }
  },
)

// ── Sidik isi pen ─────────────────────────────────────────────────────────
// Hash isi tiap layar (dan tiap root) dari hasil normalisasi. Posisi dan nama layar itu sendiri tidak ikut, karena
// keduanya diatur di Figma. Gambar lokal ikut lewat ukuran dan waktu ubah berkasnya.
function screensOf(root) {
  const kids = (root.children ?? []).filter((c) => c.type === 'frame')
  const sectionLike = root.type === 'frame' && root.layout === 'none' && kids.length > 0
  return sectionLike ? kids : []
}
async function contentHash(node, imageStats) {
  const { x, y, name, penHash, ...rest } = node
  const json = JSON.stringify(rest, (k, v) => (k === 'penHash' ? undefined : v))
  const h = crypto.createHash('sha1').update(json)
  for (const [url, stat] of imageStats) if (json.includes(url)) h.update(url + stat)
  return h.digest('hex').slice(0, 16)
}
async function imageStatsOf(norm) {
  const out = []
  // Diurutkan menurut path: urutan gambar di hasil normalisasi bergantung pada root lain yang ikut dinormalisasi,
  // dan sidik isi tidak boleh ikut berubah karenanya.
  for (const url of [...(norm.images ?? [])].sort()) {
    try { const st = await fs.stat(url); out.push([url, `${st.size}:${st.mtimeMs}`]) } catch { /* bukan berkas lokal */ }
  }
  return out
}
// Teks satu baris dengan tinggi baris bawaan font: geser baseline supaya huruf jatuh di piksel yang sama dengan
// pen.dev (BUGS.md butir 19). Disimpan di node pen sebagai baselineShift, jadi ikut sidik isi dan sidik per layer:
// kalau metrik font belum bisa diambil, teks dibangun tanpa koreksi dan dibangun ulang begitu metriknya ada.
async function annotateTextBaselines(norm) {
  const texts = []
  const walk = (n) => {
    if (n.type === 'text' && n.lineHeight === undefined && (n.textGrowth ?? 'auto') === 'auto' &&
      typeof n.content === 'string' && !n.content.includes('\n') && typeof n.fontSize === 'number') texts.push(n)
    for (const c of n.children ?? []) walk(c)
  }
  norm.roots.forEach(walk)
  if (!texts.length) return
  const metrics = await fontMetrics(texts.map((n) => n.fontFamily || 'Inter'))
  for (const n of texts) {
    const m = metrics[n.fontFamily || 'Inter']
    const d = m ? baselineShift(m, n.fontSize) : 0
    if (d) n.baselineShift = d
  }
}

async function annotateHashes(norm) {
  await annotateTextBaselines(norm)
  const stats = await imageStatsOf(norm)
  for (const root of norm.roots) {
    for (const sc of screensOf(root)) sc.penHash = await contentHash(sc, stats)
    root.penHash = await contentHash(root, stats)
  }
}

const CHUNK_NODES = Number(process.env.PEN_TO_FIGMA_CHUNK) || 12000
function countTree(n) { return 1 + (n.children ?? []).reduce((a, c) => a + countTree(c), 0) }
function chunkRoots(roots, max) {
  const out = []
  let cur = [], size = 0
  for (const r of roots) {
    const n = countTree(r)
    if (cur.length && size + n > max) { out.push(cur); cur = []; size = 0 }
    cur.push(r)
    size += n
  }
  if (cur.length) out.push(cur)
  return out
}
// Menggabungkan hasil tiap potongan impor menjadi satu hasil.
function mergeResults(parts) {
  if (parts.length === 1) return parts[0]
  const cat = (k) => parts.flatMap((p) => p[k] ?? [])
  const sum = (k) => parts.reduce((a, p) => a + (p[k] ?? 0), 0)
  const timing = {}
  const add = (to, from) => {
    for (const [k, v] of Object.entries(from ?? {})) {
      if (v && typeof v === 'object') add((to[k] ??= {}), v)
      else if (typeof v === 'number') to[k] = (to[k] ?? 0) + v
    }
  }
  for (const p of parts) add(timing, p.timing)
  return {
    ...parts.at(-1),
    created: cat('created'), removed: cat('removed'), commentKept: cat('commentKept'), sectionsResized: cat('sectionsResized'), notFound: cat('notFound'), copiesLeft: cat('copiesLeft'),
    editedSkipped: cat('editedSkipped'), nodes: sum('nodes'), penNodes: sum('penNodes'), lostNodes: sum('lostNodes'),
    aborted: parts.some((p) => p.aborted), focused: false,
    warnings: [...new Set(cat('warnings'))], timing,
  }
}
async function imageKeysOf(urls) {
  const keys = {}
  for (const url of urls) {
    try {
      const st = await fs.stat(url)
      keys[url] = crypto.createHash('sha1').update(`${url}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16)
    } catch {
      keys[url] = crypto.createHash('sha1').update(url).digest('hex').slice(0, 16)
    }
  }
  return keys
}

// Sync bertahap mengenali bagian yang tidak berubah dari isinya. Gambar lokal dirujuk lewat path, jadi node yang
// memakai gambar diberi revisi berkasnya (path, ukuran, waktu ubah) supaya gambar yang diganti di tempat ikut terbaca.
function markImageRevisions(roots, imageKeys) {
  const urls = Object.keys(imageKeys).sort()
  if (!urls.length) return
  const walk = (n) => {
    const { children, ...own } = n
    const json = JSON.stringify(own)
    const revs = urls.filter((u) => json.includes(u)).map((u) => imageKeys[u])
    if (revs.length) n.imageRev = revs.join(',')
    for (const c of children ?? []) walk(c)
  }
  roots.forEach(walk)
}

// Induk-induk node di pen, dari yang terdekat ke root, tanpa anak (butir 24): sesudah layar atau bagian di dalamnya
// diperbarui, plugin menyesuaikan ukuran section induknya (fit_content) dan, pada section dari auto layout, posisi
// layar-layar sebelahnya. Yang dikirim hanya sifat tata letak induk dan jumlah anaknya.
function parentsOf(top, steps) {
  const chain = []
  let n = top
  for (let s = 0; s < steps.length; s++) {
    const { children, ...own } = n
    chain.unshift({ ...own, childCount: (children ?? []).length, childPos: (children ?? []).map((c) => (c.x === undefined && c.y === undefined ? null : { id: c.id, x: c.x ?? 0, y: c.y ?? 0 })) })
    n = (children ?? [])[steps[s].i]
    if (!n) break
  }
  return chain
}
async function subtreePaths(file, roots) {
  const out = {}
  const tops = new Map()
  for (const r of roots) {
    const top = await topLevelOf(file, r.id)
    if (!top || top === r.id) continue
    if (!tops.has(top)) tops.set(top, (await normalize(file, [top])).roots[0])
    const find = (n, acc) => {
      if (n.id === r.id) return acc
      const kids = n.children ?? []
      for (let i = 0; i < kids.length; i++) {
        const got = find(kids[i], [...acc, { i, name: kids[i].name ?? null, id: kids[i].id }])
        if (got) return got
      }
      return null
    }
    const steps = tops.get(top) ? find(tops.get(top), []) : null
    if (steps && steps.length) out[r.id] = { rootId: top, steps, parents: parentsOf(tops.get(top), steps) }
  }
  return Object.keys(out).length ? out : null
}

async function runImport(args, extra) {
      const timing = {}
      const t0 = Date.now()
      const file = expand(args.file)
      const norm = await normalize(file, args.nodeIds)
      // Mode update untuk node di dalam layar (bukan level atas): plugin perlu jalur dari root hasil impor ke node itu,
      // karena penanda asal hanya ada di root dan layar. Jalurnya diambil dari hasil normalisasi root yang sama.
      const subtrees = args.mode === 'update' ? await subtreePaths(file, norm.roots) : null
      if (!norm.roots.length) throw new Error(['Tidak ada node yang bisa diimpor.', ...norm.warnings].join('\n'))
      const fontInfo = await fontReport(fontUsage(norm.roots, args.fontMap))
      // Sidik isi pen per root dan per layar, disimpan plugin di frame hasil impor, dipakai pen_sync.
      await annotateHashes(norm)
      // Uji coba tidak membangun apa pun, jadi ikon dan gambar tidak perlu diambil.
      timing.normalize = Date.now() - t0
      await waitForPlugin()
      // Gambar: tiap berkas diberi kunci isi (path, ukuran, waktu ubah). Yang hash-nya sudah ada di plugin sejak impor
      // sebelumnya tidak dibaca dan tidak dikirim lagi.
      const tAssets = Date.now()
      const imageKeys = await imageKeysOf(norm.images)
      let cachedKeys = new Set()
      if (!args.dryRun && Object.keys(imageKeys).length) {
        try {
          const r = await bridge.request('cachedImages', { keys: Object.values(imageKeys) }, { timeoutMs: 10000 })
          cachedKeys = new Set(r.have ?? [])
        } catch { /* plugin lama: kirim semua */ }
      }
      markImageRevisions(norm.roots, imageKeys)
      const needImages = new Set([...norm.images].filter((u) => !cachedKeys.has(imageKeys[u])))
      const [ic, im] = args.dryRun ? [{ icons: {}, failed: [] }, { images: {}, failed: [] }] : await Promise.all([fetchIcons(norm.icons), readImages(needImages)])
      timing.assets = Date.now() - tAssets
      timing.imagesReused = norm.images.size - needImages.size
      const opts = {
        mode: args.replaceSelection ? 'replace' : args.mode,
        replaceNodeId: args.replaceNodeId,
        replaceSelection: args.replaceSelection,
        pageId: args.pageId,
        asSection: args.asSection,
        sectionLevels: args.sectionLevels,
        keepName: args.keepName,
        fallbackFamily: args.fallbackFamily,
        duplicates: args.duplicates,
        matchByName: args.matchByName,
        overwriteEdited: args.overwriteEdited,
        focus: args.focus,
        inPlace: args.inPlace,
        patch: args.patch,
        subtrees,
        dryRun: args.dryRun,
        onlyExisting: args.onlyExisting,
        sourceFile: path.basename(file),
        // Satu sesi salin subpohon untuk seluruh potongan impor ini.
        cacheSession: crypto.randomUUID(),
        cloneRepeats: args.cloneRepeats,
        cloneCheck: process.env.PEN_TO_FIGMA_CLONECHECK === '0' ? false : undefined,
      }
      // Node level atas pen: yang baru diimpor dijadikan Section, dan secara bawaan ditaruh sesuai susunan kanvas pen
      // (geseran diambil dari hasil impor lain dari file yang sama di page itu), bukan di kanan semua isi page.
      const top = (await listFrames(file)).items
      opts.topLevel = top.map((n) => String(n.id))
      if ((args.arrange ?? 'pen') === 'pen' && opts.mode !== 'replace') {
        // Posisi kanvas hanya ada untuk node level atas; node bersarang tetap berjajar di kanan.
        opts.positions = Object.fromEntries(
          top.filter((n) => typeof n.x === 'number' && typeof n.y === 'number').map((n) => [n.id, { x: n.x, y: n.y }]),
        )
      }
      // Pilihan baru yang tidak dikenal plugin lama bisa berubah arti (uji coba jadi ganti sungguhan), jadi tolak
      // kalau plugin di Figma masih memuat kode lama.
      if (args.dryRun || args.onlyExisting) {
        const st = await bridge.request('status', { fresh: true }, { timeoutMs: 10000 })
        const stale = await staleNote(st.build ?? null)
        if (stale) throw new Error(stale + ' Pilihan dryRun dan onlyExisting butuh plugin versi terbaru.')
      }
      // Node Figma yang punya comment tidak boleh dihapus atau diganti node baru, karena pin comment menempel ke id node.
      // Plugin tidak bisa membaca comment, jadi daftar id-nya diambil server lewat REST API.
      let commentCheck = { checked: false, reason: 'uji coba (dryRun)' }
      if (!args.dryRun) {
        const st = await bridge.request('status', { fresh: true }, { timeoutMs: 10000 }).catch(() => ({}))
        const given = fileKeyOf(args.figmaFile)
        if (args.figmaFile && !given) throw new Error('figmaFile bukan tautan atau kunci file Figma yang dikenali.')
        if (given) await rememberKey(st.file, given).catch(() => {})
        const key = given ?? st.fileKey ?? (await rememberedKey(st.file))
        const ca = await commentAnchors(key)
        commentCheck = ca.checked ? { checked: true, comments: ca.comments, protectedNodes: ca.ids.length } : { checked: false, reason: ca.reason }
        if (ca.checked) opts.protect = ca.ids
      }
      if (opts.mode === 'replace' && !opts.replaceNodeId && !opts.replaceSelection) {
        throw new Error('Mode replace butuh replaceNodeId atau replaceSelection=true.')
      }
      const progressToken = extra?._meta?.progressToken
      // Impor besar dikirim per potongan (sekitar CHUNK_NODES node). Tiap potongan punya tenggat sendiri, gagal di satu
      // potongan tidak membatalkan yang sudah selesai, dan payload tidak pernah membengkak walau ribuan layar.
      const chunks = opts.mode === 'replace' || args.dryRun ? [norm.roots] : chunkRoots(norm.roots, CHUNK_NODES)
      const sentKeys = new Set()
      let done = 0
      const parts = []
      const tPlugin = Date.now()
      for (const roots of chunks) {
        const json = JSON.stringify(roots)
        const images = {}
        for (const [url, data] of Object.entries(im.images)) {
          if (!json.includes(url)) continue
          if (sentKeys.has(imageKeys[url])) continue
          images[url] = data
        }
        const chunkOpts = chunks.length > 1 ? { ...opts, focus: false } : opts
        const base = done
        const res = await bridge.request(
          'import',
          { payload: { roots, icons: ic.icons, images, imageKeys }, opts: chunkOpts },
          {
            timeoutMs: LONG_TIMEOUT,
            onProgress: (m) => {
              if (progressToken !== undefined) {
                extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: base + m.nodes } }).catch(() => {})
              }
            },
          },
        )
        for (const url of Object.keys(images)) sentKeys.add(imageKeys[url])
        done += res.nodes ?? 0
        parts.push(res)
        if (res.dryRun || res.aborted) break
      }
      timing.plugin = Date.now() - tPlugin
      timing.chunks = chunks.length
      const result = mergeResults(parts)
      const warnings = [...norm.warnings]
      if (ic.failed.length) warnings.push(`Ikon gagal diambil: ${ic.failed.join(', ')}`)
      if (im.failed.length) warnings.push(`Gambar tidak terbaca: ${im.failed.map((u) => path.basename(u)).join(', ')}`)
      warnings.push(...(result.warnings ?? []))
      if (!commentCheck.checked && !args.dryRun) {
        warnings.push(`Comment Figma tidak dicek: ${commentCheck.reason}. Update di tempat tetap mempertahankan id layar (comment aman); yang bisa melepas comment hanya penggantian node (tipe berubah, inPlace=false, mode replace, atau layar yang dihapus dari pen).`)
      }
      const stale = await staleNote(result.build ?? null)
      if (stale) warnings.unshift(stale)
      if (fontInfo.warning) warnings.unshift(fontInfo.warning)
      if (result.dryRun) return { dryRun: true, plan: result.plan, page: result.page }
      timing.total = Date.now() - t0
      if (result.timing) timing.inPlugin = result.timing
      return {
        timing,
        created: result.created,
        aborted: result.aborted ?? false,
        removed: result.removed ?? [],
        commentCheck,
        commentKept: result.commentKept ?? [],
        sectionsResized: result.sectionsResized ?? [],
        notFound: result.notFound ?? [],
        copiesLeft: result.copiesLeft ?? [],
        editedSkipped: result.editedSkipped ?? [],
        figmaNodesCreated: result.nodes,
        penNodes: result.penNodes ?? norm.stats.nodes,
        focused: result.focused ?? false,
        fonts: fontInfo.fonts,
        fontsNotInFigma: fontInfo.missing,
        fontWeightsNotInFigma: fontInfo.missingWeights,
        page: result.page,
        warnings,
      }
}

server.registerTool(
  'pen_import',
  {
    title: 'Impor node .pen ke Figma',
    description: [
      'Mengimpor satu atau beberapa node dari file .pen ke file Figma yang sedang terbuka (lewat plugin Pen to Figma).',
      'Untuk desain yang sudah ada di Figma, pakai mode "update": hanya layer yang berubah yang dibangun ulang dan id tetap. Node id boleh node mana pun, termasuk bagian kecil di dalam layar (misalnya satu section review); impor bagian terkecil yang diminta, jangan root-nya. Untuk "semua perubahan terbaru" tanpa node id, pakai pen_sync.',
      'Library imports (alias seperti H:), komponen dan override, variabel, tema, ikon, dan gambar diselesaikan otomatis.',
      'Mode "new": node level atas ditaruh sesuai susunan kanvas pen (bawaan arrange="pen"; geseran diambil dari hasil impor lain dari file yang sama di page itu), atau berjajar di kanan semua isi page kalau arrange="row". Node level atas pen yang berisi anak dijadikan Section, juga yang memakai auto layout (asSection=false untuk frame).',
      'Mode "replace": mengganti satu node Figma (replaceNodeId, atau replaceSelection=true untuk node yang sedang dipilih) di posisi dan urutan yang sama; nama lama dipertahankan kecuali keepName=false.',
      'Mode "update": tiap node dicari padanannya di page lewat penanda asal yang dipasang plugin ini saat impor (desain lain tidak pernah disentuh; salinan buatan orang dikenali dan dibiarkan; hasil impor yang isinya sudah diubah orang dilewati kecuali overwriteEdited=true; nama hanya dipakai kalau matchByName=true) lalu diganti di tempat; yang belum ada diimpor sebagai baru; kalau hasil impor asli untuk node yang sama lebih dari satu, satu diganti dan sisanya dihapus, kecuali duplicates="skip". Bisa banyak node sekaligus.',
      'Nama layer tidak pernah diberi tambahan "pen.dev" atau nama tool.',
    ].join(' '),
    inputSchema: {
      file: z.string().describe('Path file .pen, boleh diawali ~/'),
      nodeIds: z.array(z.string()).min(1).describe('Id node pen yang diimpor (root atau frame mana pun)'),
      mode: z.enum(['new', 'replace', 'update']).default('new'),
      replaceNodeId: z.string().optional().describe('Id node Figma yang diganti (mode replace)'),
      replaceSelection: z.boolean().optional().describe('Ganti node yang sedang dipilih di Figma'),
      pageId: z.string().optional().describe('Id page Figma tujuan; default page yang sedang terbuka'),
      asSection: z.boolean().optional().describe('Paksa root jadi Section (true) atau Frame (false); default: node level atas pen jadi Section'),
      sectionLevels: z.number().int().min(0).max(4).optional().describe('Mode new: jadikan root Section (1), juga frame anaknya jadi Section bersarang (2), dan seterusnya. Posisi tetap dihitung auto layout pen. Untuk frame penata kanvas (halaman, baris layar). Update pada hasil yang sudah jadi section mengikuti strukturnya sendiri; hasil impor lama berupa frame tidak diubah supaya id tetap'),
      keepName: z.boolean().optional().describe('Mode replace: pakai nama node lama (default true)'),
      fallbackFamily: z.string().optional().describe('Font pengganti kalau font pen tidak terpasang (default Inter)'),
      duplicates: z.enum(['replace', 'skip']).optional().describe('Mode update, kalau padanan di page lebih dari satu: "replace" (default) mengganti satu dan menghapus kembaran lainnya, "skip" melewati node itu'),
      fontMap: z.record(z.string()).optional().describe('Ganti keluarga font saat impor, misalnya {"Inter Tight": "Inter"}. Untuk font yang tidak ada di Figma (lihat fontsNotInFigma atau pen_fonts). Bobot dan ukuran tetap'),
      dryRun: z.boolean().optional().describe('Mode update: hanya laporkan node Figma mana yang akan diganti untuk tiap node pen (plan), tanpa mengubah file'),
      onlyExisting: z.boolean().optional().describe('Mode update: hanya ganti node yang sudah ada di Figma; node pen tanpa pasangan dilewati (notFound), tidak diimpor baru. Cocok untuk push per layar ke frame yang sudah diatur di Figma'),
      cloneRepeats: z.boolean().optional().describe('Bagian identik yang berulang (sidebar, header, kartu) dibangun sekali lalu disalin: lebih cepat untuk impor besar, tapi ketepatan tidak dijamin di semua kasus. Default false (semua dibangun satu per satu)'),
      inPlace: z.boolean().optional().describe('Mode replace dan update: ganti isi di dalam section atau frame lama supaya id node dan tautan Figma ke section serta layar di dalamnya tidak berubah. Default true; false membuat node baru (id berubah)'),
      patch: z.boolean().optional().describe('Mode update: hanya bagian yang berubah yang dibangun ulang; bagian lain dipakai apa adanya dengan id tetap. Default true; berlaku untuk hasil impor yang sudah punya sidik per layer. false membangun ulang seluruh root'),
      focus: z.boolean().optional().describe('Geser layar Figma ke hasil impor. Default otomatis: hanya kalau hasilnya sampai 3000 layer. Pakai false untuk impor beruntun'),
      overwriteEdited: z.boolean().optional().describe('Mode update: tetap timpa hasil impor yang isinya sudah diubah orang di Figma (jumlah layer atau teks berbeda dari saat diimpor). Default false: dilewati dan dilaporkan di editedSkipped'),
      matchByName: z.boolean().optional().describe('Mode update: ikut cocokkan node tanpa penanda lewat nama yang persis sama (untuk section lama atau buatan alat lain). Default false: hanya node buatan plugin ini yang disentuh'),
      arrange: z.enum(['row', 'pen']).optional().describe('Mode new: "pen" (default) memakai posisi kanvas pen, "row" berjajar di kanan isi page'),
      figmaFile: z.string().optional().describe('Tautan atau kunci file Figma yang terbuka, untuk membaca comment supaya node ber-comment tidak dihapus. Cukup sekali per file: kuncinya diingat per nama file'),
    },
  },
  async (args, extra) => {
    try {
      return text(await runImport(args, extra))
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_sync',
  {
    title: 'Impor hanya layar yang berubah',
    description: [
      'Pakai tool ini kalau pengguna minta "impor/push/sync semua perubahan terbaru" ke Figma untuk desain yang sudah pernah diimpor. Jangan pakai pen_import mode new atau replace untuk itu: keduanya membangun ulang dari nol dan mengganti id.',
      'Membandingkan isi tiap layar di file .pen dengan sidik yang disimpan di frame Figma saat impor terakhir, lalu hanya memperbarui layar yang berubah, di tempat (id frame, posisi, dan nama di Figma tetap). Di dalam layar yang berubah, hanya layer yang berubah yang dibangun ulang.',
      'Jalankan dryRun dulu kalau ingin melaporkan daftar perubahannya sebelum push. Pastikan pengguna sudah menyimpan file di pen.dev: yang dibaca adalah file di disk.',
      'Layar yang belum ada di Figma, kembar, atau sudah diubah orang di Figma tidak disentuh dan dilaporkan.',
      'Frame dari impor sebelum fitur ini belum punya sidik: dianggap berubah, kecuali assumeCurrent=true (sidik dicatat tanpa impor, artinya Figma dianggap sudah sesuai pen).',
      'Dengan assumeCurrent=true, layar yang tidak berubah tapi diimpor sebelum ada sidik per layer diberi sidik per layer tanpa dibangun ulang (keyed). Tanpa itu (bawaan, mengutamakan ketepatan), layar seperti itu dibangun ulang dengan pembangun sekarang saat isinya berubah.',
      'Perubahan di luar layar (judul atau caption section) tidak ikut; untuk itu pakai pen_import mode update pada root.',
    ].join(' '),
    inputSchema: {
      file: z.string().describe('Path file .pen, boleh diawali ~/'),
      nodeIds: z.array(z.string()).optional().describe('Root atau layar pen yang dicek; default semua node level atas'),
      dryRun: z.boolean().optional().describe('Hanya laporkan apa yang berubah, tanpa impor'),
      assumeCurrent: z.boolean().optional().describe('Frame tanpa sidik dianggap sudah sesuai pen: sidiknya dicatat, tidak diimpor'),
      patch: z.boolean().optional().describe('Di dalam layar yang berubah, hanya bagian yang berubah yang dibangun ulang (id lain tetap). Default true'),
      overwriteEdited: z.boolean().optional().describe('Tetap timpa layar yang isinya sudah diubah orang di Figma'),
      figmaFile: z.string().optional().describe('Tautan atau kunci file Figma yang terbuka, untuk membaca comment supaya node ber-comment tidak dihapus. Cukup sekali per file'),
      fontMap: z.record(z.string()).optional().describe('Ganti keluarga font saat impor, sama seperti di pen_import'),
    },
  },
  async (args, extra) => {
    try {
      const file = expand(args.file)
      await waitForPlugin()
      const st = await bridge.request('status', { fresh: true }, { timeoutMs: 10000 })
      const stale = await staleNote(st.build ?? null)
      if (stale) return fail(stale + ' pen_sync butuh plugin versi terbaru.')

      const ids = args.nodeIds?.length ? args.nodeIds : (await listFrames(file)).items.map((n) => n.id)
      const norm = await normalize(file, ids)
      await annotateHashes(norm)
      const screens = []
      for (const root of norm.roots) {
        const inner = screensOf(root)
        if (inner.length) inner.forEach((sc) => screens.push({ id: sc.id, name: sc.name, hash: sc.penHash, root }))
        else screens.push({ id: root.id, name: root.name, hash: root.penHash, root: null })
      }
      const sourceFile = path.basename(file)
      const look = await bridge.request('lookup', { ids: [...screens.map((x) => x.id), ...norm.roots.map((r) => r.id)], opts: { sourceFile } }, { timeoutMs: LONG_TIMEOUT })
      const found = look.found ?? {}

      const out = { changed: [], unchanged: 0, stamped: [], keyed: [], notInFigma: [], duplicates: [], editedSkipped: [], outsideScreensChanged: [] }
      const toStamp = []
      const toKey = []
      const rootOf = (id) => norm.roots.find((r) => r.id === id)
      const screenNode = (sc) => (sc.root.children ?? []).find((c) => c.id === sc.id)
      for (const sc of screens) {
        const targets = found[sc.id] ?? []
        if (!targets.length) { out.notInFigma.push({ id: sc.id, name: sc.name }); continue }
        if (targets.length > 1) { out.duplicates.push({ id: sc.id, name: sc.name, figma: targets.map((t) => t.id) }); continue }
        const t = targets[0]
        if (t.penHash === sc.hash) {
          out.unchanged++
          // Isi masih sama dengan pen tapi belum punya sidik per layer (impor lama). Hanya dengan assumeCurrent sidiknya
          // dicatat tanpa membangun ulang: impor lama bisa berasal dari versi pembangun yang masih punya bug, dan
          // mencatat sidiknya akan mengunci hasil yang salah. Tanpa assumeCurrent, layar ini dibangun ulang dengan
          // pembangun sekarang begitu isinya berubah.
          if (args.assumeCurrent && !t.keyed && !t.edited) toKey.push({ id: t.id, root: sc.root ? screenNode(sc) : rootOf(sc.id) })
          continue
        }
        if (t.edited && !args.overwriteEdited) { out.editedSkipped.push({ id: sc.id, name: sc.name, figma: t.id }); continue }
        if (!t.penHash && args.assumeCurrent) { toStamp.push({ id: t.id, penHash: sc.hash }); out.stamped.push({ id: sc.id, name: sc.name, figma: t.id }); continue }
        out.changed.push({ id: sc.id, name: sc.name, figma: t.id, reason: t.penHash ? 'isi berubah' : 'belum ada sidik' })
      }
      // Root yang berupa section: kalau sidik root berubah tapi tidak ada layar yang berubah, yang berubah ada di
      // luar layar (judul, caption) dan tidak disinkronkan di sini.
      for (const root of norm.roots) {
        if (!screensOf(root).length) continue
        const t = (found[root.id] ?? [])[0]
        const anyScreen = screensOf(root).some((sc) => out.changed.some((c) => c.id === sc.id))
        if (t && t.penHash && t.penHash !== root.penHash && !anyScreen) out.outsideScreensChanged.push({ id: root.id, name: root.name, figma: t.id })
      }
      if (args.dryRun) return text({ dryRun: true, ...out, page: look.page })

      if (toStamp.length) await bridge.request('stamp', { items: toStamp }, { timeoutMs: LONG_TIMEOUT })
      if (toKey.length) {
        // Sidik per layer dihitung dari pohon yang sama dengan yang dikirim saat impor (font pengganti dan revisi gambar).
        fontUsage(norm.roots, args.fontMap)
        markImageRevisions(norm.roots, await imageKeysOf(norm.images))
        let batch = [], size = 0
        const flush = async () => {
          if (!batch.length) return
          const r = await bridge.request('stampKeys', { items: batch }, { timeoutMs: LONG_TIMEOUT })
          for (const x of r.stamped ?? []) out.keyed.push(x)
          batch = []; size = 0
        }
        for (const item of toKey) {
          const n = countTree(item.root)
          if (size && size + n > CHUNK_NODES) await flush()
          batch.push(item); size += n
        }
        await flush()
      }
      let imported = null
      if (out.changed.length) {
        imported = await runImport({
          file: args.file, nodeIds: out.changed.map((c) => c.id), mode: 'update', onlyExisting: true, focus: false, patch: args.patch,
          overwriteEdited: args.overwriteEdited, fontMap: args.fontMap, figmaFile: args.figmaFile,
        }, extra)
      }
      // Root yang semua layarnya kini sesuai: catat sidik root supaya sinkron berikutnya bisa melewatinya sekaligus.
      const rootStamp = []
      for (const root of norm.roots) {
        const inner = screensOf(root)
        const t = (found[root.id] ?? [])[0]
        if (!inner.length || !t) continue
        const allOk = inner.every((sc) => !out.notInFigma.some((x) => x.id === sc.id) && !out.duplicates.some((x) => x.id === sc.id) && !out.editedSkipped.some((x) => x.id === sc.id))
        if (allOk && !out.outsideScreensChanged.some((x) => x.id === root.id)) rootStamp.push({ id: t.id, penHash: root.penHash })
      }
      if (rootStamp.length) await bridge.request('stamp', { items: rootStamp }, { timeoutMs: LONG_TIMEOUT })
      return text({
        ...out,
        imported: imported ? { created: imported.created.length, figmaNodesCreated: imported.figmaNodesCreated, reusedLayers: imported.timing?.inPlugin?.reusedLayers ?? 0, patched: imported.created.filter((c) => c.patched).length, commentCheck: imported.commentCheck, commentKept: imported.commentKept, sectionsResized: imported.sectionsResized, seconds: Math.round((imported.timing?.total ?? 0) / 100) / 10, notFound: imported.notFound, editedSkipped: imported.editedSkipped } : null,
        warnings: imported?.warnings ?? [],
        page: look.page,
      })
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_fonts',
  {
    title: 'Cek font di file .pen',
    description:
      'Daftar keluarga font yang dipakai node .pen (atau seluruh node level atas) beserta jumlah teksnya, dan apakah font itu tersedia di Figma untuk semua orang (font bawaan, Google, atau organisasi). Font dengan inFigma=false akan terlihat hilang bagi orang yang tidak memasangnya sendiri. Pakai sebelum impor ke file bersama. Tidak butuh plugin.',
    inputSchema: {
      file: z.string().describe('Path file .pen, boleh diawali ~/'),
      nodeIds: z.array(z.string()).optional().describe('Id node yang dicek; default semua node level atas'),
    },
  },
  async ({ file, nodeIds }) => {
    try {
      const f = expand(file)
      const ids = nodeIds?.length ? nodeIds : (await listFrames(f)).items.map((n) => n.id)
      const norm = await normalize(f, ids)
      const info = await fontReport(fontUsage(norm.roots))
      return text({ fonts: info.fonts, fontsNotInFigma: info.missing, fontWeightsNotInFigma: info.missingWeights, note: info.warning })
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_render',
  {
    title: 'Impor lewat render browser (mode render)',
    description:
      'Impor layar ke Figma dari HTML hasil ekspor pen.dev, dengan cara html.to.design: HTML dirender di Chromium lokal, lalu posisi, ukuran, dan gaya tiap elemen dari hasil render dibangun jadi layer Figma berposisi tetap (tanpa auto layout). Langkah sebelumnya: di MCP pencil jalankan Export([ids], "html-css", "<path>.html", {includeLayerIds: true}). Gratis, tanpa kuota, font lokal (Gilroy) tetap terbaca. Mode default: layar baru di kanan isi page. replaceNodeId atau replaceSelection: ganti node itu di tempat (posisi, urutan, dan nama lama dipakai).',
    inputSchema: {
      htmlFile: z.string().describe('Path HTML hasil Export html-css dengan includeLayerIds: true'),
      nodeIds: z.array(z.string()).optional().describe('Id layer pen yang diimpor; default semua root di HTML'),
      replaceNodeId: z.string().optional().describe('Id node Figma yang diganti hasil impor'),
      replaceSelection: z.boolean().optional().describe('Ganti node yang sedang dipilih di Figma'),
      fallbackFont: z.string().optional().describe('Font pengganti kalau font tidak ada di Figma. Default Inter'),
      focus: z.boolean().optional().describe('Geser layar Figma ke hasil. Default true'),
      targets: z.record(z.string()).optional().describe('Peta id pen -> id node Figma (frame atau section) yang diganti di tempat. Id node lama dipertahankan, frame anak bernama sama dipakai ulang (link tetap hidup)'),
      assetDir: z.string().optional().describe('Folder file .pen, untuk gambar yang dirujuk relatif. Isi kalau HTML diekspor ke folder lain'),
    },
  },
  async ({ htmlFile, nodeIds, replaceNodeId, replaceSelection, fallbackFont, focus, targets, assetDir }) => {
    try {
      const file = expand(htmlFile)
      const cap = await captureHtml(file, { nodeIds, assetDir: assetDir ? expand(assetDir) : undefined })
      const images = await loadImages(cap.roots, cap.dir)
      await waitForPlugin()
      const res = await bridge.request('render', { payload: { roots: cap.roots, images, file: path.basename(file) }, opts: { replaceNodeId, replaceSelection, fallbackFont, focus, targets } }, { timeoutMs: LONG_TIMEOUT })
      if (cap.fontsMissing.length) res.fontsNotLoadedInBrowser = cap.fontsMissing
      const stale = await staleNote(res.build)
      if (stale) res.warning = stale
      return text(res)
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_figma_arrange',
  {
    title: 'Rapikan posisi di Figma mengikuti kanvas pen',
    description:
      'Memindahkan node level atas di page Figma ke posisi yang sama dengan kanvas file .pen (x dan y root). Node dicocokkan lewat penanda asal yang dipasang plugin ini saat impor; lewat nama hanya kalau matchByName=true. Kalau page berisi desain lain, seluruh susunan otomatis ditaruh di kanan desain itu (jarak 600, rata atas) supaya tidak menimpa. Hanya posisi yang berubah; node yang tidak berasal dari file .pen ini tidak disentuh.',
    inputSchema: {
      file: z.string().describe('Path file .pen, boleh diawali ~/'),
      pageId: z.string().optional().describe('Id page Figma; default page yang sedang terbuka'),
      offsetX: z.number().optional().describe('Geser semua hasil secara horizontal. Tanpa offsetX/offsetY geseran otomatis: di kanan desain lain kalau ada, atau koordinat pen apa adanya'),
      offsetY: z.number().optional().describe('Geser semua hasil secara vertikal'),
      matchByName: z.boolean().optional().describe('Ikut pindahkan node tanpa penanda yang namanya persis sama dengan root pen. Default false'),
      focus: z.boolean().optional().describe('Geser layar Figma ke hasil sesudah dirapikan. Default false, karena menggeser ke section besar memaksa Figma menggambar semuanya'),
    },
  },
  async ({ file, pageId, offsetX, offsetY, matchByName, focus }) => {
    try {
      const list = await listFrames(expand(file))
      const items = list.items
        .filter((n) => typeof n.x === 'number' && typeof n.y === 'number')
        .map((n) => ({ id: n.id, name: n.name, x: n.x, y: n.y }))
      if (!items.length) return fail('Tidak ada node level atas dengan posisi di file ini.')
      await waitForPlugin()
      return text(await bridge.request('arrange', { items, opts: { pageId, offsetX, offsetY, matchByName, focus, sourceFile: path.basename(expand(file)) } }, { timeoutMs: LONG_TIMEOUT }))
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_figma_check',
  {
    title: 'Periksa hasil di Figma',
    description:
      'Untuk memeriksa hasil impor: sidik tata letak (posisi, ukuran, panjang teks, keterlihatan setiap layer) node Figma, dan kalau outDir diisi, ekspor PNG node itu ke folder lokal untuk dibandingkan dengan ekspor pen. Hanya membaca, tidak mengubah file.',
    inputSchema: {
      nodeIds: z.array(z.string()).min(1).describe('Id node Figma'),
      outDir: z.string().optional().describe('Folder tujuan PNG; tanpa ini hanya sidik'),
      scale: z.number().optional().describe('Skala ekspor PNG, default 0.5'),
    },
  },
  async ({ nodeIds, outDir, scale }) => {
    try {
      await waitForPlugin()
      const sig = await bridge.request('signature', { ids: nodeIds }, { timeoutMs: LONG_TIMEOUT })
      const out = { frames: sig.frames }
      if (outDir) {
        const dir = expand(outDir)
        await fs.mkdir(dir, { recursive: true })
        const ex = await bridge.request('export', { ids: nodeIds, scale: scale ?? 0.5 }, { timeoutMs: LONG_TIMEOUT })
        out.files = []
        for (const e of ex.exports ?? []) {
          if (!e.png) { out.files.push({ id: e.id, error: e.error }); continue }
          const p = path.join(dir, e.id.replace(/[:;]/g, '_') + '.png')
          await fs.writeFile(p, Buffer.from(e.png, 'base64'))
          out.files.push({ id: e.id, name: e.name, path: p })
        }
      }
      return text(out)
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_figma_compare',
  {
    title: 'Uji piksel terhadap ekspor pen',
    description:
      'Uji piksel: membandingkan ekspor PNG hasil impor di Figma dengan PNG acuan dari pen.dev, piksel demi piksel. Acuan direkam lebih dulu dengan Export dari MCP pencil (`Export([id], "png", oracleDir, {scale})`, berkas <idPen>.png) pada skala yang sama. Node Figma dicari lewat penanda asal hasil impor, seperti mode update. Kalau oracleDir berisi manifest.json ({ targets: [{ penNodeId, maxDifferentPercent, note }] }), nodeIds boleh kosong dan batas per node diambil dari situ. Hasil per node: persen piksel beda, rata-rata selisih, kotak area beda, lulus atau tidak, serta path PNG Figma dan gambar selisih (merah = beda). Hanya membaca Figma, tidak mengubah file.',
    inputSchema: {
      file: z.string().describe('Path file .pen yang diimpor, boleh diawali ~/'),
      oracleDir: z.string().describe('Folder PNG acuan pen.dev (<idPen>.png), boleh berisi manifest.json'),
      nodeIds: z.array(z.string()).optional().describe('Id node pen yang diuji; default semua target di manifest.json'),
      scale: z.number().optional().describe('Skala ekspor Figma, harus sama dengan skala acuan. Default 2 (bawaan Export pen.dev)'),
      threshold: z.number().min(0).max(255).optional().describe('Selisih kanal (0-255) yang masih dianggap sama, untuk anti-alias. Default 24'),
      maxDifferentPercent: z.number().optional().describe('Batas lulus kalau manifest tidak menyebut batas untuk node itu. Default 1'),
      outDir: z.string().optional().describe('Folder untuk PNG Figma dan gambar selisih; default <oracleDir>/hasil'),
    },
  },
  async ({ file, oracleDir, nodeIds, scale, threshold, maxDifferentPercent, outDir }) => {
    try {
      const dir = expand(oracleDir)
      let manifest = { targets: [] }
      try { manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) } catch {}
      const limits = new Map((manifest.targets ?? []).map((t) => [String(t.penNodeId), t]))
      const ids = nodeIds?.length ? nodeIds : [...limits.keys()]
      if (!ids.length) return fail('Tidak ada node yang diuji: isi nodeIds atau tulis manifest.json di oracleDir.')
      const out = expand(outDir || path.join(dir, 'hasil'))
      await fs.mkdir(out, { recursive: true })
      await waitForPlugin()
      const look = await bridge.request('lookup', { ids, opts: { sourceFile: path.basename(expand(file)) } }, { timeoutMs: LONG_TIMEOUT })
      const results = []
      const figmaIds = []
      for (const id of ids) {
        const hits = look.found?.[id] ?? []
        if (!hits.length) { results.push({ penNodeId: id, error: 'belum ada hasil impor di page ini' }); continue }
        if (hits.length > 1) results.push({ penNodeId: id, note: hits.length + ' hasil impor, yang pertama dipakai' })
        figmaIds.push({ id, figmaId: hits[0].id })
      }
      const ex = figmaIds.length ? await bridge.request('export', { ids: figmaIds.map((x) => x.figmaId), scale: scale ?? 2 }, { timeoutMs: LONG_TIMEOUT }) : { exports: [] }
      const byFigma = new Map((ex.exports ?? []).map((e) => [e.id, e]))
      for (const { id, figmaId } of figmaIds) {
        const row = { penNodeId: id, figmaId }
        const e = byFigma.get(figmaId)
        const limit = limits.get(id)?.maxDifferentPercent ?? maxDifferentPercent ?? 1
        if (limits.get(id)?.note) row.note = limits.get(id).note
        try {
          if (!e?.png) throw new Error('ekspor Figma gagal: ' + (e?.error ?? 'tanpa keterangan'))
          const safe = id.replace(/[^A-Za-z0-9_-]/g, '_')
          const figPng = Buffer.from(e.png, 'base64')
          const figPath = path.join(out, safe + '.figma.png')
          await fs.writeFile(figPath, figPng)
          const oracle = decodePng(await fs.readFile(path.join(dir, id + '.png')))
          const cmp = comparePixels(oracle, decodePng(figPng), { threshold: threshold ?? 24 })
          const diffPath = path.join(out, safe + '.selisih.png')
          await fs.writeFile(diffPath, encodePng(cmp.diff))
          Object.assign(row, {
            pass: cmp.differentPercent <= limit,
            differentPercent: cmp.differentPercent,
            limit,
            meanDelta: cmp.meanDelta,
            box: cmp.box,
            size: cmp.sizeMatch ? `${cmp.width}x${cmp.height}` : `acuan ${oracle.width}x${oracle.height}, Figma beda ukuran`,
            figma: figPath,
            diff: diffPath,
          })
        } catch (err) {
          row.error = err.code === 'ENOENT' ? 'acuan tidak ada: ' + path.join(dir, id + '.png') : err.message
        }
        results.push(row)
      }
      const tested = results.filter((r) => 'pass' in r)
      return text({ passed: tested.filter((r) => r.pass).length, failed: tested.filter((r) => !r.pass).length, errors: results.filter((r) => r.error).length, results })
    } catch (err) {
      return fail(err.message)
    }
  },
)

server.registerTool(
  'pen_figma_focus',
  {
    title: 'Fokus ke node Figma',
    description: 'Menggulir dan zoom Figma ke node tertentu (misalnya hasil impor).',
    inputSchema: { nodeId: z.string() },
  },
  async ({ nodeId }) => {
    try {
      await waitForPlugin()
      return text(await bridge.request('focus', { nodeId }, { timeoutMs: 10000 }))
    } catch (err) {
      return fail(err.message)
    }
  },
)

// Buka port sejak awal supaya plugin bisa langsung tersambung.
bridge.ensure().catch((err) => process.stderr.write(`pen-to-figma: jembatan gagal dibuka: ${err.message}\n`))

const transport = new StdioServerTransport()
await server.connect(transport)
process.stderr.write(`pen-to-figma MCP siap (port ${PORT}).\n`)
