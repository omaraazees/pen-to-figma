// Menulis test/fixtures/pen-oracles/probes.pen: satu frame kecil per fitur yang diterjemahkan pembangun, untuk uji
// piksel (pen_figma_compare). Jalankan ulang sesudah menambah probe, lalu rekam ulang PNG acuannya dari pen.dev.
//   node test/oracle/make-probes.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(here, '..', 'fixtures', 'pen-oracles')
const W = 240, H = 160
const font = { fontFamily: 'Inter', fontSize: 16, fill: '#111827' }

const probes = [
  ['P01', 'Isian dan sudut', [
    { id: 'P01a', type: 'rectangle', name: 'Kotak', x: 20, y: 20, width: 90, height: 120, fill: '#2563EB', cornerRadius: 16 },
    { id: 'P01b', type: 'rectangle', name: 'Sudut beda', x: 130, y: 20, width: 90, height: 120, fill: '#F59E0B', cornerRadius: [0, 24, 8, 40] },
  ]],
  ['P02', 'Garis dalam tengah luar', [
    { id: 'P02a', type: 'rectangle', name: 'Dalam', x: 20, y: 40, width: 56, height: 80, fill: '#E5E7EB', stroke: '#DC2626', strokeWidth: 6, strokeAlignment: 'inner' },
    { id: 'P02b', type: 'rectangle', name: 'Tengah', x: 92, y: 40, width: 56, height: 80, fill: '#E5E7EB', stroke: '#DC2626', strokeWidth: 6, strokeAlignment: 'center' },
    { id: 'P02c', type: 'rectangle', name: 'Luar', x: 164, y: 40, width: 56, height: 80, fill: '#E5E7EB', stroke: '#DC2626', strokeWidth: 6, strokeAlignment: 'outer' },
  ]],
  ['P03', 'Garis per sisi', [
    { id: 'P03a', type: 'frame', name: 'Kartu', layout: 'none', x: 30, y: 30, width: 180, height: 100, fill: '#FFFFFF', stroke: '#7C3AED', strokeWidth: { top: 0, right: 2, bottom: 8, left: 2 }, cornerRadius: 12 },
  ]],
  ['P04', 'Gradien linear', [
    { id: 'P04a', type: 'rectangle', name: 'Linear', x: 20, y: 20, width: 200, height: 120, cornerRadius: 8, fill: { type: 'gradient', gradientType: 'linear', rotation: 45, colors: [{ color: '#EC4899', position: 0 }, { color: '#6366F1', position: 0.6 }, { color: '#06B6D4', position: 1 }] } },
  ]],
  ['P05', 'Gradien radial', [
    { id: 'P05a', type: 'rectangle', name: 'Radial', x: 20, y: 20, width: 200, height: 120, fill: { type: 'gradient', gradientType: 'radial', center: { x: 0.3, y: 0.4 }, size: { width: 1.2, height: 0.8 }, colors: [{ color: '#FDE68A', position: 0 }, { color: '#B45309', position: 1 }] } },
  ]],
  ['P06', 'Gradien angular', [
    { id: 'P06a', type: 'ellipse', name: 'Angular', x: 50, y: 10, width: 140, height: 140, fill: { type: 'gradient', gradientType: 'angular', colors: [{ color: '#22C55E', position: 0 }, { color: '#3B82F6', position: 0.5 }, { color: '#22C55E', position: 1 }] } },
  ]],
  ['P07', 'Bayangan luar dan dalam', [
    { id: 'P07a', type: 'rectangle', name: 'Luar', x: 24, y: 36, width: 80, height: 80, fill: '#FFFFFF', cornerRadius: 12, effect: { type: 'shadow', shadowType: 'outer', offset: { x: 0, y: 8 }, blur: 16, color: '#0F172A55' } },
    { id: 'P07b', type: 'rectangle', name: 'Dalam', x: 136, y: 36, width: 80, height: 80, fill: '#E0F2FE', cornerRadius: 12, effect: { type: 'shadow', shadowType: 'inner', offset: { x: 4, y: 4 }, blur: 8, color: '#0369A188' } },
  ]],
  ['P08', 'Blur', [
    { id: 'P08a', type: 'ellipse', name: 'Kabur', x: 30, y: 30, width: 100, height: 100, fill: '#F43F5E', effect: { type: 'blur', radius: 12 } },
    { id: 'P08b', type: 'rectangle', name: 'Tajam', x: 150, y: 50, width: 60, height: 60, fill: '#0EA5E9' },
  ]],
  ['P09', 'Auto layout horizontal', [
    { id: 'P09a', type: 'frame', name: 'Baris', x: 16, y: 40, width: 208, layout: 'horizontal', gap: 12, padding: [16, 12], alignItems: 'center', justifyContent: 'space_between', fill: '#F1F5F9', cornerRadius: 10, children: [
      { id: 'P09b', type: 'rectangle', name: 'Ikon', width: 32, height: 32, fill: '#0F766E', cornerRadius: 16 },
      { id: 'P09c', type: 'text', name: 'Label', content: 'Tombol', ...font, fontWeight: '600' },
      { id: 'P09d', type: 'rectangle', name: 'Panah', width: 16, height: 48, fill: '#94A3B8' },
    ] },
  ]],
  ['P10', 'Auto layout vertikal isi penuh', [
    { id: 'P10a', type: 'frame', name: 'Kolom', x: 20, y: 12, width: 200, height: 136, layout: 'vertical', gap: 8, padding: 12, fill: '#FEF3C7', children: [
      { id: 'P10b', type: 'rectangle', name: 'Penuh', width: 'fill_container', height: 24, fill: '#D97706' },
      { id: 'P10c', type: 'rectangle', name: 'Sisa tinggi', width: 'fill_container', height: 'fill_container', fill: '#FBBF24' },
      { id: 'P10d', type: 'rectangle', name: 'Tetap', width: 60, height: 20, fill: '#92400E' },
    ] },
  ]],
  ['P11', 'Teks gaya', [
    { id: 'P11a', type: 'text', name: 'Judul', x: 16, y: 12, content: 'Judul Tebal', ...font, fontSize: 24, fontWeight: '700' },
    { id: 'P11b', type: 'text', name: 'Spasi huruf', x: 16, y: 52, content: 'SPASI HURUF', ...font, fontSize: 12, fontWeight: '500', letterSpacing: 2, fill: '#6B7280' },
    // underline dan strikethrough tidak dipakai: pen.dev (24 Okt 2026) membuangnya saat membaca berkas.
    { id: 'P11c', type: 'text', name: 'Miring', x: 16, y: 76, content: 'Miring biasa', ...font, fontStyle: 'italic' },
    { id: 'P11d', type: 'text', name: 'Merah', x: 16, y: 104, content: 'Teks merah', ...font, fill: '#B91C1C' },
  ]],
  ['P12', 'Teks bungkus dan rata', [
    { id: 'P12a', type: 'text', name: 'Paragraf', x: 20, y: 16, width: 200, textGrowth: 'fixed-width', textAlign: 'center', lineHeight: 1.5, content: 'Paragraf yang cukup panjang supaya terbungkus jadi beberapa baris rata tengah.', ...font, fontSize: 14 },
  ]],
  ['P13', 'Elips busur cincin poligon', [
    { id: 'P13a', type: 'ellipse', name: 'Cincin', x: 12, y: 40, width: 70, height: 70, fill: '#8B5CF6', innerRadius: 0.6 },
    { id: 'P13b', type: 'ellipse', name: 'Busur', x: 88, y: 40, width: 70, height: 70, fill: '#14B8A6', startAngle: 0, sweepAngle: 270 },
    { id: 'P13c', type: 'polygon', name: 'Segi enam', x: 164, y: 40, width: 64, height: 70, fill: '#F97316', polygonCount: 6 },
  ]],
  ['P14', 'Rotasi dan cermin', [
    { id: 'P14a', type: 'rectangle', name: 'Putar', x: 60, y: 60, width: 80, height: 40, fill: '#2563EB', rotation: 30 },
    { id: 'P14b', type: 'path', name: 'Segitiga cermin', x: 150, y: 40, width: 60, height: 80, fill: '#DB2777', flipX: true, geometry: 'M0 0 L60 40 L0 80 Z' },
  ]],
  ['P15', 'Path garis ikon', [
    { id: 'P15a', type: 'path', name: 'Centang', x: 30, y: 30, width: 100, height: 100, viewBox: [0, 0, 24, 24], geometry: 'M4 12 L10 18 L20 6', stroke: '#16A34A', strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round' },
    { id: 'P15b', type: 'path', name: 'Bintang evenodd', x: 140, y: 30, width: 80, height: 80, fillRule: 'evenodd', fill: '#EAB308', geometry: 'M40 0 L52 28 L80 30 L58 48 L66 80 L40 62 L14 80 L22 48 L0 30 L28 28 Z M40 30 L48 40 L40 50 L32 40 Z' },
  ]],
  ['P16', 'Ikon pustaka', [
    { id: 'P16a', type: 'icon', name: 'Ikon lucide', x: 40, y: 40, width: 80, height: 80, library: 'lucide', icon: 'heart', fill: '#E11D48' },
    { id: 'P16b', type: 'icon', name: 'Ikon material', x: 140, y: 50, width: 60, height: 60, library: 'Material Symbols Rounded', icon: 'home', fill: '#1D4ED8' },
  ]],
  ['P17', 'Gambar', [
    { id: 'P17a', type: 'rectangle', name: 'Penuh', x: 16, y: 20, width: 100, height: 120, cornerRadius: 12, fill: { type: 'image', url: './photo.png', mode: 'cover' } },
    { id: 'P17b', type: 'rectangle', name: 'Muat', x: 124, y: 20, width: 100, height: 120, fill: [{ type: 'color', color: '#E5E7EB' }, { type: 'image', url: './photo.png', mode: 'contain', opacity: 0.8 }] },
  ]],
  ['P18', 'Opasitas dan potong', [
    { id: 'P18a', type: 'frame', name: 'Potong', layout: 'none', x: 20, y: 20, width: 120, height: 120, clip: true, fill: '#E0E7FF', cornerRadius: 60, children: [
      { id: 'P18b', type: 'rectangle', name: 'Menjorok', x: 60, y: 60, width: 100, height: 100, fill: '#4F46E5' },
    ] },
    { id: 'P18c', type: 'frame', name: 'Pudar', layout: 'none', x: 150, y: 40, width: 70, height: 80, opacity: 0.4, fill: '#059669', children: [
      { id: 'P18d', type: 'rectangle', name: 'Isi pudar', x: 10, y: 10, width: 50, height: 30, fill: '#FFFFFF', opacity: 0.5 },
    ] },
  ]],
  ['P19', 'Komponen dan override', [
    { id: 'P19c', type: 'frame', name: 'Badge', reusable: true, x: 16, y: 20, layout: 'horizontal', gap: 6, padding: [6, 12], cornerRadius: 999, fill: '#DCFCE7', alignItems: 'center', children: [
      { id: 'P19d', type: 'ellipse', name: 'Titik', width: 8, height: 8, fill: '#16A34A' },
      { id: 'P19e', type: 'text', name: 'Teks', content: 'Aktif', ...font, fontSize: 13, fontWeight: '600', fill: '#166534' },
    ] },
    { id: 'P19f', type: 'ref', ref: 'P19c', name: 'Badge merah', x: 16, y: 70, fill: '#FEE2E2', descendants: { P19d: { fill: '#DC2626' }, P19e: { content: 'Nonaktif', fill: '#991B1B' } } },
    { id: 'P19g', type: 'ref', ref: 'P19c', name: 'Badge ganti isi', x: 16, y: 116, descendants: { P19d: { type: 'rectangle', id: 'P19h', name: 'Kotak', width: 10, height: 10, fill: '#2563EB' } } },
  ]],
  ['P20', 'Variabel dan tema', [
    { id: 'P20a', type: 'frame', name: 'Terang', layout: 'vertical', x: 16, y: 24, width: 96, height: 112, padding: 12, gap: '$gap', fill: '$surface', cornerRadius: 8, theme: { mode: 'light' }, children: [
      { id: 'P20b', type: 'text', name: 'Teks', content: 'Tema', ...font, fill: '$ink' },
      { id: 'P20c', type: 'rectangle', name: 'Aksen', width: 'fill_container', height: 24, fill: '$accent' },
    ] },
    { id: 'P20d', type: 'frame', name: 'Gelap', layout: 'vertical', x: 128, y: 24, width: 96, height: 112, padding: 12, gap: '$gap', fill: '$surface', cornerRadius: 8, theme: { mode: 'dark' }, children: [
      { id: 'P20e', type: 'text', name: 'Teks', content: 'Tema', ...font, fill: '$ink' },
      { id: 'P20f', type: 'rectangle', name: 'Aksen', width: 'fill_container', height: 24, fill: '$accent' },
    ] },
  ]],
]

const children = probes.map(([id, name, kids], i) => ({
  id, type: 'frame', name: 'Probe ' + id.slice(1) + ' - ' + name, layout: 'none',
  x: (i % 5) * (W + 80), y: Math.floor(i / 5) * (H + 80), width: W, height: H, fill: '#FFFFFF', clip: true,
  children: kids,
}))

const doc = {
  version: '2.21',
  themes: { mode: ['light', 'dark'] },
  variables: {
    surface: { type: 'color', value: [{ value: '#F8FAFC', theme: { mode: 'light' } }, { value: '#0F172A', theme: { mode: 'dark' } }] },
    ink: { type: 'color', value: [{ value: '#0F172A', theme: { mode: 'light' } }, { value: '#F8FAFC', theme: { mode: 'dark' } }] },
    accent: { type: 'color', value: [{ value: '#2563EB', theme: { mode: 'light' } }, { value: '#F59E0B', theme: { mode: 'dark' } }] },
    gap: { type: 'number', value: 10 },
  },
  children,
}

fs.writeFileSync(path.join(out, 'probes.pen'), JSON.stringify(doc, null, 2) + '\n')
const manifest = { document: 'probes.pen', scale: 2, threshold: 24, targets: children.map((c) => ({ penNodeId: c.id, name: c.name, maxDifferentPercent: 1 })) }
const mf = path.join(out, 'manifest.json')
// Batas dan catatan yang sudah disetel tangan dipertahankan.
let old = {}
try { old = Object.fromEntries(JSON.parse(fs.readFileSync(mf, 'utf8')).targets.map((t) => [t.penNodeId, t])) } catch {}
manifest.targets = manifest.targets.map((t) => ({ ...t, ...(old[t.penNodeId] ? { maxDifferentPercent: old[t.penNodeId].maxDifferentPercent, note: old[t.penNodeId].note } : {}) }))
fs.writeFileSync(mf, JSON.stringify(manifest, null, 2) + '\n')
console.log(children.length + ' probe ditulis ke ' + path.relative(process.cwd(), out))
