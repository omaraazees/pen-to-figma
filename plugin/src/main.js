// Sisi sandbox plugin: menerima perintah dari UI (yang tersambung ke server MCP lewat websocket)
// lalu menjalankan PenBuilder. Digabung dengan builder.js oleh build.mjs menjadi code.js.
figma.showUI(__html__, { width: 200, height: 56, themeColors: true, title: 'Pen to Figma' })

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
    queue = queue.then(function () { return handle(msg) })
  }
}

async function handle(msg) {
  var id = msg.id
  try {
    var result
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
      result = await PenBuilder.build(msg.payload, opts)
      if (result.created.length) {
        var nodes = []
        for (var i = 0; i < result.created.length; i++) {
          var n = await figma.getNodeByIdAsync(result.created[i].id)
          if (n) nodes.push(n)
        }
        if (nodes.length) figma.viewport.scrollAndZoomIntoView(nodes)
      }
    } else if (msg.action === 'arrange') {
      result = await PenBuilder.arrange(msg.items || [], msg.opts || {})
      if (result.moved.length) {
        var movedNodes = []
        for (var j = 0; j < result.moved.length; j++) {
          var mn = await figma.getNodeByIdAsync(result.moved[j].id)
          if (mn) movedNodes.push(mn)
        }
        if (movedNodes.length) figma.viewport.scrollAndZoomIntoView(movedNodes)
      }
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
