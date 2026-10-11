#!/usr/bin/env node
// Server MCP "pen-to-figma": membaca dokumen .pen dari disk lalu menyuruh plugin Figma
// "Pen to Figma" (terbuka di Figma desktop) membangun layernya. Gratis, tanpa kuota.
import os from 'node:os'
import path from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { normalize, listFrames } from './lib/normalize.mjs'
import { fetchIcons, readImages } from './lib/assets.mjs'
import { Bridge } from './lib/bridge.mjs'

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

const server = new McpServer({ name: 'pen-to-figma', version: '0.1.0' })

server.registerTool(
  'pen_figma_status',
  {
    title: 'Status plugin Figma',
    description:
      'Cek apakah plugin "Pen to Figma" tersambung, file dan page Figma yang sedang terbuka, daftar page, dan node yang sedang dipilih (untuk mode replace).',
    inputSchema: {},
  },
  async () => {
    try {
      await waitForPlugin()
      const info = await bridge.request('status', {}, { timeoutMs: 10000 })
      return text({ connected: true, bridgeRole: bridge.role, ...info })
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
      'Membaca file .pen dan menampilkan node level atas (atau anak dari parentId): id, nama, tipe, posisi, ukuran. Pakai untuk menemukan id root/frame yang akan diimpor. Tidak butuh plugin.',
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

server.registerTool(
  'pen_import',
  {
    title: 'Impor node .pen ke Figma',
    description: [
      'Mengimpor satu atau beberapa node dari file .pen ke file Figma yang sedang terbuka (lewat plugin Pen to Figma).',
      'Library imports (alias seperti H:), komponen dan override, variabel, tema, ikon, dan gambar diselesaikan otomatis.',
      'Mode "new": hasil ditaruh di kanan semua isi page dengan jarak 600 px. Root frame tanpa layout yang berisi anak dijadikan Section (asSection).',
      'Mode "replace": mengganti satu node Figma (replaceNodeId, atau replaceSelection=true untuk node yang sedang dipilih) di posisi dan urutan yang sama; nama lama dipertahankan kecuali keepName=false.',
      'Nama layer tidak pernah diberi tambahan "pen.dev" atau nama tool.',
    ].join(' '),
    inputSchema: {
      file: z.string().describe('Path file .pen, boleh diawali ~/'),
      nodeIds: z.array(z.string()).min(1).describe('Id node pen yang diimpor (root atau frame mana pun)'),
      mode: z.enum(['new', 'replace']).default('new'),
      replaceNodeId: z.string().optional().describe('Id node Figma yang diganti (mode replace)'),
      replaceSelection: z.boolean().optional().describe('Ganti node yang sedang dipilih di Figma'),
      pageId: z.string().optional().describe('Id page Figma tujuan; default page yang sedang terbuka'),
      asSection: z.boolean().optional().describe('Paksa root jadi Section (true) atau Frame (false); default otomatis'),
      keepName: z.boolean().optional().describe('Mode replace: pakai nama node lama (default true)'),
      fallbackFamily: z.string().optional().describe('Font pengganti kalau font pen tidak terpasang (default Inter)'),
    },
  },
  async (args, extra) => {
    try {
      const file = expand(args.file)
      const norm = await normalize(file, args.nodeIds)
      if (!norm.roots.length) return fail(['Tidak ada node yang bisa diimpor.', ...norm.warnings].join('\n'))
      const [ic, im] = await Promise.all([fetchIcons(norm.icons), readImages(norm.images)])
      await waitForPlugin()
      const opts = {
        mode: args.replaceSelection ? 'replace' : args.mode,
        replaceNodeId: args.replaceNodeId,
        replaceSelection: args.replaceSelection,
        pageId: args.pageId,
        asSection: args.asSection,
        keepName: args.keepName,
        fallbackFamily: args.fallbackFamily,
      }
      if (opts.mode === 'replace' && !opts.replaceNodeId && !opts.replaceSelection) {
        return fail('Mode replace butuh replaceNodeId atau replaceSelection=true.')
      }
      const progressToken = extra?._meta?.progressToken
      const result = await bridge.request(
        'import',
        { payload: { roots: norm.roots, icons: ic.icons, images: im.images }, opts },
        {
          timeoutMs: 15 * 60 * 1000,
          onProgress: (m) => {
            if (progressToken !== undefined) {
              extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: m.nodes } }).catch(() => {})
            }
          },
        },
      )
      const warnings = [...norm.warnings]
      if (ic.failed.length) warnings.push(`Ikon gagal diambil: ${ic.failed.join(', ')}`)
      if (im.failed.length) warnings.push(`Gambar tidak terbaca: ${im.failed.map((u) => path.basename(u)).join(', ')}`)
      warnings.push(...(result.warnings ?? []))
      return text({
        created: result.created,
        figmaNodesCreated: result.nodes,
        penNodes: norm.stats.nodes,
        page: result.page,
        warnings,
      })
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
