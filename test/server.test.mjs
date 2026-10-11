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
    env: { ...process.env, PEN_TO_FIGMA_PORT: PORT },
    stderr: 'ignore',
  })
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(transport)
  return client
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
          ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { file: 'Untitled', page: { id: '0:1', name: 'Page 1' }, selection: [] } }))
        } else if (msg.action === 'import') {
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
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ['pen_figma_focus', 'pen_figma_status', 'pen_import', 'pen_list'])

    const list = parse(await follower.callTool({ name: 'pen_list', arguments: { file: fixture } }))
    assert.equal(list.items[0].id, 'ROOT1')

    const st = await leader.callTool({ name: 'pen_figma_status', arguments: {} })
    assert.ok(!st.isError, st.content[0].text)
    assert.equal(parse(st).file, 'Untitled')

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
