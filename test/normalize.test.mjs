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
  assert.ok(r.warnings.some((w) => w.includes('2.30') && w.includes('2.25')))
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

test('format 2.25: ref ke variants memilih varian yang cocok, strokeDash jadi dashPattern', async () => {
  const file = path.join(path.dirname(fixture), 'variants.pen')
  const r = await normalize(file, ['SCREEN', 'BTN'])
  assert.ok(!r.warnings.some((w) => w.includes('belum dikenal') || w.includes('lebih baru') || w.includes('varian')), r.warnings.join('\n'))
  const [screen, sheet] = r.roots
  const [i1, i2, i3, i4, box] = screen.children
  // Tanpa variant: tiap axis memakai nilai pertamanya (primary, md) -> varian Primary.
  assert.equal(i1.children[0].content, 'Kirim')
  assert.equal(i1.id, 'I1')
  assert.equal(i1.name, 'Button')
  assert.equal(i1.reusable, undefined)
  // kind secondary, size md (default): varian "Secondary sm" tidak cocok, "Secondary" (tanpa axis size) cocok.
  assert.equal(i2.children[0].content, 'Batal')
  assert.equal(i3.children[0].content, 'Batal kecil')
  assert.equal(i3.name, 'Batal kecil')
  assert.equal(i3.variant, undefined)
  // Override descendants berlaku pada varian yang dipilih.
  assert.equal(i4.children[0].content, 'Tutup')
  assert.deepEqual(box.dashPattern, [6, 3])
  assert.equal(box.strokeDash, undefined)
  // Lembar varian di kanvas dibangun sebagai frame biasa.
  assert.equal(sheet.type, 'frame')
  assert.equal(sheet.reusable, undefined)
  assert.deepEqual(sheet.dashPattern, [4, 4])
  assert.equal(sheet.children.length, 2)
})

test('format 2.25: variant yang tidak cocok jatuh ke varian pertama dengan peringatan', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-'))
  const file = path.join(dir, 'v.pen')
  await fs.writeFile(file, JSON.stringify({
    version: '2.25',
    children: [
      { id: 'V', type: 'variants', reusable: { state: ['on', 'off'] }, children: [
        { id: 'ON', type: 'rectangle', reusable: { state: 'on' }, fill: '#00FF00', width: 10, height: 10 },
        { id: 'OFF', type: 'rectangle', reusable: { state: 'off' }, fill: '#FF0000', width: 10, height: 10 },
      ] },
      { id: 'A', type: 'frame', children: [
        { id: 'R1', type: 'ref', ref: 'V', variant: { state: 'off' } },
        { id: 'R2', type: 'ref', ref: 'V', variant: { state: 'rusak' } },
      ] },
    ],
  }))
  const r = await normalize(file, ['A'])
  assert.equal(r.roots[0].children[0].fill, '#FF0000')
  assert.equal(r.roots[0].children[1].fill, '#00FF00')
  assert.ok(r.warnings.some((w) => w.includes('rusak')), r.warnings.join('\n'))
})
