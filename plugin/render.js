// Mode render: membangun layer dari pohon hasil render browser (server/lib/render.mjs).
// Setiap layer ditaruh di posisi dan ukuran yang sudah dihitung browser, tanpa auto layout,
// jadi hasilnya mengikuti render HTML persis (cara html.to.design).
var RenderBuilder = (function () {
  function paintColor(c) { return { r: c[0], g: c[1], b: c[2] } }
  function solid(c) { return { type: 'SOLID', color: paintColor(c), opacity: c[3] } }
  function stops(list) {
    return list.map(function (s) { return { position: Math.max(0, Math.min(1, s.pos)), color: { r: s.c[0], g: s.c[1], b: s.c[2], a: s.c[3] } } })
  }
  // Matriks 2x3 yang memetakan koordinat node ternormalisasi ke ruang gradien Figma.
  function linearTransform(p0, p1, w, h) {
    var dx = p1[0] - p0[0], dy = p1[1] - p0[1]
    var qx = -dy * h / w, qy = dx * w / h
    var det = dx * qy - qx * dy
    if (Math.abs(det) < 1e-9) return [[1, 0, 0], [0, 1, 0]]
    var a = qy / det, b = -qx / det, c = -dy / det, d = dx / det
    return [[a, b, -(a * p0[0] + b * p0[1])], [c, d, 0.5 - (c * p0[0] + d * p0[1])]]
  }
  function makeFills(n, images) {
    var out = []
    var fills = n.fills || []
    for (var i = 0; i < fills.length; i++) {
      var f = fills[i]
      if (f.type === 'solid') out.push(solid(f.c))
      else if (f.type === 'linear') out.push({ type: 'GRADIENT_LINEAR', gradientTransform: linearTransform(f.p0, f.p1, n.w || 1, n.h || 1), gradientStops: stops(f.stops) })
      else if (f.type === 'radial') {
        var sx = 0.5 / (f.r[0] || 1), sy = 0.5 / (f.r[1] || 1)
        out.push({ type: 'GRADIENT_RADIAL', gradientTransform: [[sx, 0, 0.5 - sx * f.c[0]], [0, sy, 0.5 - sy * f.c[1]]], gradientStops: stops(f.stops) })
      } else if (f.type === 'angular') {
        var a = (f.from - 90) * Math.PI / 180, co = Math.cos(a), si = Math.sin(a)
        out.push({ type: 'GRADIENT_ANGULAR', gradientTransform: [[co, si, 0.5 - 0.5 * co - 0.5 * si], [-si, co, 0.5 + 0.5 * si - 0.5 * co]], gradientStops: stops(f.stops) })
      } else if (f.type === 'image') {
        var bytes = images[f.src]
        if (!bytes) continue
        var img = figma.createImage(new Uint8Array(bytes))
        var mode = /contain/.test(f.fit || '') ? 'FIT' : /100%\s+100%|fill/.test(f.fit || '') ? 'FILL' : 'FILL'
        out.push({ type: 'IMAGE', imageHash: img.hash, scaleMode: mode })
      }
    }
    return out
  }
  function effects(n) {
    var out = []
    var sh = n.shadows || []
    for (var i = 0; i < sh.length; i++) {
      var s = sh[i]
      out.push({ type: s.inset ? 'INNER_SHADOW' : 'DROP_SHADOW', color: { r: s.c[0], g: s.c[1], b: s.c[2], a: s.c[3] }, offset: { x: s.x, y: s.y }, radius: s.blur, spread: s.spread || 0, visible: true, blendMode: 'NORMAL', showShadowBehindNode: false })
    }
    if (n.blur && n.blur.layer) out.push({ type: 'LAYER_BLUR', blurType: 'NORMAL', radius: n.blur.layer, visible: true })
    if (n.blur && n.blur.backdrop) out.push({ type: 'BACKGROUND_BLUR', blurType: 'NORMAL', radius: n.blur.backdrop, visible: true })
    return out
  }
  function applyBox(f, n, images) {
    f.fills = makeFills(n, images)
    if (n.radius) {
      f.topLeftRadius = n.radius[0]; f.topRightRadius = n.radius[1]; f.bottomRightRadius = n.radius[2]; f.bottomLeftRadius = n.radius[3]
    }
    if (n.border) {
      f.strokes = n.border.grad ? makeFills({ fills: [n.border.grad], w: n.w, h: n.h }, {}) : [solid(n.border.c)]
      f.strokeAlign = 'INSIDE'
      f.strokeTopWeight = n.border.w[0]; f.strokeRightWeight = n.border.w[1]; f.strokeBottomWeight = n.border.w[2]; f.strokeLeftWeight = n.border.w[3]
      if (n.border.dashed) f.dashPattern = [4, 4]
    } else if (n.outline) {
      f.strokes = [solid(n.outline.c)]
      f.strokeWeight = n.outline.w
      var off = n.outline.offset
      f.strokeAlign = off <= -n.outline.w + 0.01 ? 'INSIDE' : off < 0 ? 'CENTER' : 'OUTSIDE'
      if (n.outline.dashed) f.dashPattern = [4, 4]
    }
    var ef = effects(n)
    if (ef.length) f.effects = ef
    if (n.opacity !== undefined) f.opacity = n.opacity
  }

  function weightOf(w) { return typeof w === 'number' ? w : 400 }

  function textCase(t) { return t === 'uppercase' ? 'UPPER' : t === 'lowercase' ? 'LOWER' : t === 'capitalize' ? 'TITLE' : 'ORIGINAL' }

  async function buildText(n, parent, ctx) {
    var t = figma.createText()
    parent.appendChild(t)
    var fn = ctx.fonts.resolve(n.font.family, weightOf(n.font.weight), n.font.italic)
    t.fontName = fn
    t.name = n.name
    t.characters = n.text
    t.fontSize = n.font.size
    if (n.lineHeightMeasured > 0) t.lineHeight = { unit: 'PIXELS', value: n.lineHeightMeasured }
    if (n.letterSpacing) t.letterSpacing = { unit: 'PIXELS', value: n.letterSpacing }
    t.fills = n.textFills && n.textFills.length ? makeFills({ fills: n.textFills, w: n.w, h: n.h }, {}) : n.color ? [solid(n.color)] : []
    t.textAlignHorizontal = n.align === 'center' ? 'CENTER' : n.align === 'right' ? 'RIGHT' : n.align === 'justify' ? 'JUSTIFIED' : 'LEFT'
    if (n.underline) t.textDecoration = 'UNDERLINE'
    else if (n.strike) t.textDecoration = 'STRIKETHROUGH'
    if (n.transform && n.transform !== 'none') t.textCase = textCase(n.transform)
    if (n.opacity !== undefined) t.opacity = n.opacity
    var x = n.x, w = n.w
    if (n.lines <= 1 && !(n.align === 'justify')) {
      // Satu baris: lebar mengikuti isi, posisi disejajarkan dengan kotak browser sesuai perataannya.
      t.textAutoResize = 'WIDTH_AND_HEIGHT'
      var dw = t.width - n.w
      if (n.align === 'center') x = n.x - dw / 2
      else if (n.align === 'right') x = n.x - dw
      // Kotak browser yang lebih lebar dari teks (misalnya teks rata tengah di kotak fill): pakai lebar kotak.
      if (n.wrap && dw < -1 && n.align !== 'left') { t.textAutoResize = 'HEIGHT'; t.resize(n.w, t.height); x = n.x }
    } else {
      // Ukur tiap baris Chrome sebagai satu baris di Figma. Kalau ada yang lebih lebar dari kotak, Figma akan
      // mematahkannya lebih awal; kotak dilebarkan seperlunya supaya patahan baris sama dengan Chrome.
      if (n.lineTexts && n.lineTexts.length > 1 && n.align !== 'justify') {
        var widest = 0
        var probe = figma.createText()
        parent.appendChild(probe)
        probe.fontName = fn; probe.fontSize = n.font.size
        if (n.letterSpacing) probe.letterSpacing = { unit: 'PIXELS', value: n.letterSpacing }
        if (n.transform && n.transform !== 'none') probe.textCase = textCase(n.transform)
        probe.textAutoResize = 'WIDTH_AND_HEIGHT'
        for (var li = 0; li < n.lineTexts.length; li++) {
          probe.characters = n.lineTexts[li]
          if (probe.width > widest) widest = probe.width
        }
        probe.remove()
        if (widest + 0.5 > w) {
          var grow = Math.ceil((widest + 0.5 - w) * 2) / 2
          if (n.align === 'center') x = n.x - grow / 2
          else if (n.align === 'right') x = n.x - grow
          w += grow
          ctx.widened++
        }
      }
      t.textAutoResize = 'HEIGHT'
      t.resize(Math.max(1, w), t.height)
      // Figma bisa memotong baris sedikit lebih awal dari Chrome. Lebarkan sedikit sampai jumlah barisnya sama.
      var want = n.lines * n.lineHeightMeasured
      var extra = 0
      while (t.height > want + 1 && extra < 6) {
        extra += 1
        t.resize(w + extra, t.height)
      }
      if (extra) {
        if (n.align === 'center') x = n.x - extra / 2
        else if (n.align === 'right') x = n.x - extra
        ctx.widened++
      }
      if (Math.abs(t.height - want) > 1) ctx.lineMismatch.push(n.name)
    }
    t.x = x
    t.y = n.y + (n.h - t.height) / 2
    if (n.matrix) applyMatrix(t, { matrix: n.matrix, origin: n.origin, x: t.x, y: t.y })
    return t
  }

  // Transform CSS (rotasi, skala, miring) di sekitar transform-origin, dari posisi tanpa transform.
  function applyMatrix(node, n) {
    if (!n.matrix) return
    var m = n.matrix, o = n.origin || [0, 0]
    var a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5]
    var sx = Math.hypot(a, b), sy = (a * d - b * c) / (sx || 1)
    if (Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001) {
      // Skala: perbesar ukuran node, lalu sisakan rotasi saja.
      if ('resize' in node) { try { node.resize(Math.max(0.01, node.width * sx), Math.max(0.01, node.height * Math.abs(sy))) } catch (err) {} }
      var ox = o[0] * sx, oy = o[1] * Math.abs(sy)
      var ca = a / sx, cb = b / sx
      var tx = n.x + o[0] + e - (ca * ox - cb * oy), ty = n.y + o[1] + f - (cb * ox + ca * oy)
      node.relativeTransform = [[ca, -cb, tx], [cb, ca, ty]]
      return
    }
    node.relativeTransform = [[a, c, n.x + o[0] + e - (a * o[0] + c * o[1])], [b, d, n.y + o[1] + f - (b * o[0] + d * o[1])]]
  }

  // Figma tidak menerima font di bawah 1 px (teks di thumbnail resume mini). Teks dibangun 10x lebih besar,
  // diubah jadi vektor, lalu diperkecil ke ukuran aslinya.
  async function tinyText(n, parent, ctx) {
    var k = 10
    var big = JSON.parse(JSON.stringify(n))
    big.x = 0; big.y = 0; big.w = n.w * k; big.h = n.h * k
    big.font.size = n.font.size * k
    big.lineHeightMeasured = n.lineHeightMeasured * k
    big.letterSpacing = (n.letterSpacing || 0) * k
    var before = parent.children.length
    try {
      var t = await buildText(big, parent, ctx)
      var vec = figma.flatten([t], parent)
      // Posisi glyph relatif terhadap kotak teks (kotak besar di 0,0) dipertahankan sesudah diperkecil.
      var gx = vec.x, gy = vec.y
      vec.rescale(1 / k)
      vec.x = n.x + gx / k; vec.y = n.y + gy / k
      vec.name = n.name
      ctx.tiny++
      return vec
    } catch (e) {
      while (parent.children.length > before) parent.children[parent.children.length - 1].remove()
      ctx.failed.push(n.name + ' (teks mini): ' + e.message)
      return null
    }
  }

  async function build(n, parent, ctx) {
    ctx.count++
    if (ctx.onProgress && ctx.count % 200 === 0) ctx.onProgress(ctx.count)
    if (n.t === 'text') {
      if (!n.text || !(n.font.size > 0)) { ctx.skipped.push(n.name + ' (teks kosong atau ukuran 0)'); return null }
      if (n.font.size < 1) return tinyText(n, parent, ctx)
      var before = parent.children.length
      try { return await buildText(n, parent, ctx) } catch (e) {
        while (parent.children.length > before) parent.children[parent.children.length - 1].remove()
        ctx.failed.push(n.name + ': ' + e.message); return null
      }
    }
    if (n.t === 'svg') {
      var v
      try { v = figma.createNodeFromSvg(n.svg) } catch (e) { v = figma.createFrame(); v.fills = []; ctx.svgFailed.push(n.name) }
      parent.appendChild(v)
      v.name = n.name
      v.x = n.x; v.y = n.y
      if (v.width > 0 && v.height > 0) v.resize(Math.max(0.01, n.w), Math.max(0.01, n.h))
      v.clipsContent = false
      if (n.opacity !== undefined) v.opacity = n.opacity
      var ef = effects(n); if (ef.length) v.effects = ef
      applyMatrix(v, n)
      return v
    }
    if (n.ellipse && !(n.children && n.children.length)) {
      var el = figma.createEllipse()
      parent.appendChild(el)
      el.name = n.name
      el.x = n.x; el.y = n.y
      el.resize(Math.max(0.01, n.w), Math.max(0.01, n.h))
      el.fills = makeFills(n, ctx.images)
      if (n.border) { el.strokes = n.border.grad ? makeFills({ fills: [n.border.grad], w: n.w, h: n.h }, {}) : [solid(n.border.c)]; el.strokeWeight = n.border.w[0]; el.strokeAlign = 'INSIDE' }
      else if (n.outline) { el.strokes = [solid(n.outline.c)]; el.strokeWeight = n.outline.w; el.strokeAlign = 'INSIDE' }
      var eef = effects(n); if (eef.length) el.effects = eef
      if (n.opacity !== undefined) el.opacity = n.opacity
      applyMatrix(el, n)
      return el
    }
    var f = figma.createFrame()
    parent.appendChild(f)
    f.name = n.name
    await fillFrame(f, n, ctx)
    return f
  }

  // Mengisi frame (baru atau lama yang dipakai ulang) dengan box dan anak dari pohon render.
  async function fillFrame(f, n, ctx) {
    // Frame lama bisa membawa rotasi atau flip dari impor sebelumnya.
    if (f.type !== 'SECTION') f.relativeTransform = [[1, 0, n.x], [0, 1, n.y]]
    f.x = n.x; f.y = n.y
    if (f.type === 'SECTION') {
      f.resizeWithoutConstraints(Math.max(0.01, n.w), Math.max(0.01, n.h))
      f.fills = makeFills(n, ctx.images)
    } else {
      if (f.layoutMode && f.layoutMode !== 'NONE') f.layoutMode = 'NONE'
      f.resize(Math.max(0.01, n.w), Math.max(0.01, n.h))
      f.clipsContent = !!n.clip
      f.strokes = []; f.effects = []; f.opacity = 1; f.dashPattern = []
      f.cornerRadius = 0
      applyBox(f, n, ctx.images)
      applyMatrix(f, n)
    }
    var kids = n.children || []
    var old = 'children' in f ? f.children.slice() : []
    var used = {}
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i]
      var reuse = null
      if (k.t === 'frame' && ctx.reuse) {
        for (var j = 0; j < old.length; j++) {
          var o = old[j]
          if (!used[o.id] && (o.type === 'FRAME' || o.type === 'SECTION') && o.name === k.name) { reuse = o; break }
        }
      }
      if (reuse) {
        used[reuse.id] = true
        ctx.count++
        ctx.reused++
        f.appendChild(reuse)
        await fillFrame(reuse, k, ctx)
      } else {
        await build(k, f, ctx)
      }
    }
    for (var m = 0; m < old.length; m++) if (!used[old[m].id] && !old[m].removed) { old[m].remove(); ctx.removed++ }
  }

  function collectFonts(n, out) {
    if (n.t === 'text') out.push(n.font)
    var kids = n.children || []
    for (var i = 0; i < kids.length; i++) collectFonts(kids[i], out)
  }

  function rightOfContent(page) {
    var maxX = null, minY = null
    for (var i = 0; i < page.children.length; i++) {
      var c = page.children[i]
      var r = c.x + c.width
      if (maxX === null || r > maxX) maxX = r
      if (minY === null || c.y < minY) minY = c.y
    }
    return { x: maxX === null ? 0 : maxX + 600, y: minY === null ? 0 : minY }
  }

  async function run(payload, opts) {
    opts = opts || {}
    var available = await figma.listAvailableFontsAsync()
    var book = new PenBuilder.FontBook(available, opts.fallbackFont || 'Inter')
    var wanted = []
    for (var i = 0; i < payload.roots.length; i++) collectFonts(payload.roots[i], wanted)
    var loaded = {}
    for (var j = 0; j < wanted.length; j++) {
      var fn = book.resolve(wanted[j].family, weightOf(wanted[j].weight), wanted[j].italic)
      var key = fn.family + '|' + fn.style
      if (loaded[key]) continue
      loaded[key] = true
      await figma.loadFontAsync(fn)
    }
    var ctx = { fonts: book, images: payload.images || {}, count: 0, reused: 0, removed: 0, reuse: true, tiny: 0, skipped: [], failed: [], widened: 0, lineMismatch: [], svgFailed: [], onProgress: opts.onProgress }
    var page = figma.currentPage
    var target = null
    if (opts.replaceNodeId) {
      target = await figma.getNodeByIdAsync(opts.replaceNodeId)
      if (!target) throw new Error('Node ' + opts.replaceNodeId + ' tidak ditemukan untuk diganti.')
    }
    var pos = rightOfContent(page)
    var created = []
    var gap = 200
    var targets = opts.targets || {}
    for (var r = 0; r < payload.roots.length; r++) {
      var root = payload.roots[r]
      if (root.missing) continue
      var tid = targets[root.id] || (r === 0 && target ? target.id : null)
      var tnode = tid ? await figma.getNodeByIdAsync(tid) : null
      var made
      if (tnode && (tnode.type === 'FRAME' || tnode.type === 'SECTION')) {
        // Ganti di tempat: frame lama dipakai ulang (id dan link tetap), begitu juga frame anak yang namanya sama.
        var keepX = tnode.x, keepY = tnode.y, keepName = tnode.name
        // Posisi dan nama lama selalu dikembalikan, juga kalau pembangunan berhenti di tengah karena galat.
        try { await fillFrame(tnode, root, ctx) } finally { tnode.x = keepX; tnode.y = keepY; tnode.name = keepName }
        made = tnode
      } else {
        made = await build(root, page, ctx)
        made.x = pos.x; made.y = pos.y
        pos.x += made.width + gap
      }
      try { made.setPluginData('renderSrc', (payload.file || '') + '#' + (root.id || '')) } catch (e) {}
      created.push({ id: made.id, name: made.name, width: made.width, height: made.height, replacedInPlace: made === tnode })
    }
    var missing = Object.keys(book.missing)
    return { created: created, skipped: ctx.skipped.slice(0, 30), skippedCount: ctx.skipped.length, failed: ctx.failed.slice(0, 30), failedCount: ctx.failed.length, nodes: ctx.count, tinyTextsAsVector: ctx.tiny, reusedFrames: ctx.reused, removedOld: ctx.removed, widenedTexts: ctx.widened, lineMismatch: ctx.lineMismatch, svgFailed: ctx.svgFailed, fontsMissing: missing }
  }

  return { run: run, _test: { linearTransform: linearTransform } }
})()
