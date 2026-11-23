// Uji asap builder dengan Figma tiruan. Bukan uji tampilan: hanya memastikan jalur impor baru, update, salinan
// buatan orang, isi yang diubah orang, kembaran, dan rapikan tidak melempar galat dan hasilnya masuk akal.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalize } from '../server/lib/normalize.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
let seq = 0
function mk(type) {
  const n = { id: '9:' + ++seq, type, name: type, children: [], parent: null, x: 0, y: 0, width: 100, height: 100, removed: false, _pd: {}, characters: '', fontSize: 12,
    relativeTransform: [[1, 0, 0], [0, 1, 0]], fills: [], strokes: [], effects: [], dashPattern: [], layoutMode: 'NONE',
    appendChild(c) { if (c.parent) c.parent.children = c.parent.children.filter((x) => x !== c); c.parent = n; n.children.push(c) },
    insertChild(i, c) { if (c.parent) c.parent.children = c.parent.children.filter((x) => x !== c); c.parent = n; n.children.splice(i, 0, c) },
    remove() { n.removed = true; if (n.parent) n.parent.children = n.parent.children.filter((x) => x !== n) },
    resize(w, h) { n.width = w; n.height = h }, resizeWithoutConstraints(w, h) { n.width = w; n.height = h }, rescale() {},
    setPluginData(k, v) { n._pd[k] = v }, getPluginData(k) { return n._pd[k] || '' },
    findAll(f) { const out = []; const w = (x) => x.children.forEach((c) => { if (!f || f(c)) out.push(c); w(c) }); w(n); return out },
    findAllWithCriteria(c) { return n.findAll((x) => (c.types ? c.types.includes(x.type) : true) && (c.pluginData ? c.pluginData.keys.every((k) => x._pd[k]) : true)) },
    clone() { const c = mk(type); Object.assign(c._pd, n._pd); c.name = n.name; n.children.forEach((k) => c.appendChild(k.clone())); return c },
  }
  return n
}
const page = mk('PAGE'); page.name = 'P'
const figma = {
  currentPage: page, root: { name: 'U', children: [page] }, currentUser: { name: 'Uji' }, mixed: Symbol('mixed'),
  showUI() {}, on() {}, ui: { postMessage() {} }, viewport: { scrollAndZoomIntoView() {} },
  createFrame: () => mk('FRAME'), createRectangle: () => mk('RECTANGLE'), createEllipse: () => mk('ELLIPSE'), createPolygon: () => mk('POLYGON'), createLine: () => mk('LINE'),
  createText: () => mk('TEXT'), createSection: () => mk('SECTION'), createVector: () => mk('VECTOR'), createNodeFromSvg: () => { const f = mk('FRAME'); f.appendChild(mk('VECTOR')); return f },
  createImage: () => ({ hash: 'h' }), group(nodes, parent) { const g = mk('GROUP'); parent.appendChild(g); nodes.forEach((x) => g.appendChild(x)); return g }, flatten: (ns) => ns[0],
  listAvailableFontsAsync: async () => ['Inter', 'Inter Tight'].flatMap((family) => ['Regular', 'Medium', 'Semi Bold', 'SemiBold', 'Bold'].map((style) => ({ fontName: { family, style } }))),
  loadFontAsync: async () => {}, getNodeByIdAsync: async (id) => page.findAll((x) => x.id === id)[0] || null, setCurrentPageAsync: async () => {},
}
const ctx = { figma, __html__: 'x', console, setTimeout, Promise, Date, Math }
vm.runInNewContext(fs.readFileSync(path.join(here, '..', 'plugin', 'code.js'), 'utf8') + ';this.PB = PenBuilder', ctx)
const fx = path.join(here, 'fixtures', 'demo.pen')
const payload = async () => { const n = await normalize(fx, ['ROOT1']); return { roots: n.roots, icons: {}, images: {} } }
const run = async (opts) => ctx.PB.build(await payload(), { sourceFile: 'demo.pen', ...opts })

test('builder: impor baru, update, salinan, suntingan, kembaran, rapikan', async () => {
  let r = await run({ mode: 'new' })
  assert.equal(r.created.length, 1)
  assert.equal(r.nodes, r.penNodes, 'jumlah layer sama dengan jumlah node pen')
  assert.equal(r.lostNodes, 0)
  const first = r.created[0].id

  const screenBefore = page.children[0].children.filter((c) => c.type === 'FRAME').map((c) => c.id)
  r = await run({ mode: 'update' })
  assert.equal(r.created[0].replaced, first, 'update mengganti hasil impor yang ada')
  // Ganti di tempat: id section dan id layar di dalamnya tetap, jadi tautan Figma tidak putus
  assert.equal(r.created[0].id, first)
  assert.equal(r.created[0].inPlace, true)
  assert.deepEqual(page.children[0].children.filter((c) => c.type === 'FRAME').map((c) => c.id), screenBefore)
  assert.ok(screenBefore.length > 0)
  // Uji coba: rencana tanpa perubahan
  const before = JSON.stringify(page.children.map((c) => c.id))
  r = await run({ mode: 'update', dryRun: true })
  assert.equal(r.plan[0].targets[0].id, first)
  assert.equal(JSON.stringify(page.children.map((c) => c.id)), before)

  r = await run({ mode: 'update', inPlace: false })
  assert.notEqual(r.created[0].id, first, 'inPlace false membuat node baru')
  assert.equal(page.children.length, 1)

  // Salinan buatan orang: membawa penanda, id berbeda. Tidak diganti dan tidak dihapus.
  const copy = page.children[0].clone()
  page.appendChild(copy)
  r = await run({ mode: 'update' })
  assert.equal(r.copiesLeft.length, 1)
  assert.equal(r.removed.length, 0)
  assert.ok(page.children.includes(copy))

  // Isi diubah orang: dilewati, kecuali diminta menimpa.
  page.children.find((c) => c !== copy).appendChild(mk('RECTANGLE'))
  r = await run({ mode: 'update' })
  assert.equal(r.created.length, 0)
  assert.equal(r.editedSkipped.length, 1)
  r = await run({ mode: 'update', overwriteEdited: true })
  assert.equal(r.created.length, 1)

  // Layer digeser orang (jumlah layer dan teks tetap): juga terbaca sebagai diubah.
  const moved = page.children.find((c) => c !== copy).children.find((c) => c.type !== 'TEXT')
  moved.x += 12
  r = await run({ mode: 'update' })
  assert.equal(r.editedSkipped.length, 1, 'geseran layer terbaca')
  moved.x -= 12
  r = await run({ mode: 'update' })
  assert.equal(r.created.length, 1, 'dikembalikan ke posisi semula: dianggap utuh lagi')

  // Warna saja yang diganti orang: juga terbaca sebagai diubah.
  const painted = page.children.find((c) => c !== copy).findAll((c) => c.type !== 'TEXT')[0]
  const fillsBefore = painted.fills
  painted.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 1, visible: true }]
  r = await run({ mode: 'update' })
  assert.equal(r.editedSkipped.length, 1, 'ganti warna terbaca')
  painted.fills = fillsBefore
  r = await run({ mode: 'update' })
  assert.equal(r.created.length, 1, 'warna dikembalikan: dianggap utuh lagi')

  // Sidik isi versi lama (tiga bagian, tanpa tampilan) tetap dibandingkan pada bagian yang ada saja.
  const legacy = page.children.find((c) => c !== copy)
  legacy._pd.contentPrint = legacy._pd.contentPrint.split(':').slice(0, 3).join(':')
  painted.fills = [{ type: 'SOLID', color: { r: 0, g: 1, b: 0 }, opacity: 1, visible: true }]
  r = await run({ mode: 'update' })
  assert.equal(r.editedSkipped.length, 0, 'sidik lama tidak membaca warna')

  // Tenggat sudah lewat: tidak ada section tanggung yang tertinggal.
  const countBefore = page.children.length
  r = await run({ mode: 'new', deadline: Date.now() - 1 })
  assert.equal(r.aborted, true)
  assert.equal(page.children.length, countBefore)

  // Dua hasil impor asli untuk root yang sama: satu diganti, satu dihapus. Salinan tetap ada.
  await run({ mode: 'new' })
  r = await run({ mode: 'update' })
  assert.equal(r.removed.length, 1)
  assert.ok(page.children.includes(copy))
  assert.equal(page.children.length, 2)

  // Sidik isi pen tercatat di section dan layar, terbaca lewat lookup, dan bisa dicatat tanpa impor (stamp)
  const pl = await payload()
  pl.roots[0].penHash = 'h-root'
  const scr = pl.roots[0].children.find((c) => c.type === 'frame')
  scr.penHash = 'h-scr'
  await ctx.PB.build(pl, { sourceFile: 'demo.pen', mode: 'update', overwriteEdited: true })
  let lk = await ctx.PB.lookup(['ROOT1', scr.id], { sourceFile: 'demo.pen' })
  assert.equal(lk.found.ROOT1[0].penHash, 'h-root')
  assert.equal(lk.found[scr.id][0].penHash, 'h-scr')
  await ctx.PB.stamp([{ id: lk.found[scr.id][0].id, penHash: 'h-baru' }])
  lk = await ctx.PB.lookup([scr.id], { sourceFile: 'demo.pen' })
  assert.equal(lk.found[scr.id][0].penHash, 'h-baru')

  // Subpohon identik dibangun sekali lalu disalin; jumlah layer tetap sama dengan jumlah node pen
  const card = (id, dx = 0) => ({ id, type: 'frame', name: 'Kartu', layout: 'none', width: 200, height: 80, children: [
    { id: id + 'a', type: 'text', content: 'Judul', fontFamily: 'Inter', x: 10 + dx, y: 10 },
    { id: id + 'b', type: 'text', content: 'Isi', fontFamily: 'Inter', x: 10, y: 40 },
    { id: id + 'c', type: 'rectangle', width: 10, height: 10, x: 150, y: 10 },
  ] })
  const rep = { roots: [{ id: 'REP', type: 'frame', name: 'Ulang', layout: 'vertical', width: 400, children: [card('k1'), card('k2'), card('k3', 30)] }], icons: {}, images: {} }
  const rr = await ctx.PB.build(rep, { sourceFile: 'demo.pen', mode: 'new', cacheSession: 's1', cloneRepeats: true })
  assert.equal(rr.nodes, rr.penNodes)
  // k2 sama persis dengan k1 (disalin); k3 punya posisi anak berbeda, jadi harus dibangun sendiri
  assert.equal(rr.timing.clonedLayers, 4)
  const built = page.children.find((c) => c.id === rr.created[0].id)
  assert.equal(built.children.length, 3)
  assert.equal(built.children[2].children[0].x, 40, 'posisi anak k3 tidak tertukar dengan templat')
  built.remove()

  // Rapikan: hanya hasil impor asli yang dipindah, salinan dihitung sebagai desain lain.
  const copyPos = [copy.x, copy.y]
  const a = await ctx.PB.arrange([{ id: 'ROOT1', name: 'Template - Demo', x: 5000, y: 200 }], { sourceFile: 'demo.pen' })
  assert.equal(a.moved.length, 1)
  assert.notEqual(a.moved[0].id, copy.id)
  assert.deepEqual([copy.x, copy.y], copyPos)
  assert.equal(a.otherNodes, 1)
})

test('builder: stroke path ber-viewBox dipasang ke garis, bukan ke frame pembungkus', async () => {
  const pl = { roots: [{ id: 'ICON1', type: 'frame', name: 'Ikon', layout: 'none', width: 24, height: 24, children: [
    { id: 'ICON1p', type: 'path', name: 'Garis', geometry: 'M21 5L3 5M15 12L3 12', viewBox: [0, 0, 24, 24], width: 24, height: 24, stroke: '#909194', strokeWidth: 2 },
  ] }], icons: {}, images: {} }
  const r = await ctx.PB.build(pl, { sourceFile: 'demo.pen', mode: 'new' })
  const root = page.children.find((c) => c.id === r.created[0].id)
  const wrap = root.children[0]
  assert.equal(wrap.type, 'FRAME')
  assert.equal(wrap.strokes.length, 0, 'frame pembungkus tanpa stroke')
  assert.equal(wrap.children[0].strokes.length, 1, 'stroke ada di vektor')
  assert.equal(wrap.children[0].strokeWeight, 2)
  root.remove()
})

test('builder: gradien angular mulai dari atas seperti di pen, bukan dari kanan', async () => {
  const pl = { roots: [{ id: 'ANG1', type: 'frame', name: 'Foto', layout: 'none', width: 80, height: 80, children: [
    { id: 'ANG1e', type: 'ellipse', name: 'Pita', width: 80, height: 80, fill: { type: 'gradient', gradientType: 'angular', rotation: 0,
      colors: [{ color: '#4C7A3600', position: 0 }, { color: '#4C7A36FF', position: 0.5 }, { color: '#4C7A3600', position: 1 }] } },
  ] }], icons: {}, images: {} }
  const r = await ctx.PB.build(pl, { sourceFile: 'demo.pen', mode: 'new' })
  const root = page.children.find((c) => c.id === r.created[0].id)
  const fill = root.children[0].fills[0]
  assert.equal(fill.type, 'GRADIENT_ANGULAR')
  // Titik atas node (0.5, 0) harus jatuh di arah +x dari pusat ruang gradien (posisi 0 di Figma).
  const T = fill.gradientTransform
  const gx = T[0][0] * 0.5 + T[0][1] * 0 + T[0][2], gy = T[1][0] * 0.5 + T[1][1] * 0 + T[1][2]
  assert.ok(Math.abs(gx - 1) < 1e-9 && Math.abs(gy - 0.5) < 1e-9, 'atas node = awal gradien: ' + JSON.stringify(T))
  root.remove()
})

test('builder: update hanya membangun ulang bagian yang berubah, id lain tetap', async () => {
  const card = (id, title) => ({ id, type: 'frame', name: 'Card ' + id, layout: 'vertical', gap: 8, width: 300, height: 'fit_content', children: [
    { id: id + 't', type: 'text', name: 'Title', content: title, fontFamily: 'Inter', fontSize: 16 },
    { id: id + 'r', type: 'rectangle', name: 'Bar', width: 'fill_container', height: 4, fill: '#000000' },
  ] })
  const tree = (quote) => ({ roots: [{ id: 'SEC1', type: 'frame', name: 'Halaman', layout: 'none', width: 2000, height: 1000, children: [
    { id: 'SC1', type: 'frame', name: 'Desktop', x: 0, y: 0, layout: 'vertical', width: 1200, height: 'fit_content', children: [card('A', 'Header'), card('B', quote)] },
    { id: 'SC2', type: 'frame', name: 'Mobile', x: 1300, y: 0, layout: 'vertical', width: 390, height: 'fit_content', children: [card('C', 'Header'), card('D', 'Footer')] },
  ] }], icons: {}, images: {} })
  const r1 = await ctx.PB.build(tree('Testimoni lama'), { sourceFile: 'patch.pen', mode: 'new' })
  const sec = page.children.find((c) => c.id === r1.created[0].id)
  const ids = (n) => [n.id, ...n.findAll().map((x) => x.id)]
  const before = ids(sec)
  const desktop = sec.children[0], mobile = sec.children[1]
  const cardA = desktop.children[0], cardB = desktop.children[1], quoteText = cardB.children[0]
  const mobileIds = ids(mobile)

  const r2 = await ctx.PB.build(tree('Testimoni baru'), { sourceFile: 'patch.pen', mode: 'update' })
  assert.equal(r2.created[0].id, sec.id, 'section tetap')
  assert.equal(r2.created[0].patched, true)
  assert.deepEqual(ids(mobile), mobileIds, 'layar yang tidak berubah tidak disentuh')
  assert.equal(sec.children[0], desktop, 'layar yang berubah diperbarui di tempat')
  assert.equal(desktop.children[0], cardA, 'kartu yang sama dipakai ulang')
  assert.equal(desktop.children[1], cardB, 'kartu yang berubah tetap node yang sama')
  assert.notEqual(cardB.children[0], quoteText, 'hanya teksnya yang dibangun ulang')
  assert.equal(cardB.children[0].characters, 'Testimoni baru')
  assert.equal(r2.nodes, 1, 'satu layer dibangun')
  assert.ok(r2.reusedNodes >= 9)
  assert.equal(ids(sec).length, before.length)

  // Root tanpa sidik (diimpor sebelum fitur ini) tapi isinya bersidik: tetap diperbarui bertahap.
  sec.setPluginData('pk', '')
  const r2b = await ctx.PB.build(tree('Testimoni baru'), { sourceFile: 'patch.pen', mode: 'update' })
  assert.equal(r2b.created[0].patched, true)
  assert.equal(r2b.nodes, 0)
  assert.deepEqual(ids(mobile), mobileIds)

  // Anak dihapus dan ditambah: yang hilang dibuang, yang baru dibangun, urutan mengikuti pen.
  const t3 = tree('Testimoni baru')
  const sc1 = t3.roots[0].children[0]
  sc1.children = [card('E', 'Baru'), sc1.children[0]]
  await ctx.PB.build(t3, { sourceFile: 'patch.pen', mode: 'update' })
  assert.deepEqual(desktop.children.map((c) => c.name), ['Card E', 'Card A'])
  assert.equal(desktop.children[1], cardA)
  assert.equal(cardB.removed, true)

  // patch: false membangun ulang seperti dulu, id section tetap.
  const r4 = await ctx.PB.build(t3, { sourceFile: 'patch.pen', mode: 'update', patch: false })
  assert.equal(r4.created[0].id, sec.id)
  assert.ok(!r4.created[0].patched)
  sec.remove()
})

test('builder: impor lama tanpa sidik per layer diberi sidik tanpa dibangun ulang, lalu update bertahap', async () => {
  const tree = (title) => ({ roots: [{ id: 'OLD1', type: 'frame', name: 'Layar lama', layout: 'vertical', width: 800, height: 'fit_content', children: [
    { id: 'O1', type: 'frame', name: 'Header', layout: 'horizontal', width: 'fill_container', height: 60, children: [{ id: 'O1t', type: 'text', name: 'Logo', content: 'Logo', fontFamily: 'Inter', fontSize: 14 }] },
    { id: 'O2', type: 'frame', name: 'Body', layout: 'vertical', width: 'fill_container', height: 'fit_content', children: [{ id: 'O2t', type: 'text', name: 'Judul', content: title, fontFamily: 'Inter', fontSize: 24 }] },
  ] }], icons: {}, images: {} })
  const r1 = await ctx.PB.build(tree('Lama'), { sourceFile: 'lama.pen', mode: 'new' })
  const scr = page.children.find((c) => c.id === r1.created[0].id)
  // Tiru impor dari versi sebelum sidik per layer: semua sidik dibuang.
  for (const n of [scr, ...scr.findAll()]) n._pd.pk = ''
  const header = scr.children[0], logo = header.children[0]
  scr.name = 'Nama dari Figma'
  const st = await ctx.PB.stampKeys([{ id: scr.id, root: tree('Lama').roots[0] }])
  assert.equal(st.stamped[0].complete, true)
  assert.equal(st.stamped[0].layers, 5)
  const r2 = await ctx.PB.build(tree('Baru'), { sourceFile: 'lama.pen', mode: 'update' })
  assert.equal(r2.created[0].patched, true)
  assert.equal(r2.nodes, 1, 'hanya judul yang dibangun')
  assert.equal(scr.children[0], header)
  assert.equal(header.children[0], logo)
  assert.equal(scr.children[1].children[0].characters, 'Baru')
  assert.equal(scr.name, 'Nama dari Figma', 'nama root dari Figma dipertahankan')
  // Isi yang tidak cocok (layer tambahan di Figma) tidak diberi sidik di frame itu.
  scr.children[1].appendChild(figma.createRectangle())
  const st2 = await ctx.PB.stampKeys([{ id: scr.id, root: tree('Baru').roots[0] }])
  assert.equal(st2.stamped[0].complete, false)
  scr.remove()
})

test('builder: sectionLevels menjadikan root dan baris section bersarang, update bertahap di dalamnya', async () => {
  const row = (id, title, txt) => ({ id, type: 'frame', name: 'Flow row - ' + title, layout: 'vertical', gap: 20, children: [
    { id: id + 't', type: 'text', name: 'Row title', content: title, fontFamily: 'Inter', fontSize: 20 },
    { id: id + 's', type: 'frame', name: 'Screens', layout: 'horizontal', gap: 40, children: [
      { id: id + 'a', type: 'frame', name: 'Screen - 1920', layout: 'vertical', width: 1920, height: 'fit_content', children: [{ id: id + 'at', type: 'text', name: 'Isi', content: txt, fontFamily: 'Inter', fontSize: 16 }] },
    ] },
  ] })
  const tree = (txt) => ({ roots: [{ id: 'LP', type: 'frame', name: 'Landing page', layout: 'vertical', gap: 200, padding: 100, fill: '#444444', children: [row('R1', 'Satu', 'Tetap'), row('R2', 'Dua', txt)] }], icons: {}, images: {} })
  const r1 = await ctx.PB.build(tree('Lama'), { sourceFile: 'sec.pen', mode: 'new', sectionLevels: 2 })
  const root = page.children.find((c) => c.id === r1.created[0].id)
  assert.equal(root.type, 'SECTION')
  assert.deepEqual(root.children.map((c) => c.type + ':' + c.name), ['SECTION:Flow row - Satu', 'SECTION:Flow row - Dua'])
  const row2 = root.children[1]
  assert.deepEqual(row2.children.map((c) => c.type + ':' + c.name), ['TEXT:Row title', 'FRAME:Screens'])
  const screen2 = row2.children[1].children[0]
  const row1Ids = [root.children[0].id, ...root.children[0].findAll().map((x) => x.id)]

  const r2 = await ctx.PB.build(tree('Baru'), { sourceFile: 'sec.pen', mode: 'update' })
  assert.equal(r2.created[0].id, root.id, 'section root tetap')
  assert.equal(root.children[1], row2, 'section baris tetap')
  assert.deepEqual([root.children[0].id, ...root.children[0].findAll().map((x) => x.id)], row1Ids, 'baris yang tidak berubah tidak disentuh')
  assert.equal(row2.children[1].children[0], screen2, 'layar tetap')
  assert.equal(screen2.children[0].characters, 'Baru')
  assert.equal(r2.nodes, 1)
  assert.equal(page.children.filter((c) => c.type === 'FRAME' && c.name === 'Landing page').length, 0, 'frame sementara dibuang')
  root.remove()
})

test('builder: baselineShift mengunci kotak teks dan menggeser tinggi baris', async () => {
  const tree = { roots: [{ id: 'BL', type: 'frame', name: 'Baseline', layout: 'vertical', children: [
    { id: 'BLa', type: 'text', name: 'Geser', content: 'Halo', fontFamily: 'Inter', fontSize: 16, baselineShift: 1 },
    { id: 'BLb', type: 'text', name: 'Tetap', content: 'Halo', fontFamily: 'Inter', fontSize: 16 },
  ] }], icons: {}, images: {} }
  const r = await ctx.PB.build(tree, { sourceFile: 'bl.pen', mode: 'new' })
  const root = page.children.find((c) => c.id === r.created[0].id)
  const [a, b] = root.children
  assert.equal(a.textAutoResize, 'NONE')
  assert.equal(a.textAlignVertical, 'TOP')
  assert.equal(a.lineHeight.unit, 'PIXELS')
  assert.equal(a.lineHeight.value, a.height + 2)
  assert.equal(b.textAutoResize, 'WIDTH_AND_HEIGHT')
  root.remove()
})

test('builder: node ber-comment tidak dihapus atau diganti node baru saat push', async () => {
  const opt = { sourceFile: 'komentar.pen' }
  const byId = (id) => page.findAll((x) => x.id === id)[0]
  let r = await ctx.PB.build(await payload(), { ...opt, mode: 'new' })
  const id = r.created[0].id
  // inPlace=false biasanya membuat node baru (id berubah); node yang punya comment tetap diperbarui di tempat.
  r = await ctx.PB.build(await payload(), { ...opt, mode: 'update', inPlace: false, protect: [id] })
  assert.equal(r.created[0].id, id)
  assert.ok(byId(id))
  // Kembaran hasil impor: yang punya comment tidak dihapus, dicatat di commentKept.
  r = await ctx.PB.build(await payload(), { ...opt, mode: 'new' })
  const dup = r.created[0].id
  r = await ctx.PB.build(await payload(), { ...opt, mode: 'update', protect: [id, dup] })
  assert.equal(r.removed.length, 0)
  assert.equal(r.commentKept.length, 1)
  assert.equal(r.commentKept[0].reason, 'kembaran lama')
  assert.ok(byId(id) && byId(dup))
  // Tanpa comment, kembaran tetap dihapus seperti biasa.
  r = await ctx.PB.build(await payload(), { ...opt, mode: 'update' })
  assert.equal(r.removed.length, 1)
  for (const n of page.children.slice()) if (n._pd.penSource && page.children.includes(n) && (n.id === id || n.id === dup)) n.remove()
})

test('builder: format 2.25, instance varian dan strokeDash jadi layer biasa bergaris putus', async () => {
  const n = await normalize(path.join(here, 'fixtures', 'variants.pen'), ['SCREEN'])
  const r = await ctx.PB.build({ roots: n.roots, icons: {}, images: {} }, { sourceFile: 'variants.pen', mode: 'new' })
  const root = page.children.find((c) => c.id === r.created[0].id)
  const texts = root.findAll((x) => x.type === 'TEXT').map((t) => t.characters)
  assert.deepEqual(texts, ['Kirim', 'Batal', 'Batal kecil', 'Tutup'])
  const box = root.children[4]
  assert.equal(box.type, 'RECTANGLE')
  assert.deepEqual([...box.dashPattern], [6, 3])
  assert.equal(root.findAll((x) => /pen|pencil/i.test(x.name)).length, 0)
  root.remove()
})
