// Comment Figma menempel ke id node (layar atau frame level atas). Plugin tidak bisa membaca comment, jadi server
// membacanya lewat REST API dan mengirim daftar id node ber-comment ke plugin; node itu tidak pernah dihapus saat
// impor, supaya pin comment tidak lepas (Umar, 28 Okt 2026).
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const CACHE = path.join(os.homedir(), '.cache', 'pen-to-figma', 'file-keys.json')

// Terima kunci file atau tautan figma.com (branch dipakai kalau ada).
export function fileKeyOf(input) {
  if (!input) return null
  const s = String(input).trim()
  const b = s.match(/figma\.com\/(?:design|file)\/[0-9a-zA-Z]{22,128}\/branch\/([0-9a-zA-Z]{22,128})/)
  if (b) return b[1]
  const m = s.match(/figma\.com\/(?:design|file)\/([0-9a-zA-Z]{22,128})/)
  if (m) return m[1]
  return /^[0-9a-zA-Z]{22,128}$/.test(s) ? s : null
}

async function readCache(file = CACHE) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return {} }
}

// Plugin publik tidak mendapat figma.fileKey, jadi kunci diingat per nama file Figma begitu sekali diberikan.
export async function rememberedKey(name, file = CACHE) {
  if (!name) return null
  return (await readCache(file))[name] ?? null
}
export async function rememberKey(name, key, file = CACHE) {
  if (!name || !key) return
  const all = await readCache(file)
  if (all[name] === key) return
  all[name] = key
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(all, null, 2))
}

// Token dari FIGMA_TOKEN, atau dari Keychain macOS (service PEN_TO_FIGMA_KEYCHAIN, bawaan "figma-pat").
export function readToken() {
  if (process.env.FIGMA_TOKEN) return Promise.resolve(process.env.FIGMA_TOKEN)
  if (process.platform !== 'darwin') return Promise.resolve(null)
  const service = process.env.PEN_TO_FIGMA_KEYCHAIN || 'figma-pat'
  return new Promise((resolve) => {
    execFile('security', ['find-generic-password', '-s', service, '-a', os.userInfo().username, '-w'], { timeout: 5000 }, (err, out) => {
      resolve(err ? null : String(out).trim() || null)
    })
  })
}

// Id node yang punya comment (yang belum dihapus, termasuk yang sudah resolve supaya riwayatnya tetap di layar).
export function anchorIds(comments) {
  const ids = new Set()
  for (const c of comments ?? []) {
    if (c.deleted_at) continue
    const meta = c.client_meta
    if (meta?.node_id) ids.add(String(meta.node_id))
  }
  return [...ids]
}

export async function commentAnchors(fileKey, { token, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  if (!fileKey) return { checked: false, reason: 'kunci file Figma belum diketahui (isi figmaFile sekali dengan tautan file)' }
  const tk = token ?? (await readToken())
  if (!tk) return { checked: false, reason: 'token Figma tidak ada (FIGMA_TOKEN atau Keychain figma-pat)' }
  try {
    const res = await fetchImpl(`https://api.figma.com/v1/files/${fileKey}/comments`, {
      headers: { 'X-Figma-Token': tk },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { checked: false, reason: `REST comment gagal (${res.status}${body.err ? ': ' + body.err : ''})` }
    const comments = (body.comments ?? []).filter((c) => !c.deleted_at)
    return { checked: true, comments: comments.length, ids: anchorIds(comments) }
  } catch (e) {
    return { checked: false, reason: `REST comment gagal: ${e.message}` }
  }
}
