// Jembatan websocket antara server MCP dan plugin Figma.
// Server pertama yang berhasil membuka port jadi "leader" dan memegang koneksi plugin.
// Sesi Claude lain (port sudah terpakai) jadi "follower": permintaannya diteruskan lewat leader.
import { WebSocketServer, WebSocket } from 'ws'

const MAX_PAYLOAD = 1024 * 1024 * 1024

export class Bridge {
  constructor(port = 3056) {
    this.port = port
    this.role = null // 'leader' | 'follower'
    this.wss = null
    this.plugin = null
    this.pluginInfo = null
    this.leaderSocket = null
    this.pending = new Map() // id -> { resolve, reject, timer, onProgress }
    this.forwarded = new Map() // id dari plugin -> { socket, originalId }
    this.seq = 0
  }

  async ensure() {
    if (this.role === 'leader' && this.wss) return
    if (this.role === 'follower' && this.leaderSocket && this.leaderSocket.readyState === WebSocket.OPEN) return
    try {
      await this.listen()
      this.role = 'leader'
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err
      await this.connectAsFollower()
      this.role = 'follower'
    }
  }

  listen() {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: this.port, maxPayload: MAX_PAYLOAD })
      wss.once('error', reject)
      wss.once('listening', () => {
        wss.on('error', () => {})
        this.wss = wss
        wss.on('connection', (socket) => this.onConnection(socket))
        resolve()
      })
    })
  }

  onConnection(socket) {
    socket.on('message', (data) => {
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.type === 'hello' && msg.role === 'plugin') {
        if (this.plugin && this.plugin !== socket) this.plugin.close()
        this.plugin = socket
        this.pluginInfo = msg.info ?? null
        return
      }
      if (socket === this.plugin) return this.onPluginMessage(msg)
      // Pesan dari follower
      if (msg.type === 'forward') {
        if (!this.plugin || this.plugin.readyState !== WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'response', id: msg.request.id, ok: false, error: PLUGIN_MISSING }))
          return
        }
        const id = `f${++this.seq}`
        this.forwarded.set(id, { socket, originalId: msg.request.id })
        this.plugin.send(JSON.stringify({ ...msg.request, id }))
      }
    })
    socket.on('close', () => {
      if (socket === this.plugin) {
        this.plugin = null
        this.pluginInfo = null
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer)
          p.reject(new Error('Plugin Figma terputus di tengah proses.'))
          this.pending.delete(id)
        }
      }
    })
  }

  onPluginMessage(msg) {
    if (msg.type === 'info') { this.pluginInfo = msg.info; return }
    const fwd = this.forwarded.get(msg.id)
    if (fwd) {
      if (fwd.socket.readyState === WebSocket.OPEN) fwd.socket.send(JSON.stringify({ ...msg, id: fwd.originalId }))
      if (msg.type === 'response') this.forwarded.delete(msg.id)
      return
    }
    this.settle(msg)
  }

  settle(msg) {
    const p = this.pending.get(msg.id)
    if (!p) return
    if (msg.type === 'progress') { p.onProgress?.(msg); return }
    if (msg.type !== 'response') return
    clearTimeout(p.timer)
    this.pending.delete(msg.id)
    if (msg.ok) p.resolve(msg.result)
    else p.reject(new Error(msg.error))
  }

  connectAsFollower() {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.port}`, { maxPayload: MAX_PAYLOAD })
      socket.once('open', () => {
        this.leaderSocket = socket
        socket.on('message', (data) => {
          let msg
          try { msg = JSON.parse(data.toString()) } catch { return }
          this.settle(msg)
        })
        socket.on('close', () => {
          this.leaderSocket = null
          this.role = null
          for (const [id, p] of this.pending) {
            clearTimeout(p.timer)
            p.reject(new Error('Koneksi ke server MCP lain terputus.'))
            this.pending.delete(id)
          }
        })
        resolve()
      })
      socket.once('error', reject)
    })
  }

  pluginConnected() {
    return this.role === 'leader' && this.plugin && this.plugin.readyState === WebSocket.OPEN
  }

  /** Kirim aksi ke plugin dan tunggu jawabannya. */
  async request(action, data = {}, { timeoutMs = 120000, onProgress } = {}) {
    await this.ensure()
    const id = `r${process.pid}-${++this.seq}`
    // Tenggat ikut dikirim: plugin menolak menjalankan permintaan yang gilirannya baru tiba sesudah tenggat.
    // Tanpa itu, permintaan yang sudah dilaporkan gagal di sini masih bisa jalan belakangan dan mengubah file.
    const msg = { type: 'request', id, action, deadline: Date.now() + timeoutMs, ...data }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Plugin tidak menjawab dalam ${Math.round(timeoutMs / 1000)} detik. Figma mungkin sedang sibuk (cek dengan pen_figma_status). Kalau permintaan ini belum mulai dikerjakan, plugin tidak akan menjalankannya lagi.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, onProgress })
      if (this.role === 'leader') {
        if (!this.pluginConnected()) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(new Error(PLUGIN_MISSING))
          return
        }
        this.plugin.send(JSON.stringify(msg))
      } else {
        this.leaderSocket.send(JSON.stringify({ type: 'forward', request: msg }))
      }
    })
  }

  async close() {
    this.wss?.close()
    this.leaderSocket?.close()
  }
}

export const PLUGIN_MISSING =
  'Plugin "Pen to Figma" belum tersambung. Buka Figma desktop, jalankan Plugins → Development → Pen to Figma di file tujuan, dan biarkan panelnya terbuka.'
