// Uji ujung ke ujung: dua server MCP (leader + follower) dan plugin palsu lewat websocket.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverDir = path.join(here, '..', 'server')
const require = createRequire(path.join(serverDir, 'package.json'))
const { Client } = await import(require.resolve('@modelcontextprotocol/sdk/client/index.js'))
const { StdioClientTransport } = await import(require.resolve('@modelcontextprotocol/sdk/client/stdio.js'))
const WebSocket = (await import(require.resolve('ws'))).default

const PORT = String(30000 + Math.floor(Math.random() * 20000))
const fixture = path.join(here, 'fixtures', 'demo.pen')

async function startClient() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(serverDir, 'server.mjs')],
    env: { ...process.env, PEN_TO_FIGMA_PORT: PORT, PEN_TO_FIGMA_CHUNK: '12' },
    stderr: 'ignore',
  })
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(transport)
  return client
}

const BUILD = (await import('node:fs')).readFileSync(path.join(here, '..', 'plugin', 'code.js'), 'utf8').match(/PEN_BUILD = '([0-9a-f]+)'/)[1]
const hashes = new Map()
function remember(roots) {
  for (const r of roots) {
    if (r.penHash) hashes.set(r.id, r.penHash)
    for (const c of r.children ?? []) if (c.penHash) hashes.set(c.id, c.penHash)
  }
}

function fakePlugin(received) {
  return new Promise((resolve, reject) => {
    const tryConnect = (n) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}`)
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'hello', role: 'plugin', info: { file: 'Untitled', page: { id: '0:1', name: 'Page 1' }, selection: [] } }))
        resolve(ws)
      })
      ws.on('error', () => (n > 0 ? setTimeout(() => tryConnect(n - 1), 200) : reject(new Error('plugin tidak bisa tersambung'))))
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString())
        received.push(msg)
        if (msg.action === 'status') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { file: 'Untitled', page: { id: '0:1', name: 'Page 1' }, selection: [], build: BUILD } }))
        } else if (msg.action === 'cachedImages') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { have: [] } }))
        } else if (msg.action === 'lookup') {
          const found = Object.fromEntries(msg.ids.map((id) => [id, hashes.has(id) ? [{ id: '9:' + id, name: id, penHash: hashes.get(id), edited: false }] : []]))
          ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { found, page: { id: '0:1', name: 'Page 1' } } }))
        } else if (msg.action === 'stamp') {
          ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { stamped: msg.items.map((i) => i.id) } }))
        } else if (msg.action === 'arrange') {
          ws.send(JSON.stringify({
            type: 'response', id: msg.id, ok: true,
            result: { moved: msg.items.map((i) => ({ id: '9:9', name: i.name, x: i.x, y: i.y })), skipped: [], notInFigma: [], page: { id: '0:1', name: 'Page 1' } },
          }))
        } else if (msg.action === 'import') {
          remember(msg.payload.roots)
          ws.send(JSON.stringify({ type: 'progress', id: msg.id, nodes: 5 }))
          ws.send(JSON.stringify({
            type: 'response', id: msg.id, ok: true,
            result: { created: [{ id: '9:9', name: msg.payload.roots[0].name, type: 'SECTION' }], nodes: 16, warnings: [], page: { id: '0:1', name: 'Page 1' } },
          }))
        }
      })
    }
    tryConnect(25)
  })
}

const parse = (res) => JSON.parse(res.content[0].text)

test('leader, follower, dan plugin palsu', async () => {
  const leader = await startClient()
  const received = []
  let plugin, follower
  try {
    plugin = await fakePlugin(received)
    follower = await startClient()
    const tools = await leader.listTools()
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ['pen_figma_arrange', 'pen_figma_check', 'pen_figma_compare', 'pen_figma_focus', 'pen_figma_status', 'pen_fonts', 'pen_import', 'pen_list', 'pen_render', 'pen_sync'])

    const list = parse(await follower.callTool({ name: 'pen_list', arguments: { file: fixture } }))
    assert.equal(list.items[0].id, 'ROOT1')

    const st = await leader.callTool({ name: 'pen_figma_status', arguments: {} })
    assert.ok(!st.isError, st.content[0].text)
    assert.equal(parse(st).file, 'Untitled')
    assert.equal(parse(st).pluginStale, undefined)

    // Impor lewat follower (diteruskan leader ke plugin)
    const imp = await follower.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1'] } })
    assert.ok(!imp.isError, imp.content[0].text)
    const out = parse(imp)
    assert.equal(out.created[0].name, 'Template - Demo')
    assert.ok(out.warnings.some((w) => w.includes('nope')))

    const req = received.find((m) => m.action === 'import')
    assert.equal(req.payload.roots[0].id, 'ROOT1')
    const img = Object.values(req.payload.images)[0]
    assert.match(img, /^data:image\/png;base64,/)
    assert.equal(req.opts.mode, 'new')
    // Tiap permintaan membawa tenggat, supaya plugin tidak menjalankannya sesudah pemanggil menyerah
    assert.ok(req.deadline > Date.now() && req.deadline < Date.now() + 16 * 60 * 1000)

    // Susunan kanvas pen: posisi root ikut dikirim saat impor, dan bisa dirapikan belakangan
    const penPos = await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1'], arrange: 'pen' } })
    assert.ok(!penPos.isError, penPos.content[0].text)
    const withPos = received.filter((m) => m.action === 'import').pop()
    assert.deepEqual(withPos.opts.positions.ROOT1, { x: 5000, y: 200 })

    const arr = await follower.callTool({ name: 'pen_figma_arrange', arguments: { file: fixture } })
    assert.ok(!arr.isError, arr.content[0].text)
    assert.deepEqual(parse(arr).moved[0], { id: '9:9', name: 'Template - Demo', x: 5000, y: 200 })
    assert.deepEqual(received.find((m) => m.action === 'arrange').items[0], { id: 'ROOT1', name: 'Template - Demo', x: 5000, y: 200 })

    // Font yang tidak ada di Figma diperingatkan, dan fontMap menggantinya sebelum dikirim ke plugin
    assert.deepEqual(out.fontsNotInFigma, ['Inter Tight'])
    assert.ok(out.warnings[0].includes('Font tidak ada di Figma') || out.warnings[1].includes('Font tidak ada di Figma'))
    const fontsOnly = parse(await follower.callTool({ name: 'pen_fonts', arguments: { file: fixture } }))
    assert.equal(fontsOnly.fonts.find((f) => f.family === 'Inter Tight').inFigma, false)
    assert.equal(fontsOnly.fonts.find((f) => f.family === 'Inter').inFigma, true)
    const mapped = await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1'], fontMap: { 'Inter Tight': 'Inter' } } })
    assert.deepEqual(parse(mapped).fontsNotInFigma, [])
    const sentTexts = JSON.stringify(received.filter((m) => m.action === 'import').pop().payload.roots)
    assert.ok(!sentTexts.includes('Inter Tight'))

    // pen_sync: belum pernah diimpor (plugin palsu belum punya sidik untuk layar) lalu sesudah impor tidak ada yang berubah
    hashes.clear()
    let sync = parse(await follower.callTool({ name: 'pen_sync', arguments: { file: fixture, nodeIds: ['ROOT1'], dryRun: true } }))
    assert.deepEqual(sync.notInFigma.map((x) => x.id), ['SCR'])
    await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1'] } })
    sync = parse(await follower.callTool({ name: 'pen_sync', arguments: { file: fixture, nodeIds: ['ROOT1'], dryRun: true } }))
    assert.equal(sync.unchanged, 1)
    assert.equal(sync.changed.length, 0)
    // Sidik layar sama, entah layar diimpor sebagai bagian section atau sendirian
    const viaSection = hashes.get('SCR')
    await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['SCR'] } })
    assert.equal(hashes.get('SCR'), viaSection)
    // Sidik berubah: layar itu saja yang diimpor
    hashes.set('SCR', 'beda')
    const importsBefore = received.filter((m) => m.action === 'import').length
    sync = parse(await follower.callTool({ name: 'pen_sync', arguments: { file: fixture, nodeIds: ['ROOT1'] } }))
    assert.deepEqual(sync.changed.map((x) => x.id), ['SCR'])
    const last = received.filter((m) => m.action === 'import')
    assert.equal(last.length, importsBefore + 1)
    assert.deepEqual(last.at(-1).payload.roots.map((r) => r.id), ['SCR'])
    assert.equal(last.at(-1).opts.onlyExisting, true)

    // Impor besar dipecah: dua root (17 dan 13 node) dengan batas 12 node jadi dua kiriman, hasilnya digabung
    const nImports = received.filter((m) => m.action === 'import').length
    const two = parse(await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1', 'SCR'] } }))
    assert.equal(received.filter((m) => m.action === 'import').length, nImports + 2)
    assert.equal(two.timing.chunks, 2)
    assert.equal(two.created.length, 2)

    // Mode update diteruskan apa adanya; pencarian padanan dikerjakan plugin
    const upd = await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1'], mode: 'update' } })
    assert.ok(!upd.isError, upd.content[0].text)
    assert.equal(received.filter((m) => m.action === 'import').pop().opts.mode, 'update')

    // Mode replace tanpa target ditolak
    const bad = await leader.callTool({ name: 'pen_import', arguments: { file: fixture, nodeIds: ['ROOT1'], mode: 'replace' } })
    assert.ok(bad.isError)
  } finally {
    plugin?.close()
    await follower?.close()
    await leader.close()
  }
})

test('tanpa plugin: pesan jelas', async () => {
  const client = await startClient()
  try {
    const res = await client.callTool({ name: 'pen_figma_status', arguments: {} })
    assert.ok(res.isError)
    assert.match(res.content[0].text, /Pen to Figma/)
  } finally {
    await client.close()
  }
})
