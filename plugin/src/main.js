// Sisi sandbox plugin: menerima perintah dari UI (yang tersambung ke server MCP lewat websocket)
// lalu menjalankan PenBuilder. Digabung dengan builder.js oleh build.mjs menjadi code.js.
figma.showUI(__html__, { width: 170, height: 36, themeColors: true, title: 'Pen to Figma' })

function info() {
  var sel = figma.currentPage.selection.map(function (n) { return { id: n.id, name: n.name, type: n.type } })
  return {
    file: figma.root.name,
    page: { id: figma.currentPage.id, name: figma.currentPage.name },
    pages: figma.root.children.map(function (p) { return { id: p.id, name: p.name } }),
    selection: sel,
    build: typeof PEN_BUILD === 'string' ? PEN_BUILD : null,
  }
}

function post(msg) { figma.ui.postMessage(msg) }

figma.on('selectionchange', function () { post({ type: 'info', info: info() }) })
figma.on('currentpagechange', function () { post({ type: 'info', info: info() }) })

var queue = Promise.resolve()

figma.ui.onmessage = function (msg) {
  if (!msg || !msg.type) return
  if (msg.type === 'ui-ready') { post({ type: 'info', info: info() }); return }
  if (msg.type === 'request') {
    // Status dijawab langsung, tidak ikut antre di belakang impor.
    if (msg.action === 'status') { handle(msg); return }
    queue = queue.then(function () { return handle(msg) })
  }
}

// Layar hanya digeser ke hasil kalau diminta, atau kalau hasilnya kecil. Menggeser ke puluhan ribu node memaksa
// Figma menggambar semuanya sekaligus dan bisa membuat aplikasi beku.
var FOCUS_LIMIT = 3000
async function focusOn(ids) {
  var nodes = []
  for (var i = 0; i < ids.length; i++) {
    var n = await figma.getNodeByIdAsync(ids[i])
    if (n) nodes.push(n)
  }
  if (nodes.length) figma.viewport.scrollAndZoomIntoView(nodes)
}

async function handle(msg) {
  var id = msg.id
  try {
    var result
    // Permintaan yang tenggatnya sudah lewat tidak dijalankan: pemanggilnya sudah dianggap gagal, jadi kalau
    // dijalankan belakangan hasilnya mengubah file tanpa ada yang tahu.
    if (msg.deadline && Date.now() > msg.deadline) {
      throw new Error('Permintaan ' + msg.action + ' sudah lewat tenggat saat gilirannya tiba, jadi tidak dijalankan.')
    }
    if (msg.action === 'status') {
      result = info()
    } else if (msg.action === 'import') {
      var opts = msg.opts || {}
      if (opts.replaceSelection) {
        var sel = figma.currentPage.selection
        if (sel.length !== 1) throw new Error('Pilih tepat satu node di Figma untuk diganti (sekarang ' + sel.length + ').')
        opts.mode = 'replace'
        opts.replaceNodeId = sel[0].id
      }
      opts.onProgress = function (n) { post({ type: 'progress', id: id, nodes: n }) }
      opts.deadline = msg.deadline
      result = await PenBuilder.build(msg.payload, opts)
      var wantFocus = opts.focus === true || (opts.focus !== false && result.nodes <= FOCUS_LIMIT)
      result.focused = wantFocus && result.created.length > 0
      if (result.focused) await focusOn(result.created.map(function (c) { return c.id }))
    } else if (msg.action === 'arrange') {
      var aopts = msg.opts || {}
      result = await PenBuilder.arrange(msg.items || [], aopts)
      result.focused = aopts.focus === true && result.moved.length > 0
      if (result.focused) await focusOn(result.moved.map(function (m) { return m.id }))
    } else if (msg.action === 'lookup') {
      result = await PenBuilder.lookup(msg.ids || [], msg.opts || {})
    } else if (msg.action === 'stamp') {
      result = await PenBuilder.stamp(msg.items || [])
    } else if (msg.action === 'focus') {
      var node = await figma.getNodeByIdAsync(msg.nodeId)
      if (!node) throw new Error('Node ' + msg.nodeId + ' tidak ditemukan.')
      figma.viewport.scrollAndZoomIntoView([node])
      result = { id: node.id, name: node.name }
    } else {
      throw new Error('Aksi tidak dikenal: ' + msg.action)
    }
    if (result && typeof result === 'object' && typeof PEN_BUILD === 'string') result.build = PEN_BUILD
    post({ type: 'response', id: id, ok: true, result: result })
  } catch (e) {
    post({ type: 'response', id: id, ok: false, error: e && e.message ? e.message : String(e) })
  }
}
