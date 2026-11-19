// Sisi sandbox plugin: menerima perintah dari UI (yang tersambung ke server MCP lewat websocket)
// lalu menjalankan PenBuilder. Digabung dengan builder.js oleh build.mjs menjadi code.js.
figma.showUI(__html__, { width: 264, height: 132, themeColors: true, title: 'Pen to Figma' })

function info() {
  var sel = figma.currentPage.selection.map(function (n) { return { id: n.id, name: n.name, type: n.type } })
  return {
    file: figma.root.name,
    // Kunci file Figma (untuk tautan dan alat lain); hanya tersedia untuk plugin pengembangan atau privat.
    fileKey: (function () { try { return figma.fileKey || null } catch (e) { return null } })(),
    page: { id: figma.currentPage.id, name: figma.currentPage.name },
    pages: figma.root.children.map(function (p) { return { id: p.id, name: p.name } }),
    selection: sel,
    build: typeof PEN_BUILD === 'string' ? PEN_BUILD : null,
  }
}

function post(msg) { figma.ui.postMessage(msg) }

// Sidik tata letak: tipe, nama, posisi, ukuran (dibulatkan setengah piksel), panjang teks, dan keterlihatan setiap
// layer, dalam urutan pohon. Dipakai untuk memastikan perubahan pembangun tidak menggeser apa pun.
function layoutSignature(root) {
  function fnv(s, h) { h = h >>> 0; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 } return h >>> 0 }
  function r(v) { return Math.round(v * 2) / 2 }
  function entry(x) { return x.type + '|' + x.name + '|' + r(x.x) + '|' + r(x.y) + '|' + r(x.width) + '|' + r(x.height) + '|' + (x.type === 'TEXT' ? x.characters.length : '') + '|' + (x.visible ? 1 : 0) }
  var n = 0, h = 2166136261
  function walk(x) { n++; h = fnv(entry(x), h); if ('children' in x) for (var i = 0; i < x.children.length; i++) walk(x.children[i]) }
  walk(root)
  var kids = [], kidInfo = []
  if ('children' in root) for (var k = 0; k < root.children.length; k++) {
    var c = root.children[k], hh = 2166136261
    var w2 = function (x) { hh = fnv(entry(x), hh); if ('children' in x) for (var j = 0; j < x.children.length; j++) w2(x.children[j]) }
    w2(c)
    kids.push(c.name + ':' + hh)
    var pk = ''
    try { pk = c.getPluginData('pk') || '' } catch (e) {}
    kidInfo.push({ id: c.id, name: c.name, type: c.type, w: c.width, h: c.height, pk: pk })
  }
  var rootPk = ''
  try { rootPk = root.getPluginData('pk') || '' } catch (e) {}
  return { name: root.name, w: root.width, h: root.height, n: n, sig: h, pk: rootPk, kids: kids, kidInfo: kidInfo }
}

figma.on('selectionchange', function () { post({ type: 'info', info: info() }) })
figma.on('currentpagechange', function () { post({ type: 'info', info: info() }) })

var queue = Promise.resolve()

figma.ui.onmessage = function (msg) {
  if (!msg || !msg.type) return
  if (msg.type === 'ui-ready') { post({ type: 'info', info: info() }); return }
  // Panel mengukur tingginya sendiri (pesan galat, bilah progres); lebar tetap.
  if (msg.type === 'ui-size') { figma.ui.resize(264, Math.max(80, Math.min(240, Math.round(msg.height)))); return }
  if (msg.type === 'request') {
    // Status dan cek gambar dijawab langsung, tidak ikut antre di belakang impor.
    if (msg.action === 'status' || msg.action === 'cachedImages') { handle(msg); return }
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
    } else if (msg.action === 'render') {
      var ropts = msg.opts || {}
      if (ropts.replaceSelection) {
        var rsel = figma.currentPage.selection
        if (rsel.length !== 1) throw new Error('Pilih tepat satu node di Figma untuk diganti (sekarang ' + rsel.length + ').')
        ropts.replaceNodeId = rsel[0].id
      }
      ropts.onProgress = function (n) { post({ type: 'progress', id: id, nodes: n }) }
      result = await RenderBuilder.run(msg.payload, ropts)
      if (result.created.length && ropts.focus !== false) await focusOn(result.created.map(function (c) { return c.id }))
    } else if (msg.action === 'arrange') {
      var aopts = msg.opts || {}
      result = await PenBuilder.arrange(msg.items || [], aopts)
      result.focused = aopts.focus === true && result.moved.length > 0
      if (result.focused) await focusOn(result.moved.map(function (m) { return m.id }))
    } else if (msg.action === 'cachedImages') {
      result = PenBuilder.cachedImages(msg.keys || [])
    } else if (msg.action === 'lookup') {
      result = await PenBuilder.lookup(msg.ids || [], msg.opts || {})
    } else if (msg.action === 'stampKeys') {
      result = await PenBuilder.stampKeys(msg.items || [])
    } else if (msg.action === 'stamp') {
      result = await PenBuilder.stamp(msg.items || [])
    } else if (msg.action === 'signature') {
      result = { frames: {} }
      for (var si = 0; si < (msg.ids || []).length; si++) {
        var sn = await figma.getNodeByIdAsync(msg.ids[si])
        result.frames[msg.ids[si]] = sn ? layoutSignature(sn) : null
      }
    } else if (msg.action === 'export') {
      result = { exports: [] }
      for (var ei = 0; ei < (msg.ids || []).length; ei++) {
        var en = await figma.getNodeByIdAsync(msg.ids[ei])
        if (!en || !('exportAsync' in en)) { result.exports.push({ id: msg.ids[ei], error: 'tidak ada' }); continue }
        // useAbsoluteBounds: ekspor sebatas kotak frame, sama seperti yang terlihat di kanvas saat frame memotong isinya.
        var bytes = await en.exportAsync({ format: 'PNG', useAbsoluteBounds: true, constraint: { type: 'SCALE', value: Number(msg.scale) || 0.5 } })
        result.exports.push({ id: en.id, name: en.name, bytes: bytes })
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
