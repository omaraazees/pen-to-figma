import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { normalize, parseJsonc, listFrames } from '../server/lib/normalize.mjs'
import { iconUrls } from '../server/lib/assets.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(here, 'fixtures', 'demo.pen')

const find = (node, id) => {
  if (node.id === id) return node
  for (const c of node.children ?? []) {
    const hit = find(c, id)
    if (hit) return hit
  }
  return null
}

test('JSON dengan komentar dan koma gantung', () => {
  assert.deepEqual(parseJsonc('{"a": "x // bukan komentar", /* c */ "b": [1,2,],}'), { a: 'x // bukan komentar', b: [1, 2] })
})

test('library H:, override bersarang, tema, enabled', async () => {
  const r = await normalize(fixture, ['ROOT1'])
  const root = r.roots[0]
  assert.equal(root.x, undefined)

  const card = find(root, 'I1')
  assert.equal(card.type, 'frame')
  assert.equal(card.width, 'fill_container')
  assert.equal(find(card, 'H:title').content, 'Hello Matilda')
  assert.equal(find(card, 'H:title').fill, '#111111')
  assert.equal(find(card, 'P1').content, 'Body text wraps here')
  assert.equal(find(card, 'H:lbl').content, 'Read more')
  assert.equal(find(card, 'R1').library, 'phosphor')
  assert.equal(find(card, 'H:ico'), null)

  const darkBtn = find(root, 'I2')
  assert.equal(darkBtn.fill, '#7CC0FF')
  assert.equal(find(darkBtn, 'H:lbl').content, 'Submit')
  assert.equal(find(card, 'H:cta').fill, '#1688FE')

  assert.equal(find(root, 'HID'), null)
  assert.equal(find(root, 'NOTE'), null)
  assert.equal(find(root, 'SCR').gap, 24)
  assert.equal(find(root, 'MISS').__missing, 'nope')

  assert.ok(path.isAbsolute(find(root, 'IMG').fill.url))
  assert.equal(r.images.size, 1)
  assert.deepEqual([...r.icons].sort(), ['lucide|check||l563', 'phosphor|seal-check-fill|'])
  assert.equal(r.stats.missingRefs, 1)
})

test('node bersarang bisa diimpor langsung dan tetap kena tema leluhur', async () => {
  const r = await normalize(fixture, ['I2'])
  assert.equal(r.roots[0].fill, '#7CC0FF')
})

test('override children dan ganti node di komponen bersarang tingkat dua', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'x.pen')
  await fs.writeFile(file, JSON.stringify({
    version: '2.21',
    children: [
      { id: 'btn', type: 'frame', reusable: true, children: [{ id: 'label', type: 'text', content: 'Submit' }] },
      { id: 'alert', type: 'frame', reusable: true, children: [
        { id: 'message', type: 'text', content: 'This is an alert!' },
        { id: 'ok', type: 'ref', ref: 'btn', descendants: { label: { content: 'OK' } } },
        { id: 'cancel', type: 'ref', ref: 'btn', descendants: { label: { content: 'Cancel' } } },
      ] },
      { id: 'save', type: 'ref', ref: 'alert', x: 10, y: 20, descendants: {
        message: { content: 'Unsaved' },
        'ok/label': { content: 'Save' },
        'cancel/label': { id: 'ic', type: 'icon', library: 'lucide', icon: 'x' },
      } },
    ],
  }))
  const r = await normalize(file, ['save'])
  const s = r.roots[0]
  assert.equal(find(s, 'message').content, 'Unsaved')
  assert.equal(find(find(s, 'ok'), 'label').content, 'Save')
  assert.equal(find(find(s, 'cancel'), 'ic').type, 'icon')
  assert.equal(find(find(s, 'cancel'), 'label'), null)
})

test('layoutPosition absolute di akar komponen tidak ikut ke instance', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'x.pen')
  await fs.writeFile(file, JSON.stringify({
    version: '2.21',
    children: [
      { id: 'badge', type: 'frame', reusable: true, layoutPosition: 'absolute', x: 0, y: 0, width: 37, height: 48 },
      { id: 'row', type: 'frame', width: 254, height: 48, children: [
        { id: 'val', type: 'text', content: 'Emily', width: 'fill_container' },
        { id: 'ok', type: 'ref', ref: 'badge' },
        { id: 'pinned', type: 'ref', ref: 'badge', layoutPosition: 'absolute', x: 5, y: 6 },
      ] },
    ],
  }))
  const r = await normalize(file, ['row'])
  const ok = find(r.roots[0], 'ok')
  assert.equal(ok.layoutPosition, undefined)
  assert.equal(ok.x, undefined)
  const pinned = find(r.roots[0], 'pinned')
  assert.equal(pinned.layoutPosition, 'absolute')
  assert.equal(pinned.x, 5)
})

test('daftar node', async () => {
  const l = await listFrames(fixture, 'SCR')
  assert.ok(l.items.some((i) => i.id === 'I1'))
})

test('URL ikon', () => {
  assert.match(iconUrls('phosphor', 'SealCheck', 700)[0], /assets\/bold\/seal-check-bold\.svg$/)
  assert.match(iconUrls('Material Symbols Rounded', 'arrow_back', 300)[0], /materialsymbolsrounded\/arrow_back\/wght300\/24px\.svg$/)
  assert.match(iconUrls('Material Symbols Rounded', 'arrow_back', 300)[1], /svg-300@.*\/rounded\/arrow_back\.svg$/)
  // Tanpa weight: bobot 200 seperti pen.dev. Bobot 400 memakai varian default.
  assert.match(iconUrls('Material Symbols Outlined', 'home')[0], /materialsymbolsoutlined\/home\/wght200\/24px\.svg$/)
  assert.match(iconUrls('Material Symbols Sharp', 'star_fill', 400)[0], /materialsymbolssharp\/star\/fill1\/24px\.svg$/)
  assert.match(iconUrls('lucide', 'chevron-down')[0], /lucide-static@.*\/chevron-down\.svg$/)
})

test('peringatan versi baru, tipe dan properti yang belum dikenal', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'v.pen')
  await fs.writeFile(file, JSON.stringify({
    version: '2.30',
    children: [{ id: 'A', type: 'frame', glassEffect: 3, children: [{ id: 'B', type: 'hologram' }] }],
  }))
  const r = await normalize(file, ['A'])
  assert.ok(r.warnings.some((w) => w.includes('2.30') && w.includes('2.26')))
  assert.ok(r.warnings.some((w) => w.includes('glassEffect')))
  assert.ok(r.warnings.some((w) => w.includes('hologram')))
  const ok = await normalize(fixture, ['ROOT1'])
  assert.ok(!ok.warnings.some((w) => w.includes('belum dikenal') || w.includes('lebih baru')), ok.warnings.join('\n'))
})

test('format 2.22: note dengan color dilewati tanpa peringatan', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'n.pen')
  await fs.writeFile(file, JSON.stringify({
    version: '2.22',
    children: [{ id: 'A', type: 'frame', width: 100, height: 100, children: [
      { id: 'N', type: 'note', width: 50, height: 50, color: '#FEE484' },
      { id: 'T', type: 'text', content: 'hai' },
    ] }],
  }))
  const r = await normalize(file, ['A'])
  assert.ok(!r.warnings.some((w) => w.includes('belum dikenal') || w.includes('lebih baru')), r.warnings.join('\n'))
  assert.deepEqual(r.roots[0].children.map((c) => c.id), ['T'])
})

// ── Format 2.26: halaman, variants, strokeDash ───────────────────────────────

const v226 = {
  version: '2.26',
  children: [
    { type: 'page', id: 'P1', name: 'Halaman 1', children: [
      { id: 'S1', type: 'frame', x: 0, y: 0, width: 200, height: 100, children: [
        { id: 'R1', type: 'ref', ref: 'BTN', variant: { size: 'large' } },
        { id: 'R2', type: 'ref', ref: 'BTN' },
        { id: 'R3', type: 'ref', ref: 'BTN', variant: { tone: 'danger', size: 'small' }, descendants: { L3: { content: 'Hapus' } } },
        { id: 'D1', type: 'rectangle', width: 20, height: 20, stroke: '#000', strokeWidth: 1, strokeDash: [4, 2] },
      ] },
      { id: 'BTN', type: 'variants', name: 'Button', x: 0, y: 300, reusable: { size: ['small', 'large'], tone: ['primary', 'danger'] }, children: [
        { id: 'VS', type: 'frame', name: 'small', reusable: { size: 'small', tone: 'primary' }, width: 40, height: 20, children: [{ id: 'L1', type: 'text', content: 'S' }] },
        { id: 'VL', type: 'frame', name: 'large', reusable: { size: 'large' }, width: 80, height: 40, children: [{ id: 'L2', type: 'text', content: 'L' }] },
        { id: 'G', type: 'group', children: [
          { id: 'VD', type: 'frame', name: 'danger', reusable: { size: 'small', tone: 'danger' }, width: 40, height: 20, children: [{ id: 'L3', type: 'text', content: 'D' }] },
        ] },
      ] },
    ] },
    { type: 'page', id: 'P2', name: 'Halaman 2', children: [
      { id: 'S2', type: 'frame', x: 0, y: 0, width: 50, height: 50, reusable: true },
    ] },
  ],
}

async function write226() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'v226.pen')
  await fs.writeFile(file, JSON.stringify(v226))
  return file
}

test('format 2.26: halaman diratakan, id halaman memilih anaknya', async () => {
  const file = await write226()
  const list = await listFrames(file)
  assert.deepEqual(list.items.map((i) => [i.id, i.page]), [['S1', 'Halaman 1'], ['BTN', 'Halaman 1'], ['S2', 'Halaman 2']])
  const inner = await listFrames(file, 'P2')
  assert.deepEqual(inner.items.map((i) => i.id), ['S2'])
  const r = await normalize(file, ['P1'])
  assert.deepEqual(r.roots.map((n) => n.id), ['S1', 'BTN'])
  assert.ok(!r.warnings.some((w) => w.includes('belum dikenal') || w.includes('lebih baru') || w.includes('halaman')), r.warnings.join('\n'))
  const both = await normalize(file, ['S1', 'S2'])
  assert.ok(both.warnings.some((w) => w.includes('2 halaman')))
  // reusable boolean tetap ada (kunci layer lama tidak berubah)
  assert.equal(both.roots[1].reusable, true)
})

test('format 2.26: ref ke variants memilih varian, strokeDash jadi dashPattern', async () => {
  const file = await write226()
  const r = await normalize(file, ['S1', 'BTN'])
  const s1 = r.roots[0]
  const [r1, r2, r3, d1] = s1.children
  assert.equal(r1.width, 80) // size large, tone default primary; VL tidak menyebut tone jadi cocok
  assert.equal(r1.children[0].content, 'L')
  assert.equal(r1.name, 'Button')
  assert.equal(r2.width, 40) // default: small + primary
  assert.equal(r2.children[0].content, 'S')
  assert.equal(r3.children[0].content, 'Hapus') // varian di dalam group, override descendants berlaku
  assert.equal(r1.variant, undefined)
  assert.deepEqual(d1.dashPattern, [4, 2])
  assert.equal(d1.strokeDash, undefined)
  const set = r.roots[1]
  assert.equal(set.type, 'frame')
  assert.equal(set.reusable, undefined)
  assert.equal(set.children[0].reusable, undefined)
  assert.equal(set.children.length, 3)
  assert.ok(!r.warnings.some((w) => w.includes('belum dikenal') || w.includes('Varian')), r.warnings.join('\n'))
})

test('format 2.26: varian yang tidak ada memakai varian pertama dengan peringatan', async () => {
  const doc = structuredClone(v226)
  doc.children[0].children[0].children = [{ id: 'RX', type: 'ref', ref: 'BTN', variant: { size: 'huge' } }]
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'x.pen')
  await fs.writeFile(file, JSON.stringify(doc))
  const r = await normalize(file, ['S1'])
  assert.equal(r.roots[0].children[0].children[0].content, 'S')
  assert.ok(r.warnings.some((w) => w.includes('huge')))
})
