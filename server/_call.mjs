// Pemanggil sekali jalan: node _call.mjs <tool> '<json args>'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const dir = path.dirname(fileURLToPath(import.meta.url))
const [tool, json = '{}'] = process.argv.slice(2)
const client = new Client({ name: 'call', version: '0' })
await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(dir, 'server.mjs')] }))
const r = await client.callTool({ name: tool, arguments: JSON.parse(json) }, undefined, { timeout: 40 * 60 * 1000 })
console.log(r.content.map((c) => c.text).join('\n'))
await client.close()
