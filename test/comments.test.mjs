// Pembacaan comment Figma (REST) untuk melindungi node ber-comment saat impor.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileKeyOf, anchorIds, commentAnchors, rememberKey, rememberedKey } from '../server/lib/comments.mjs'

const KEY = 'pIkmywk6DeIlkHUf1dbtmJ'

test('comments: kunci file dari tautan, tautan branch, atau kunci langsung', () => {
  assert.equal(fileKeyOf(`https://www.figma.com/design/${KEY}/Resumedone--A-B-test?node-id=39516-2`), KEY)
  assert.equal(fileKeyOf(`https://www.figma.com/design/${KEY}/branch/abcdefghijklmnopqrstuv/Nama`), 'abcdefghijklmnopqrstuv')
  assert.equal(fileKeyOf(KEY), KEY)
  assert.equal(fileKeyOf('bukan kunci'), null)
  assert.equal(fileKeyOf(undefined), null)
})

test('comments: id node diambil dari client_meta, yang terhapus dilewati', () => {
  const ids = anchorIds([
    { client_meta: { node_id: '1:2' } },
    { client_meta: { node_id: '1:2' } },
    { client_meta: { node_id: '3:4' }, resolved_at: '2026-10-28' },
    { client_meta: { node_id: '5:6' }, deleted_at: '2026-10-28' },
    { client_meta: { x: 10, y: 20 } },
  ])
  assert.deepEqual(ids.sort(), ['1:2', '3:4'])
})

test('comments: REST dibaca dengan token; gagal dilaporkan tanpa melempar', async () => {
  let seen = null
  const ok = await commentAnchors(KEY, {
    token: 't',
    fetchImpl: async (url, init) => { seen = { url, init }; return { ok: true, json: async () => ({ comments: [{ client_meta: { node_id: '39516:979' } }] }) } },
  })
  assert.deepEqual(ok, { checked: true, comments: 1, ids: ['39516:979'] })
  assert.ok(seen.url.endsWith(`/v1/files/${KEY}/comments`))
  assert.equal(seen.init.headers['X-Figma-Token'], 't')

  const expired = await commentAnchors(KEY, { token: 't', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ err: 'Token has expired' }) }) })
  assert.equal(expired.checked, false)
  assert.match(expired.reason, /401/)

  const noKey = await commentAnchors(null, { token: 't' })
  assert.equal(noKey.checked, false)
})

test('comments: kunci file diingat per nama file Figma', async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'p2f-')), 'keys.json')
  assert.equal(await rememberedKey('Resumedone  A/B test', file), null)
  await rememberKey('Resumedone  A/B test', KEY, file)
  assert.equal(await rememberedKey('Resumedone  A/B test', file), KEY)
})
