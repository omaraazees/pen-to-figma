// BERKAS HASIL GABUNGAN. Edit builder.js atau src/main.js, lalu jalankan: node plugin/build.mjs
var PEN_BUILD = '0bb7d8c3'
// Pen to Figma: membangun node Figma dari pohon .pen yang sudah dinormalisasi server.
// Berkas ini dipakai dua cara: digabung ke code.js (plugin) dan dijalankan langsung lewat
// use_figma untuk pengujian. Jangan memakai API yang tidak ada di sandbox plugin.
var PenBuilder = (function () {
  // Simpanan selama plugin terbuka, dipakai ulang antar impor: daftar font yang tersedia, font yang sudah dimuat,
  // dan hash gambar Figma per isi gambar.
  var FONT_LIST = null
  var LOADED_FONTS = {}
  var IMAGE_CACHE = {}
  // Subpohon yang sudah dibangun dalam satu sesi impor: bagian identik berikutnya cukup disalin (clone).
  var SUBTREES = { session: null, map: {}, score: {} }
  function now() { return Date.now() }
  var WEIGHT_NAMES = {
    100: ['thin', 'hairline'],
    200: ['extralight', 'ultralight'],
    300: ['light'],
    400: ['regular', 'normal', 'book', 'roman', ''],
    500: ['medium'],
    600: ['semibold', 'demibold'],
    700: ['bold'],
    800: ['extrabold', 'ultrabold'],
    900: ['black', 'heavy'],
  }
  var BLEND = {
    normal: 'NORMAL', darken: 'DARKEN', multiply: 'MULTIPLY', linearBurn: 'LINEAR_BURN', colorBurn: 'COLOR_BURN',
    light: 'LIGHTEN', lighten: 'LIGHTEN', screen: 'SCREEN', linearDodge: 'LINEAR_DODGE', colorDodge: 'COLOR_DODGE',
    overlay: 'OVERLAY', softLight: 'SOFT_LIGHT', hardLight: 'HARD_LIGHT', difference: 'DIFFERENCE',
    exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR', luminosity: 'LUMINOSITY',
  }

  function normWeight(w) {
    if (w === undefined || w === null || w === '') return 400
    if (typeof w === 'number') return w
    var s = String(w).toLowerCase().replace(/[\s_-]/g, '')
    var map = { thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, normal: 400, regular: 400, book: 400, medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900 }
    return map[s] || parseInt(s, 10) || 400
  }

  function normStyle(s) { return String(s).toLowerCase().replace(/[\s_-]/g, '') }

  // ── Font ──────────────────────────────────────────────────────────────────

  function FontBook(available, fallbackFamily) {
    this.families = {}
    for (var i = 0; i < available.length; i++) {
      var f = available[i].fontName
      if (!this.families[f.family]) this.families[f.family] = []
      this.families[f.family].push(f.style)
    }
    this.fallbackFamily = fallbackFamily || 'Inter'
    this.cache = {}
    this.missing = {}
  }
  FontBook.prototype.resolve = function (family, weight, italic) {
    var key = family + '|' + weight + '|' + (italic ? 1 : 0)
    if (this.cache[key]) return this.cache[key]
    var fam = family
    var styles = this.families[fam]
    if (!styles) {
      var lower = String(family).toLowerCase()
      for (var k in this.families) if (k.toLowerCase() === lower) { fam = k; styles = this.families[k]; break }
    }
    if (!styles) {
      this.missing[family] = true
      fam = this.fallbackFamily
      styles = this.families[fam] || ['Regular']
    }
    var best = null
    var bestScore = 1e9
    for (var i = 0; i < styles.length; i++) {
      var st = styles[i]
      var n = normStyle(st)
      var isItalic = /italic|oblique/.test(n)
      var core = n.replace(/italic|oblique/g, '')
      var w = null
      for (var ww in WEIGHT_NAMES) if (WEIGHT_NAMES[ww].indexOf(core) >= 0) { w = +ww; break }
      if (w === null) w = parseInt(core, 10) || 400
      var score = Math.abs(w - weight) + (isItalic === !!italic ? 0 : 1000)
      if (score < bestScore) { bestScore = score; best = st }
    }
    var res = { family: fam, style: best || styles[0] }
    this.cache[key] = res
    return res
  }

  // ── Warna dan paint ───────────────────────────────────────────────────────

  function parseColor(str) {
    if (typeof str !== 'string') return null
    var s = str.trim()
    if (s[0] !== '#') return null
    s = s.slice(1)
    if (s.length === 3 || s.length === 4) s = s.split('').map(function (c) { return c + c }).join('')
    if (s.length !== 6 && s.length !== 8) return null
    var n = function (i) { return parseInt(s.slice(i, i + 2), 16) / 255 }
    return { r: n(0), g: n(2), b: n(4), a: s.length === 8 ? n(6) : 1 }
  }

  function asList(v) { return v === undefined || v === null ? [] : Array.isArray(v) ? v : [v] }

  function mul(m, n) {
    // m, n: [[a,c,e],[b,d,f]] (2x3 affine)
    return [
      [m[0][0] * n[0][0] + m[0][1] * n[1][0], m[0][0] * n[0][1] + m[0][1] * n[1][1], m[0][0] * n[0][2] + m[0][1] * n[1][2] + m[0][2]],
      [m[1][0] * n[0][0] + m[1][1] * n[1][0], m[1][0] * n[0][1] + m[1][1] * n[1][1], m[1][0] * n[0][2] + m[1][1] * n[1][2] + m[1][2]],
    ]
  }
  function inv(m) {
    var a = m[0][0], c = m[0][1], e = m[0][2], b = m[1][0], d = m[1][1], f = m[1][2]
    var det = a * d - b * c
    if (Math.abs(det) < 1e-9) return [[1, 0, 0], [0, 1, 0]]
    return [[d / det, -c / det, (c * f - d * e) / det], [-b / det, a / det, (b * e - a * f) / det]]
  }

  function gradientPaint(g) {
    var type = g.gradientType || 'linear'
    var cx = g.center && g.center.x !== undefined ? g.center.x : 0.5
    var cy = g.center && g.center.y !== undefined ? g.center.y : 0.5
    var w = g.size && g.size.width !== undefined ? g.size.width : 1
    var h = g.size && g.size.height !== undefined ? g.size.height : 1
    var r = ((g.rotation || 0) * Math.PI) / 180
    var M
    if (type === 'linear') {
      // 0° ke atas, berlawanan jarum jam; panjang = size.height
      var dx = -Math.sin(r) * h, dy = -Math.cos(r) * h
      var sx = cx - dx / 2, sy = cy - dy / 2
      var px = -dy, py = dx
      M = [[dx, px, sx - 0.5 * px], [dy, py, sy - 0.5 * py]]
    } else {
      var cos = Math.cos(r), sin = Math.sin(r)
      var ux = cos * w, uy = -sin * w
      var vx = sin * h, vy = cos * h
      M = [[ux, vx, cx - 0.5 * ux - 0.5 * vx], [uy, vy, cy - 0.5 * uy - 0.5 * vy]]
    }
    var stops = asList(g.colors).map(function (s) {
      var c = parseColor(s.color) || { r: 0, g: 0, b: 0, a: 1 }
      return { position: Math.max(0, Math.min(1, Number(s.position) || 0)), color: { r: c.r, g: c.g, b: c.b, a: c.a } }
    })
    if (stops.length === 0) stops = [{ position: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } }]
    if (stops.length === 1) stops.push({ position: 1, color: stops[0].color })
    var T = inv(M)
    // Angular di pen (seperti conic-gradient CSS) mulai dari atas; di Figma mulai dari kanan. Putar 90° di ruang
    // gradien supaya posisi 0 jatuh di atas. Tanpa ini pita #OpenToWork pindah dari kiri bawah ke kiri atas.
    if (type === 'angular') T = mul([[0, -1, 1], [1, 0, 0]], T)
    return {
      type: type === 'radial' ? 'GRADIENT_RADIAL' : type === 'angular' ? 'GRADIENT_ANGULAR' : 'GRADIENT_LINEAR',
      gradientTransform: T,
      gradientStops: stops,
    }
  }

  function makePaints(fills, ctx) {
    var out = []
    var list = asList(fills)
    for (var i = 0; i < list.length; i++) {
      var f = list[i]
      var p = null
      try {
        if (typeof f === 'string') {
          var c = parseColor(f)
          if (c) p = { type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: c.a }
        } else if (f && typeof f === 'object') {
          if (f.type === 'color') {
            var c2 = parseColor(f.color)
            if (c2) p = { type: 'SOLID', color: { r: c2.r, g: c2.g, b: c2.b }, opacity: c2.a }
          } else if (f.type === 'gradient') {
            p = gradientPaint(f)
            if (f.opacity !== undefined) p.opacity = f.opacity
          } else if (f.type === 'image') {
            var hash = ctx.imageHash(f.url)
            if (hash) {
              var mode = f.mode || 'cover'
              p = { type: 'IMAGE', imageHash: hash, scaleMode: mode === 'contain' || mode === 'fit' ? 'FIT' : mode === 'tile' ? 'TILE' : 'FILL' }
              if (mode === 'stretch') { p.scaleMode = 'CROP'; p.imageTransform = [[1, 0, 0], [0, 1, 0]] }
              if (f.opacity !== undefined) p.opacity = f.opacity
            } else {
              ctx.warn('Gambar tidak tersedia: ' + f.url)
              p = { type: 'SOLID', color: { r: 0.85, g: 0.85, b: 0.85 } }
            }
          } else if (f.type === 'mesh_gradient') {
            var c3 = parseColor(asList(f.colors)[0])
            if (c3) p = { type: 'SOLID', color: { r: c3.r, g: c3.g, b: c3.b }, opacity: c3.a }
            ctx.count('mesh gradient jadi warna solid')
          } else if (f.type === 'shader') {
            ctx.count('shader fill dilewati')
          }
          if (p) {
            if (f.enabled === false) p.visible = false
            if (f.blendMode && BLEND[f.blendMode]) p.blendMode = BLEND[f.blendMode]
          }
        }
      } catch (e) {
        ctx.warn('Fill gagal: ' + e.message)
      }
      if (p) out.push(p)
    }
    return out
  }

  // ── Ukuran ────────────────────────────────────────────────────────────────

  function parseSize(v) {
    if (v === undefined || v === null) return null
    if (typeof v === 'number') return { kind: 'fixed', value: v }
    var s = String(v)
    var m = s.match(/^(fill_container|fit_content)(?:\(([-\d.]+)\))?$/)
    if (m) return { kind: m[1] === 'fill_container' ? 'fill' : 'fit', fallback: m[2] !== undefined ? parseFloat(m[2]) : null }
    var n = parseFloat(s)
    return isNaN(n) ? null : { kind: 'fixed', value: n }
  }

  function hasLayout(pn) {
    if (pn.type !== 'frame') return false
    var l = pn.layout === undefined ? 'horizontal' : pn.layout
    return l === 'horizontal' || l === 'vertical'
  }

  function alignMain(v) {
    v = String(v || 'start').replace(/^flex[_-]/, '').replace('-', '_')
    if (v === 'center') return 'CENTER'
    if (v === 'end') return 'MAX'
    if (v === 'space_between' || v === 'space_around') return 'SPACE_BETWEEN'
    return 'MIN'
  }
  function alignCross(v) {
    v = String(v || 'start').replace(/^flex[_-]/, '')
    if (v === 'center') return 'CENTER'
    if (v === 'end') return 'MAX'
    return 'MIN'
  }

  function padding(p) {
    if (p === undefined || p === null) return [0, 0, 0, 0]
    if (typeof p === 'number') return [p, p, p, p]
    if (Array.isArray(p)) {
      if (p.length === 2) return [p[0], p[1], p[0], p[1]]
      if (p.length === 4) return p
      if (p.length === 1) return [p[0], p[0], p[0], p[0]]
    }
    return [0, 0, 0, 0]
  }

  // ── Stroke, efek, sudut ───────────────────────────────────────────────────

  function applyStroke(node, pn, ctx) {
    if (!('strokes' in node)) return
    if (pn.stroke === undefined && pn.strokeWidth === undefined) return
    var strokeFill = pn.stroke
    var width = pn.strokeWidth
    var align = pn.strokeAlignment
    // Format lama: stroke = { fill|color, thickness|width, align|position }
    if (strokeFill && typeof strokeFill === 'object' && !Array.isArray(strokeFill) && !strokeFill.type) {
      width = width !== undefined ? width : strokeFill.thickness !== undefined ? strokeFill.thickness : strokeFill.width
      align = align || strokeFill.align || strokeFill.position
      strokeFill = strokeFill.fill !== undefined ? strokeFill.fill : strokeFill.color
    }
    // Di pen, stroke yang punya warna tapi tanpa strokeWidth tidak digambar.
    if (width === undefined || width === null) { node.strokes = []; return }
    var paints = makePaints(strokeFill, ctx)
    if (!paints.length) { node.strokes = []; return }
    node.strokes = paints
    if (typeof width === 'object' && width !== null) {
      if ('strokeTopWeight' in node) {
        node.strokeTopWeight = width.top || 0
        node.strokeRightWeight = width.right || 0
        node.strokeBottomWeight = width.bottom || 0
        node.strokeLeftWeight = width.left || 0
      } else {
        node.strokeWeight = Math.max(width.top || 0, width.right || 0, width.bottom || 0, width.left || 0)
      }
    } else {
      node.strokeWeight = Number(width) || 0
    }
    var a = String(align || 'center').toLowerCase()
    node.strokeAlign = a === 'inner' || a === 'inside' ? 'INSIDE' : a === 'outer' || a === 'outside' ? 'OUTSIDE' : 'CENTER'
    if (pn.strokeLinecap && 'strokeCap' in node) node.strokeCap = { butt: 'NONE', round: 'ROUND', square: 'SQUARE' }[pn.strokeLinecap] || 'NONE'
    if (pn.strokeLinejoin && 'strokeJoin' in node) node.strokeJoin = { miter: 'MITER', bevel: 'BEVEL', round: 'ROUND' }[pn.strokeLinejoin] || 'MITER'
    // strokeDash: nama resmi sejak format 2.26 (panjang garis dan jeda bergantian). dashPattern bentuk lama.
    var dash = pn.strokeDash || pn.dashPattern || (pn.stroke && pn.stroke.dashPattern)
    if (Array.isArray(dash) && 'dashPattern' in node) node.dashPattern = dash
  }

  function applyEffects(node, pn, ctx) {
    var list = asList(pn.effect !== undefined ? pn.effect : pn.effects)
    if (!list.length || !('effects' in node)) return
    var out = []
    for (var i = 0; i < list.length; i++) {
      var e = list[i]
      if (!e || typeof e !== 'object') continue
      var visible = e.enabled !== false
      if (e.type === 'blur') out.push({ type: 'LAYER_BLUR', radius: Number(e.radius) || 0, visible: visible })
      else if (e.type === 'background_blur' || e.type === 'background-blur') out.push({ type: 'BACKGROUND_BLUR', radius: Number(e.radius) || 0, visible: visible })
      else if (e.type === 'shadow' || e.type === 'inner-shadow') {
        var c = parseColor(e.color) || { r: 0, g: 0, b: 0, a: 0.25 }
        var inner = e.shadowType === 'inner' || e.type === 'inner-shadow'
        var off = e.offset || { x: e.x || 0, y: e.y || 0 }
        var eff = {
          type: inner ? 'INNER_SHADOW' : 'DROP_SHADOW',
          color: { r: c.r, g: c.g, b: c.b, a: e.opacity !== undefined ? c.a * e.opacity : c.a },
          offset: { x: Number(off.x) || 0, y: Number(off.y) || 0 },
          radius: Number(e.blur) || 0,
          spread: Number(e.spread) || 0,
          visible: visible,
          blendMode: (e.blendMode && BLEND[e.blendMode]) || 'NORMAL',
        }
        if (!inner) eff.showShadowBehindNode = false
        out.push(eff)
      } else if (e.type === 'shader') ctx.count('shader effect dilewati')
    }
    node.effects = out
  }

  function applyCorner(node, pn) {
    var r = pn.cornerRadius
    if (r === undefined || r === null) return
    if (Array.isArray(r) && 'topLeftRadius' in node) {
      node.topLeftRadius = Number(r[0]) || 0
      node.topRightRadius = Number(r[1]) || 0
      node.bottomRightRadius = Number(r[2]) || 0
      node.bottomLeftRadius = Number(r[3]) || 0
    } else if ('cornerRadius' in node) {
      node.cornerRadius = Number(Array.isArray(r) ? r[0] : r) || 0
    }
  }

  // ── Pembuatan node ────────────────────────────────────────────────────────

  function Ctx(payload, opts) {
    this.payload = payload
    this.opts = opts || {}
    this.warnings = []
    this.counts = {}
    this.hashes = {}
    this.made = 0
    this.lost = 0
    this.reused = 0
    this.patched = 0
    this.timing = {}
    this.iconTemplates = {}
    this.widened = {}
    this.refitted = []
    this.fontUse = {}
    this.existing = null
    this.fontBook = null
    // Id node Figma yang punya comment (dibaca server lewat REST). Node ini tidak pernah dihapus saat impor.
    this.protect = {}
    var pr = (opts && opts.protect) || []
    for (var pi = 0; pi < pr.length; pi++) this.protect[String(pr[pi])] = true
    this.commentKept = []
    this.onProgress = (opts && opts.onProgress) || function () {}
  }
  Ctx.prototype.warn = function (m) { if (this.warnings.length < 200) this.warnings.push(m) }
  // Comment Figma menempel ke id node. Kalau node lama dihapus lalu diganti node baru, pin comment lepas dari layar
  // (Umar, 28 Okt 2026: komentar jangan hilang ketika push). Node yang punya comment dibiarkan dan dilaporkan.
  Ctx.prototype.guarded = function (node) { return !!(node && this.protect[node.id]) }
  Ctx.prototype.drop = function (node, why) {
    if (!node || node.removed) return true
    if (this.guarded(node)) {
      this.commentKept.push({ id: node.id, name: node.name, reason: why })
      return false
    }
    node.remove()
    return true
  }
  Ctx.prototype.count = function (m) { this.counts[m] = (this.counts[m] || 0) + 1 }
  Ctx.prototype.imageHash = function (url) {
    if (this.hashes[url] !== undefined) return this.hashes[url]
    // Gambar yang sudah dibuat di sesi plugin ini (isi berkas sama) dipakai ulang lewat hash-nya, jadi server tidak
    // perlu mengirim byte-nya lagi.
    var key = this.payload.imageKeys && this.payload.imageKeys[url]
    if (key && IMAGE_CACHE[key]) {
      var known = null
      try { known = figma.getImageByHash(IMAGE_CACHE[key]) } catch (e) {}
      if (known) { this.hashes[url] = IMAGE_CACHE[key]; return IMAGE_CACHE[key] }
    }
    var bytes = this.payload.images && this.payload.images[url]
    var hash = null
    if (bytes) {
      try { hash = figma.createImage(bytes).hash } catch (e) { this.warn('createImage gagal (' + url + '): ' + e.message) }
      if (hash && key) IMAGE_CACHE[key] = hash
    }
    this.hashes[url] = hash
    return hash
  }

  function sizeOf(pn, axis) { return parseSize(axis === 'w' ? pn.width : pn.height) }

  // Ukuran awal (angka) untuk resize sebelum mode sizing dipasang
  function initialDim(s, fallback) {
    if (!s) return fallback
    if (s.kind === 'fixed') return s.value
    if (s.fallback !== null && s.fallback !== undefined) return s.fallback
    return fallback
  }

  function countTree(pn) {
    var n = 1, kids = (pn && pn.children) || []
    for (var i = 0; i < kids.length; i++) n += countTree(kids[i])
    return n
  }
  // Membuat satu node beserta isinya. Kalau gagal atau dilewati, jumlah node pen yang tidak menjadi layer dicatat,
  // supaya selisih antara jumlah node pen dan layer Figma selalu bisa dijelaskan di hasil impor.
  // ── Salin subpohon identik ────────────────────────────────────────────
  function fnv(str, seed) {
    var h = seed >>> 0
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
    return h >>> 0
  }
  // Kunci isi subpohon: properti node sendiri tanpa id dan posisinya sendiri, ditambah tiap anak berupa kunci anak
  // itu beserta posisi anak di dalam node ini. Posisi akar tidak ikut, karena itu diatur oleh tempat salinan.
  // Revisi hasil pembangun. Naikkan setiap kali perbaikan mengubah layer yang dihasilkan (bentuk, warna, posisi),
  // supaya bagian yang dibangun versi lama tidak dipakai ulang sebagai "sama" oleh update bertahap.
  // 2: ikon garis ber-viewBox (butir 10), gradien angular (butir 16).
  // Tidak dinaikkan untuk butir 18 (sumber ikon) dan 19 (baseline teks): keduanya hanya mengubah layer yang node
  // pen-nya membawa nilai baru (kunci ikon dengan versi sumber, baselineShift), jadi kunci layer itu sudah berubah
  // dengan sendirinya. Menaikkan revisi akan membangun ulang semua layer di semua hasil impor tanpa beda hasil.
  // Tidak dinaikkan untuk butir 23 (teks fixed-width dilebarkan, build 0043788e saja): layer yang salah hanya dari
  // impor 4 Nov sore, dan menaikkan revisi membangun ulang semua layer di semua hasil impor.
  // Tidak dinaikkan untuk strokeDash (format 2.26): hanya node yang membawa strokeDash yang berubah, dan properti itu
  // sudah masuk kunci layer, jadi layer lain tidak perlu dibangun ulang.
  var OUTPUT_REV = 2
  function subtreeKey(pn) {
    if (pn.__k) return pn.__k
    var own = { _rev: OUTPUT_REV }
    for (var k in pn) if (k !== 'children' && k !== 'id' && k !== 'x' && k !== 'y' && k !== 'penHash' && k.charAt(0) !== '_') own[k] = pn[k]
    var kids = pn.children || []
    var parts = [JSON.stringify(own)]
    var size = 1
    for (var i = 0; i < kids.length; i++) {
      parts.push(subtreeKey(kids[i]) + '@' + (kids[i].x === undefined ? '' : kids[i].x) + ',' + (kids[i].y === undefined ? '' : kids[i].y))
      size += kids[i].__n || 1
    }
    var str = parts.join('|')
    pn.__n = size
    pn.__k = fnv(str, 2166136261).toString(36) + fnv(str, 3339675911).toString(36) + ':' + size
    return pn.__k
  }
  var CLONE_MIN = 4
  function cloneable(pn) {
    return pn.type === 'frame' && !pn.rotation && !pn.flipX && !pn.flipY && (pn.children || []).length > 0
  }

  async function placeClone(rec, pn, parent, parentAuto, ctx) {
    var tpl = rec.node
    var node = tpl.clone()
    var absolute = parentAuto && pn.layoutPosition === 'absolute'
    var inFlow = parentAuto && !absolute
    var w = sizeOf(pn, 'w'), h = sizeOf(pn, 'h'), auto = hasLayout(pn)
    // Salinan dipindah dulu ke page (bukan induk auto layout), lalu ukuran akarnya dihitung ulang seperti saat
    // dibangun, karena templat bisa sudah diregangkan (FILL) di tempat asalnya.
    figma.currentPage.appendChild(node)
    if ('layoutSizingHorizontal' in node && auto) {
      try { node.layoutSizingHorizontal = 'FIXED'; node.layoutSizingVertical = 'FIXED' } catch (e) {}
    }
    node.resize(Math.max(0.01, initialDim(w, 100)), Math.max(0.01, initialDim(h, 100)))
    applyFrameSizing(node, pn, w, h, auto, inFlow, ctx)
    parent.appendChild(node)
    var n = pn.__n || countTree(pn)
    var before = ctx.made
    ctx.made += n
    if (Math.floor(ctx.made / 200) !== Math.floor(before / 200)) ctx.onProgress(ctx.made)
    if (Math.floor(ctx.made / 250) !== Math.floor(before / 250)) {
      await new Promise(function (r) { setTimeout(r, 0) })
      if (ctx.opts.deadline && Date.now() > ctx.opts.deadline) {
        var stop = new Error('tenggat lewat')
        stop.penAbort = true
        throw stop
      }
    }
    if (absolute) node.layoutPositioning = 'ABSOLUTE'
    if (inFlow) applyFrameFill(node, pn, w, h, auto)
    if (!inFlow) {
      node.x = Number(pn.x) || 0
      node.y = Number(pn.y) || 0
    }
    if (pn.layoutPosition !== 'absolute' && parentAuto && pn.alignSelf === 'stretch' && 'layoutAlign' in node) node.layoutAlign = 'STRETCH'
    // Salinan hanya sah kalau ukurannya sama dengan templat saat templat dibangun (dan templat belum berubah ukuran).
    // Isi yang mengikuti lebar (teks terlipat, frame tanpa auto layout yang ukurannya dihitung saat dibangun) baru
    // dijamin sama kalau lebarnya sama. Kalau beda, salinan dibuang dan bagian ini dibangun normal.
    var tol = 0.01
    if (ctx.opts.cloneCheck !== false && (Math.abs(node.width - rec.w) > tol || Math.abs(node.height - rec.h) > tol || Math.abs(tpl.width - rec.w) > tol || Math.abs(tpl.height - rec.h) > tol)) {
      node.remove()
      ctx.made -= n
      ctx.cloneRejected = (ctx.cloneRejected || 0) + 1
      return null
    }
    ctx.cloned = (ctx.cloned || 0) + n
    return node
  }

  async function tryCreate(pn, parent, parentAuto, ctx) {
    var before = ctx.made, out = null
    try {
      var ckey = null
      if (ctx.opts.cloneRepeats === true && cloneable(pn)) {
        var key = subtreeKey(pn)
        if ((pn.__n || 1) >= CLONE_MIN) {
          ckey = key + '|' + (parentAuto ? 1 : 0) + (pn.layoutPosition === 'absolute' ? 1 : 0)
          // Bagian yang ukurannya mengikuti induk (fill) disimpan per ukuran induk, supaya salinan diambil dari templat
          // yang dibangun dalam konteks selebar yang sama (desktop, tablet, dan mobile punya templat masing-masing).
          var fw = parseSize(pn.width), fh = parseSize(pn.height)
          if (fw && fw.kind === 'fill') ckey += '|pw' + Math.round(parent.width)
          if (fh && fh.kind === 'fill') ckey += '|ph' + Math.round(parent.height)
          var rec = SUBTREES.map[ckey]
          // Bagian yang salinannya sudah dua kali ditolak tanpa pernah diterima tidak dicoba lagi: membangunnya
          // langsung lebih murah daripada menyalin lalu membuang.
          var score = SUBTREES.score[ckey] || 0
          if (rec && !rec.node.removed && score > -2) {
            try { out = await placeClone(rec, pn, parent, parentAuto, ctx) } catch (e) {
              if (e && e.penAbort) throw e
              out = null
            }
            SUBTREES.score[ckey] = out ? Math.max(score, 0) + 1 : score - 1
            if (out) ckey = null
          }
        }
      }
      if (!out) {
        out = await createNode(pn, parent, parentAuto, ctx)
        // Sidik isi subpohon, dipakai sync bertahap untuk mengenali bagian yang tidak berubah. Salinan ikut membawa
        // sidik templatnya, dan itu benar karena isinya identik.
        if (out) try { out.setPluginData('pk', subtreeKey(pn)) } catch (e) {}
      }
      if (out && ckey && (!SUBTREES.map[ckey] || SUBTREES.map[ckey].node.removed)) SUBTREES.map[ckey] = { node: out, w: out.width, h: out.height }
    } catch (e) {
      if (e && e.penAbort) throw e
      ctx.warn('Node ' + (pn && pn.id) + ' gagal: ' + e.message)
    }
    if (!out) ctx.lost += Math.max(0, countTree(pn) - (ctx.made - before))
    return out
  }

  async function createNode(pn, parent, parentAuto, ctx) {
    var node = null
    var t = pn.type
    if (t === 'frame') node = figma.createFrame()
    else if (t === 'rectangle') node = figma.createRectangle()
    else if (t === 'ellipse') node = figma.createEllipse()
    else if (t === 'polygon') node = figma.createPolygon()
    else if (t === 'line') node = figma.createLine()
    else if (t === 'text') node = figma.createText()
    else if (t === 'path') node = createPath(pn, ctx)
    else if (t === 'icon') node = createIcon(pn, ctx)
    else if (t === 'group') return createGroup(pn, parent, parentAuto, ctx)
    else {
      ctx.count('tipe "' + t + '" dilewati')
      return null
    }
    if (!node) return null
    // Layer diatur lengkap (termasuk anak-anaknya) selagi belum dipasang ke induk, baru dipasang di akhir.
    try {
      return await configureNode(node, pn, parent, parentAuto, ctx)
    } catch (e) {
      try { if (!node.removed && node.parent !== parent) node.remove() } catch (e2) {}
      throw e
    }
  }

  async function configureNode(node, pn, parent, parentAuto, ctx) {
    var t = pn.type
    var absolute = parentAuto && pn.layoutPosition === 'absolute'
    var inFlow = parentAuto && !absolute

    if (pn.name) node.name = String(pn.name)
    else if (t !== 'text') node.name = t === 'icon' ? String(pn.icon || 'Icon') : t.charAt(0).toUpperCase() + t.slice(1)

    var w = sizeOf(pn, 'w'), h = sizeOf(pn, 'h')

    if (t === 'text') {
      await buildText(node, pn, ctx)
    } else if (t === 'icon' || t === 'path') {
      // fill dan ukuran sudah dipasang saat dibuat
    } else {
      node.fills = makePaints(pn.fill, ctx)
      if (t === 'ellipse') applyArc(node, pn)
      if (t === 'polygon' && pn.polygonCount !== undefined) node.pointCount = Math.max(3, Number(pn.polygonCount) || 3)
    }
    if (t === 'path' && node.type === 'FRAME') {
      // Path ber-viewBox dibangun sebagai frame pembungkus SVG. Stroke milik garisnya, bukan pembungkus:
      // kalau dipasang ke frame, ikon garis terbuka (lucide) tergambar jadi kotak.
      node.strokes = []
      for (var si = 0; si < node.children.length; si++) applyStroke(node.children[si], pn, ctx)
    } else if (t !== 'icon') applyStroke(node, pn, ctx)
    applyEffects(node, pn, ctx)
    applyCorner(node, pn)
    if (pn.opacity !== undefined && 'opacity' in node) node.opacity = Math.max(0, Math.min(1, Number(pn.opacity)))

    if (t === 'frame') {
      node.clipsContent = pn.clip === true
      var auto = hasLayout(pn)
      if (auto) {
        node.layoutMode = pn.layout === 'vertical' ? 'VERTICAL' : 'HORIZONTAL'
        node.itemSpacing = Number(pn.gap) || 0
        var pd = padding(pn.padding)
        node.paddingTop = Number(pd[0]) || 0
        node.paddingRight = Number(pd[1]) || 0
        node.paddingBottom = Number(pd[2]) || 0
        node.paddingLeft = Number(pd[3]) || 0
        node.primaryAxisAlignItems = alignMain(pn.justifyContent)
        // Di pen gap adalah jarak minimum, juga saat space_between. Di Figma SPACE_BETWEEN membuang itemSpacing,
        // jadi kalau frame mengikuti isi pada sumbu utama (tidak ada ruang sisa) jaraknya jadi nol. Pakai MIN di situ.
        if (node.primaryAxisAlignItems === 'SPACE_BETWEEN') {
          var mainSize = parseSize(pn.layout === 'vertical' ? pn.height : pn.width)
          if (!mainSize || mainSize.kind === 'fit') node.primaryAxisAlignItems = 'MIN'
        }
        node.counterAxisAlignItems = alignCross(pn.alignItems)
        node.strokesIncludedInLayout = pn.layoutIncludeStroke === true
        if (pn.wrap) node.layoutWrap = 'WRAP'
      }
      // Ukuran sementara dulu supaya anak fill_container punya ruang
      node.resize(Math.max(0.01, initialDim(w, 100)), Math.max(0.01, initialDim(h, 100)))
      var kids = pn.children || []
      for (var i = 0; i < kids.length; i++) await tryCreate(kids[i], node, auto, ctx)
      applyFrameSizing(node, pn, w, h, auto, inFlow, ctx)
    } else if (t !== 'text' && t !== 'icon' && t !== 'path') {
      var fw = initialDim(w, 0), fh = initialDim(h, 0)
      if (t === 'line') node.resize(Math.max(0.01, fw), 0)
      else node.resize(Math.max(0.01, fw), Math.max(0.01, fh))
    }

    parent.appendChild(node)
    ctx.made++
    if (ctx.made % 200 === 0) ctx.onProgress(ctx.made)
    if (ctx.made % 250 === 0) {
      await new Promise(function (r) { setTimeout(r, 0) })
      if (ctx.opts.deadline && Date.now() > ctx.opts.deadline) {
        var stop = new Error('tenggat lewat')
        stop.penAbort = true
        throw stop
      }
    }
    if (absolute) node.layoutPositioning = 'ABSOLUTE'
    if (inFlow) {
      if (t === 'frame') applyFrameFill(node, pn, w, h, hasLayout(pn))
      else if (t === 'text') applyTextFill(node, pn)
      else applyFlowSizing(node, w, h)
    }

    if (!inFlow) {
      node.x = Number(pn.x) || 0
      node.y = Number(pn.y) || 0
      var wide = t === 'text' ? ctx.widened[node.id] : 0
      if (wide && pn.textAlign === 'center') node.x -= wide / 2
      else if (wide && pn.textAlign === 'right') node.x -= wide
    }
    if (pn.rotation) node.rotation = Number(pn.rotation) || 0
    applyFlip(node, pn, ctx)
    if (pn.layoutPosition !== 'absolute' && parentAuto && pn.alignSelf === 'stretch' && 'layoutAlign' in node) node.layoutAlign = 'STRETCH'
    return node
  }

  // Flip di pen sama dengan di Figma: skala -1 pada sumbu lokal dengan titik asal (x, y) tetap, diterapkan sebelum
  // rotasi. Contoh nyata: ikon yang dibalik vertikal disimpan sebagai x 0, y 18, rotation 180, flipX. Tanpa flip,
  // kotaknya jatuh 18 px di kiri induknya.
  function applyFlip(node, pn, ctx) {
    if (!pn.flipX && !pn.flipY) return
    try {
      var m = node.relativeTransform
      var a = m[0][0], c = m[0][1], b = m[1][0], d = m[1][1]
      if (pn.flipX) { a = -a; b = -b }
      if (pn.flipY) { c = -c; d = -d }
      node.relativeTransform = [[a, c, m[0][2]], [b, d, m[1][2]]]
    } catch (e) {
      ctx.count('flip diabaikan')
    }
  }

  // Bagian linear matriks (a, c, b, d) untuk rotasi berlawanan jarum jam lalu flip pada sumbu lokal.
  function linearPart(pn) {
    var r = ((Number(pn.rotation) || 0) * Math.PI) / 180
    var cos = Math.cos(r), sin = Math.sin(r)
    var a = cos, c = sin, b = -sin, d = cos
    if (pn.flipX) { a = -a; b = -b }
    if (pn.flipY) { c = -c; d = -d }
    return [a, c, b, d]
  }

  function applyFlowSizing(node, w, h) {
    if (w && w.kind === 'fill') node.layoutSizingHorizontal = 'FILL'
    if (h && h.kind === 'fill') node.layoutSizingVertical = 'FILL'
  }

  function applyFrameSizing(node, pn, w, h, auto, inFlow, ctx) {
    // Default pen untuk frame: fit_content
    var ws = w || { kind: 'fit', fallback: null }
    var hs = h || { kind: 'fit', fallback: null }
    if (!auto) {
      // Frame tanpa layout tidak bisa HUG di Figma: hitung kotak anak
      var bw = null, bh = null
      if (ws.kind === 'fit' || hs.kind === 'fit') {
        var maxR = 0, maxB = 0
        for (var i = 0; i < node.children.length; i++) {
          var c = node.children[i]
          maxR = Math.max(maxR, c.x + c.width)
          maxB = Math.max(maxB, c.y + c.height)
        }
        if (node.children.length) { bw = maxR; bh = maxB }
      }
      var nw = ws.kind === 'fixed' ? ws.value : ws.kind === 'fit' ? (bw !== null ? bw : initialDim(ws, node.width)) : initialDim(ws, node.width)
      var nh = hs.kind === 'fixed' ? hs.value : hs.kind === 'fit' ? (bh !== null ? bh : initialDim(hs, node.height)) : initialDim(hs, node.height)
      // Tanpa constraints: pen tidak punya constraints, posisi anak sudah final. resize() biasa ikut menskala anak
      // ber-constraint SCALE (vector dari SVG), jadi ikon path mengecil (butir 21).
      node.resizeWithoutConstraints(Math.max(0.01, nw), Math.max(0.01, nh))
      return
    }
    var setAxis = function (s, prop) {
      if (s.kind === 'fixed') node[prop] = 'FIXED'
      else if (s.kind === 'fit') node[prop] = 'HUG'
      else if (s.kind === 'fill' && !inFlow) node[prop] = s.fallback !== null ? 'FIXED' : 'HUG'
    }
    setAxis(ws, 'layoutSizingHorizontal')
    setAxis(hs, 'layoutSizingVertical')
  }
  function applyFrameFill(node, pn, w, h, auto) {
    var ws = w || { kind: 'fit', fallback: null }
    var hs = h || { kind: 'fit', fallback: null }
    if (!auto) { applyFlowSizing(node, ws, hs); return }
    if (ws.kind === 'fill') node.layoutSizingHorizontal = 'FILL'
    if (hs.kind === 'fill') node.layoutSizingVertical = 'FILL'
  }
  function applyTextFill(node, pn) {
    var growth = pn.textGrowth || 'auto'
    if (growth === 'auto') return
    var w = parseSize(pn.width), h = parseSize(pn.height)
    if (w && w.kind === 'fill') {
      node.layoutSizingHorizontal = 'FILL'
      if (growth === 'fixed-width') node.textAutoResize = 'HEIGHT'
    }
    if (h && h.kind === 'fill' && growth !== 'fixed-width') node.layoutSizingVertical = 'FILL'
  }

  function applyArc(node, pn) {
    var start = Number(pn.startAngle !== undefined ? pn.startAngle : pn.arcStart) || 0
    var sweep = pn.sweepAngle !== undefined ? Number(pn.sweepAngle) : pn.arcEnd !== undefined ? Number(pn.arcEnd) - start : 360
    var inner = Number(pn.innerRadius) || 0
    if (Math.abs(sweep) >= 360 && !inner) return
    // pen: derajat berlawanan jarum jam dari kanan; Figma: radian searah jarum jam (sumbu y ke bawah)
    var a0 = start, a1 = start + sweep
    var lo = Math.min(a0, a1), hi = Math.max(a0, a1)
    node.arcData = { startingAngle: (-hi * Math.PI) / 180, endingAngle: (-lo * Math.PI) / 180, innerRadius: Math.max(0, Math.min(1, inner)) }
  }

  // ── Teks ──────────────────────────────────────────────────────────────────

  async function buildText(node, pn, ctx) {
    var font = ctx.fontBook.resolve(pn.fontFamily || 'Inter', normWeight(pn.fontWeight), pn.fontStyle === 'italic')
    node.fontName = font
    ctx.fontUse[font.family] = (ctx.fontUse[font.family] || 0) + 1
    node.characters = pn.content === undefined || pn.content === null ? '' : String(pn.content)
    if (pn.fontSize !== undefined) node.fontSize = Math.max(1, Number(pn.fontSize) || 12)
    node.fills = makePaints(pn.fill !== undefined ? pn.fill : '#000000', ctx)
    if (pn.letterSpacing !== undefined) node.letterSpacing = { unit: 'PIXELS', value: Number(pn.letterSpacing) || 0 }
    if (pn.lineHeight !== undefined) {
      var lh = Number(pn.lineHeight) || 1
      var px = (Number(node.fontSize) || 12) * lh
      // Pen dan Figma sama-sama membulatkan tinggi baris ke piksel, ,5 ke atas. Tapi Figma menghitung dengan
      // pengali presisi tunggal: 30 x 1,15 jadi 34,4999993 lalu 34, sedangkan pen 34,5 lalu 35. Kalau dua hitungan itu
      // membulat ke angka berbeda, tinggi baris dikirim dalam piksel supaya sama dengan pen.
      var penPx = Math.floor(px + 0.5 + 1e-9)
      var figPx = Math.floor((Number(node.fontSize) || 12) * Math.fround(lh) + 0.5)
      if (penPx !== figPx) node.lineHeight = { unit: 'PIXELS', value: penPx }
      else node.lineHeight = { unit: 'PERCENT', value: lh * 100 }
    }
    var ta = pn.textAlign
    if (ta) node.textAlignHorizontal = ta === 'center' ? 'CENTER' : ta === 'right' ? 'RIGHT' : ta === 'justify' ? 'JUSTIFIED' : 'LEFT'
    var tv = pn.textAlignVertical
    if (tv) node.textAlignVertical = tv === 'middle' ? 'CENTER' : tv === 'bottom' ? 'BOTTOM' : 'TOP'
    if (pn.underline || pn.textDecoration === 'underline') node.textDecoration = 'UNDERLINE'
    else if (pn.strikethrough || pn.textDecoration === 'line-through') node.textDecoration = 'STRIKETHROUGH'
    if (pn.textTransform === 'uppercase') node.textCase = 'UPPER'
    else if (pn.textTransform === 'lowercase') node.textCase = 'LOWER'
    else if (pn.textTransform === 'capitalize') node.textCase = 'TITLE'

    var growth = pn.textGrowth || 'auto'
    var w = parseSize(pn.width), h = parseSize(pn.height)
    if (growth === 'auto') {
      node.textAutoResize = 'WIDTH_AND_HEIGHT'
      // Pen dan Figma membulatkan letak baseline di dalam kotak teks dengan cara berbeda (BUGS.md butir 19), jadi di
      // ukuran tertentu huruf bergeser 1 px. Server menghitung gesernya dari metrik font (baselineShift). Kotak
      // dikunci seukuran hasil ukur otomatis dan tinggi baris dibuat 2 x geser lebih besar atau kecil, rata atas:
      // kotak tetap, huruf pindah tepat sebanyak geser.
      var shift = Number(pn.baselineShift) || 0
      if (shift) {
        var bw = node.width, bh = node.height
        node.lineHeight = { unit: 'PIXELS', value: bh + 2 * shift }
        node.textAutoResize = 'NONE'
        node.resize(Math.max(1, bw), Math.max(1, bh))
        node.textAlignVertical = 'TOP'
      }
      return
    }
    var fw = initialDim(w, node.width)
    var fh = initialDim(h, node.height)
    // Butir 22: lebar kotak teks berasal dari ukuran huruf pen. Huruf di Figma bisa sedikit lebih lebar (Lato 9 px:
    // "Portfolio:" 34,2 px di pen, sekitar 34,6 di Figma), jadi teks yang satu baris di pen terlipat. Kalau kotak pen
    // setinggi satu baris dan teksnya lebih lebar dari kotak, kotak dilebarkan secukupnya; geser x untuk teks rata
    // tengah atau kanan diatur createNode lewat ctx.widened.
    // Butir 23: hanya teks yang di pen memang satu baris. Tinggi kotak saja tidak cukup: teks fixed-width tanpa
    // tinggi di pen membaca tinggi bawaan Figma (satu baris), jadi subjudul 600 px dilebarkan jadi satu baris panjang.
    // Selisih huruf pen lawan Figma hanya beberapa persen, jadi kotak hanya dilebarkan kalau kelebihannya kecil
    // (paling banyak 3 persen ditambah 0,5 px); teks yang jauh lebih lebar dari kotak memang terlipat di pen.
    if (!(w && w.kind === 'fill') && node.characters && node.characters.indexOf('\n') < 0) {
      node.textAutoResize = 'WIDTH_AND_HEIGHT'
      var nw = node.width, nh = node.height
      if (fh < nh * 1.5 && nw > fw + 0.01 && nw <= fw * 1.03 + 0.5) {
        ctx.widened[node.id] = nw - fw
        fw = nw
      }
    }
    node.resize(Math.max(1, fw), Math.max(1, fh))
    if (growth === 'fixed-width') node.textAutoResize = 'HEIGHT'
    else node.textAutoResize = 'NONE'
  }

  // ── Path dan ikon ─────────────────────────────────────────────────────────

  function escAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') }

  function createPath(pn, ctx) {
    var d = pn.geometry || pn.d
    if (!d) { ctx.count('path tanpa geometry'); return null }
    var w = initialDim(parseSize(pn.width), 0)
    var h = initialDim(parseSize(pn.height), 0)
    var rule = pn.fillRule || pn.windingRule || 'nonzero'
    var svg, frame, vec
    if (Array.isArray(pn.viewBox) && pn.viewBox.length === 4) {
      svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + (w || pn.viewBox[2]) + '" height="' + (h || pn.viewBox[3]) +
        '" viewBox="' + pn.viewBox.join(' ') + '" preserveAspectRatio="none"><path d="' + escAttr(d) + '" fill-rule="' + rule + '" fill="#000"/></svg>'
      frame = figma.createNodeFromSvg(svg)
      frame.fills = []
      frame.clipsContent = false
      for (var i = 0; i < frame.children.length; i++) paintVector(frame.children[i], pn, ctx)
      return frame
    }
    svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"><path d="' + escAttr(d) + '" fill-rule="' + rule + '" fill="#000"/></svg>'
    frame = figma.createNodeFromSvg(svg)
    vec = frame.children[0]
    if (!vec) { frame.remove(); ctx.count('path kosong'); return null }
    figma.currentPage.appendChild(vec)
    frame.remove()
    if (w > 0 && h > 0) vec.resize(Math.max(0.01, w), Math.max(0.01, h))
    vec.fills = makePaints(pn.fill, ctx)
    return vec
  }

  function paintVector(v, pn, ctx) {
    if ('fills' in v) v.fills = makePaints(pn.fill, ctx)
  }

  function iconColorPaints(pn, ctx) {
    var p = makePaints(pn.fill !== undefined ? pn.fill : '#000000', ctx)
    return p.length ? p : [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]
  }

  function recolor(node, paints) {
    if ('fills' in node && node.type !== 'FRAME' && node.type !== 'GROUP') {
      var hasFill = Array.isArray(node.fills) && node.fills.some(function (f) { return f.visible !== false })
      if (hasFill) node.fills = paints
    }
    if ('strokes' in node && node.type !== 'FRAME') {
      var hasStroke = Array.isArray(node.strokes) && node.strokes.length > 0
      if (hasStroke) node.strokes = paints
    }
    if ('children' in node) for (var i = 0; i < node.children.length; i++) recolor(node.children[i], paints)
  }

  function createIcon(pn, ctx) {
    var w = initialDim(parseSize(pn.width), 24)
    var h = initialDim(parseSize(pn.height), w)
    var svg = pn.iconKey && ctx.payload.icons ? ctx.payload.icons[pn.iconKey] : null
    if (!svg) {
      ctx.warn('Ikon tidak ditemukan: ' + (pn.library || '?') + ' / ' + (pn.icon || '?'))
      var ph = figma.createFrame()
      ph.resize(Math.max(0.01, w), Math.max(0.01, h))
      ph.fills = [{ type: 'SOLID', color: { r: 1, g: 0, b: 1 }, opacity: 0.2 }]
      return ph
    }
    // Mengurai SVG mahal. Ikon yang sama dengan ukuran sama cukup diurai sekali per impor, sisanya clone.
    var tkey = pn.iconKey + '|' + w + '|' + h
    var tpl = ctx.iconTemplates[tkey]
    var frame
    if (tpl && !tpl.removed) {
      frame = tpl.clone()
      frame.visible = true
    } else {
      svg = svg.replace(/currentColor/g, '#000000')
      if (!/<svg[^>]*\sfill=/.test(svg)) svg = svg.replace('<svg', '<svg fill="#000000"')
      frame = figma.createNodeFromSvg(svg)
      var s = Math.min(w / frame.width, h / frame.height)
      if (isFinite(s) && s > 0 && Math.abs(s - 1) > 1e-6) frame.rescale(s)
      if (Math.abs(frame.width - w) > 0.01 || Math.abs(frame.height - h) > 0.01) {
        var dx = (w - frame.width) / 2, dy = (h - frame.height) / 2
        for (var i = 0; i < frame.children.length; i++) { frame.children[i].x += dx; frame.children[i].y += dy }
        frame.resizeWithoutConstraints(Math.max(0.01, w), Math.max(0.01, h))
      }
      frame.fills = []
      frame.clipsContent = false
      // Templat disimpan tersembunyi di luar hasil impor dan dibuang di akhir impor.
      tpl = frame.clone()
      tpl.visible = false
      ctx.iconTemplates[tkey] = tpl
    }
    recolor(frame, iconColorPaints(pn, ctx))
    return frame
  }

  // ── Group ─────────────────────────────────────────────────────────────────

  async function createGroup(pn, parent, parentAuto, ctx) {
    var kids = pn.children || []
    if (!kids.length) { ctx.count('group kosong dilewati'); return null }
    var temp = figma.createFrame()
    temp.fills = []
    temp.clipsContent = false
    figma.currentPage.appendChild(temp)
    var made = []
    for (var i = 0; i < kids.length; i++) {
      var n = await tryCreate(kids[i], temp, false, ctx)
      if (n) made.push(n)
    }
    if (!made.length) { temp.remove(); return null }
    var g = figma.group(made, temp)
    ctx.made++
    parent.appendChild(g)
    temp.remove()
    g.name = pn.name ? String(pn.name) : 'Group'
    var absolute = parentAuto && pn.layoutPosition === 'absolute'
    if (absolute) g.layoutPositioning = 'ABSOLUTE'
    var free = !parentAuto || absolute
    var turned = pn.rotation || pn.flipX || pn.flipY
    applyEffects(g, pn, ctx)
    if (pn.opacity !== undefined) g.opacity = Number(pn.opacity)
    if (free && turned) {
      // Titik asal group Figma adalah pojok kotak anak-anaknya (bx, by), sedangkan pen memutar dan membalik di
      // titik asal group (x, y). Jadi matriksnya dihitung langsung: posisi = asal pen + L * (bx, by).
      try {
        var bx = g.x, by = g.y
        var L = linearPart(pn)
        g.relativeTransform = [
          [L[0], L[1], (Number(pn.x) || 0) + L[0] * bx + L[1] * by],
          [L[2], L[3], (Number(pn.y) || 0) + L[2] * bx + L[3] * by],
        ]
      } catch (e) {
        ctx.count('rotasi atau flip group diabaikan')
      }
    } else {
      if (free) {
        // anak group diposisikan relatif terhadap group
        g.x = g.x + (Number(pn.x) || 0)
        g.y = g.y + (Number(pn.y) || 0)
      }
      if (pn.rotation) g.rotation = Number(pn.rotation) || 0
      applyFlip(g, pn, ctx)
    }
    return g
  }

  // ── Penempatan dan API utama ──────────────────────────────────────────────

  // ── Ganti di tempat ─────────────────────────────────────────────────────
  // Figma tidak mengizinkan id node diubah, jadi supaya tautan ke section atau layar tetap hidup, node lama
  // dipertahankan dan isinya ditukar dengan hasil bangun baru.
  var LOOK_PROPS = ['fills', 'strokes', 'strokeAlign', 'dashPattern', 'effects', 'opacity', 'blendMode', 'clipsContent',
    'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight',
    'topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius', 'cornerSmoothing', 'rotation']
  // Urutan penting: layoutMode lebih dulu, mode ukuran sesudah resize.
  var LAYOUT_PROPS = ['layoutMode', 'layoutWrap', 'primaryAxisAlignItems', 'counterAxisAlignItems',
    'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom', 'itemSpacing', 'counterAxisSpacing', 'strokesIncludedInLayout',
    'primaryAxisSizingMode', 'counterAxisSizingMode']
  var CHILD_PROPS = ['layoutPositioning', 'layoutAlign', 'layoutGrow', 'layoutSizingHorizontal', 'layoutSizingVertical']

  function copyProps(to, from, list) {
    for (var i = 0; i < list.length; i++) {
      var p = list[i]
      if (!(p in from) || !(p in to)) continue
      try {
        var v = from[p]
        if (v === figma.mixed || v === undefined) continue
        if (to[p] !== v) to[p] = v
      } catch (e) { /* properti yang tidak berlaku di konteks ini dilewati */ }
    }
  }

  function canAdopt(old, made) {
    if (!old || !made || old.type !== made.type) return false
    return old.type === 'SECTION' || old.type === 'FRAME'
  }

  function adopt(old, made, ctx) {
    if (old.type === 'SECTION') adoptSection(old, made, ctx)
    else adoptFrame(old, made, ctx)
  }

  // Frame: anak lama dibuang, anak baru dipindah masuk, lalu tampilan, layout, dan ukuran disalin.
  function adoptFrame(old, made, ctx) {
    var oldKids = old.children.slice()
    for (var i = 0; i < oldKids.length; i++) ctx.drop(oldKids[i], 'diganti isi baru')
    if ('layoutMode' in old) old.layoutMode = 'NONE'
    var kids = made.children.slice()
    for (var j = 0; j < kids.length; j++) old.appendChild(kids[j])
    copyProps(old, made, LOOK_PROPS)
    // Butir 21: tanpa constraints, anak baru sudah di posisi dan ukuran pen.
    try { old.resizeWithoutConstraints(Math.max(0.01, made.width), Math.max(0.01, made.height)) } catch (e) {}
    copyProps(old, made, LAYOUT_PROPS)
    copyProps(old, made, CHILD_PROPS)
  }

  // Section: layar yang punya penanda asal sama dipertahankan dan isinya ditukar (id layar tetap), yang baru
  // ditambahkan, yang sudah tidak ada di pen dibuang. Urutan mengikuti hasil bangun baru.
  function adoptSection(old, made, ctx) {
    try { old.resizeWithoutConstraints(Math.max(1, made.width), Math.max(1, made.height)) } catch (e) {}
    copyProps(old, made, ['fills'])
    // Tingkat section ikut pindah (butir 23): replace bisa mengubah section biasa jadi section bertingkat.
    try { old.setPluginData('sectionLevels', made.getPluginData('sectionLevels') || '') } catch (e) {}
    var bySource = {}
    var olds = old.children.slice()
    for (var i = 0; i < olds.length; i++) {
      var k = sourceOf(olds[i])
      if (k && isOriginal(olds[i]) && !bySource[k]) bySource[k] = olds[i]
    }
    var kept = {}
    var kids = made.children.slice()
    for (var j = 0; j < kids.length; j++) {
      var nc = kids[j]
      var src = sourceOf(nc)
      var oc = src ? bySource[src] : null
      if (oc && !kept[oc.id] && oc.type === nc.type && nc.type === 'FRAME') {
        adoptFrame(oc, nc, ctx)
        oc.name = nc.name
        // Sidik isi pen ikut pindah dari hasil bangun baru ke layar lama.
        try { oc.setPluginData('penHash', nc.getPluginData('penHash') || '') } catch (e) {}
        try { oc.setPluginData('pk', nc.getPluginData('pk') || '') } catch (e) {}
        old.appendChild(oc)
        oc.x = nc.x
        oc.y = nc.y
        nc.remove()
        kept[oc.id] = true
      } else {
        old.appendChild(nc)
      }
    }
    for (var r = 0; r < olds.length; r++) if (!kept[olds[r].id]) ctx.drop(olds[r], 'tidak ada lagi di pen')
  }

  // ── Sync bertahap ────────────────────────────────────────────────────────
  // Hasil impor yang sudah punya sidik isi per layer tidak dibangun ulang utuh. Pohon lama ditelusuri bersama pohon
  // pen: bagian yang sidiknya sama dipakai apa adanya (id tetap), frame yang berubah diperbarui di tempat, dan hanya
  // layer yang memang berubah yang dibangun ulang. Satu teks yang diubah tidak lagi membangun ulang seluruh section.
  function keyOf(node) {
    try { return node.getPluginData('pk') || '' } catch (e) { return '' }
  }
  // Bagian berukuran fill di induk tanpa auto layout ukurannya dihitung saat dibangun, jadi hanya aman dipakai ulang
  // kalau induknya auto layout (Figma menghitung ulang sendiri).
  function reusable(pn, parentAuto) {
    if (parentAuto && pn.layoutPosition !== 'absolute') return true
    var fw = parseSize(pn.width), fh = parseSize(pn.height)
    return !((fw && fw.kind === 'fill') || (fh && fh.kind === 'fill'))
  }
  function placeFromPen(node, pn, parentAuto) {
    if (parentAuto && pn.layoutPosition !== 'absolute') return
    node.x = Number(pn.x) || 0
    node.y = Number(pn.y) || 0
  }
  var OWN_LAYOUT_PROPS = LAYOUT_PROPS.filter(function (p) { return p !== 'primaryAxisSizingMode' && p !== 'counterAxisSizingMode' })

  async function patchChildren(old, kids, auto, ctx) {
    var olds = old.children.slice()
    var byKey = {}, byName = {}
    for (var i = 0; i < olds.length; i++) {
      var k = keyOf(olds[i])
      if (!k) continue
      ;(byKey[k] = byKey[k] || []).push(olds[i])
      ;(byName[olds[i].name] = byName[olds[i].name] || []).push(olds[i])
    }
    var used = {}, out = new Array(kids.length), kept = new Array(kids.length)
    function take(list) {
      while (list && list.length) { var o = list.shift(); if (!used[o.id] && !o.removed) { used[o.id] = true; return o } }
      return null
    }
    // Pertama: layer yang isinya sama persis dipakai ulang.
    for (var a = 0; a < kids.length; a++) {
      if (!reusable(kids[a], auto)) continue
      var same = take(byKey[subtreeKey(kids[a])])
      if (same) { out[a] = same; kept[a] = true; ctx.reused += kids[a].__n || 1 }
    }
    // Lalu: frame yang berubah dicocokkan dengan frame lama bernama sama (atau di urutan yang sama) dan diperbarui di
    // tempat. Sisanya dibangun baru.
    for (var b = 0; b < kids.length; b++) {
      if (out[b]) continue
      var pn = kids[b]
      var match = null
      if (pn.type === 'frame') {
        match = take((byName[pn.name || ''] || []).filter(function (o) { return o.type === 'FRAME' }))
        if (!match && olds[b] && !used[olds[b].id] && olds[b].type === 'FRAME' && keyOf(olds[b])) { match = olds[b]; used[match.id] = true }
      }
      out[b] = match ? await patchFrame(match, pn, old, auto, ctx) : await tryCreate(pn, old, auto, ctx)
    }
    for (var r = 0; r < olds.length; r++) if (!used[olds[r].id]) ctx.drop(olds[r], 'tidak ada lagi di pen')
    var at = 0
    for (var c = 0; c < kids.length; c++) {
      if (!out[c]) continue
      if (old.children[at] !== out[c]) old.insertChild(at, out[c])
      if (kept[c]) placeFromPen(out[c], kids[c], auto)
      at++
    }
    return out
  }

  async function patchFrame(old, pn, parent, parentAuto, ctx) {
    // Properti frame ini sendiri diambil dari frame kosong yang dibangun di induk yang sama, supaya ukuran fill dan
    // posisi absolut dihitung dalam konteks yang benar. Anak-anaknya ditelusuri terpisah.
    var shallow = {}
    for (var k in pn) if (k !== 'children' && k.charAt(0) !== '_') shallow[k] = pn[k]
    shallow.children = []
    var made = await createNode(shallow, parent, parentAuto, ctx)
    ctx.made--
    if (!made) return await tryCreate(pn, parent, parentAuto, ctx)
    old.name = made.name
    copyProps(old, made, LOOK_PROPS)
    copyProps(old, made, OWN_LAYOUT_PROPS)
    await patchChildren(old, pn.children || [], hasLayout(pn), ctx)
    // Butir 21: frame lama bisa beda ukuran (dicocokkan lewat nama atau urutan). resize() biasa menskala anak
    // ber-constraint SCALE yang baru dibangun di dalamnya; contoh nyata: kaca pembesar 16 px jadi 0,9 x 1,5 px.
    // Butir 22: resizeWithoutConstraints diabaikan pada frame auto layout yang masih HUG, lalu mode ukuran dari made
    // membekukan ukuran salah (sidebar CV 694 px, di pen 840). Mode dibuat FIXED dulu, mode asli disalin sesudahnya.
    if ('primaryAxisSizingMode' in old && old.layoutMode !== 'NONE') {
      old.primaryAxisSizingMode = 'FIXED'
      old.counterAxisSizingMode = 'FIXED'
    }
    try { old.resizeWithoutConstraints(Math.max(0.01, made.width), Math.max(0.01, made.height)) } catch (e) {}
    copyProps(old, made, ['primaryAxisSizingMode', 'counterAxisSizingMode'])
    copyProps(old, made, CHILD_PROPS)
    if (!(parentAuto && pn.layoutPosition !== 'absolute')) { old.x = made.x; old.y = made.y }
    made.remove()
    try { old.setPluginData('pk', subtreeKey(pn)) } catch (e) {}
    ctx.patched++
    return old
  }

  // Root: section atau frame. Posisi root di kanvas tidak diubah.
  async function patchRoot(old, root, ctx) {
    if (old.type === 'SECTION') {
      var w = initialDim(parseSize(root.width), old.width), h = initialDim(parseSize(root.height), old.height)
      try { old.resizeWithoutConstraints(Math.max(1, w), Math.max(1, h)) } catch (e) {}
      old.fills = makePaints(root.fill, ctx)
      var kids = root.children || []
      var out = await patchChildren(old, kids, false, ctx)
      for (var i = 0; i < kids.length; i++) {
        if (!out[i]) continue
        markSource(out[i], kids[i].id, ctx.opts.sourceFile)
        if (kids[i].penHash) try { out[i].setPluginData('penHash', String(kids[i].penHash)) } catch (e) {}
      }
      // Butir 24: lebar atau tinggi fit_content mengikuti isi yang baru, bukan ukuran section lama.
      fitSection(old, root)
    } else {
      // Posisi dan nama root diatur di Figma (sama seperti ganti di tempat): keduanya tidak ditimpa, kecuali keepName false.
      var x = old.x, y = old.y, name = old.name
      await patchFrame(old, root, old.parent, false, ctx)
      old.x = x
      old.y = y
      if (ctx.opts.keepName !== false) old.name = name
    }
    try { old.setPluginData('pk', subtreeKey(root)) } catch (e) {}
    return old
  }
  function locateSubtree(page, info, file, ctx) {
    if (!ctx.existing) ctx.existing = indexMarked(page)
    var tops = ctx.existing[String(info.rootId)] || []
    var node = null
    for (var t = 0; t < tops.length; t++) if (!tops[t].removed && sameFile(tops[t], file) && isOriginal(tops[t])) { node = tops[t]; break }
    if (!node) return null
    for (var s = 0; s < info.steps.length; s++) {
      var step = info.steps[s]
      var kids = node.children || []
      var next = kids[step.i] || null
      if (next && step.name && next.name !== step.name) next = null
      if (!next && step.name) {
        var same = kids.filter(function (k) { return k.name === step.name })
        if (same.length === 1) next = same[0]
      }
      if (!next) return null
      node = next
    }
    return node
  }
  async function patchSubtree(old, pn, ctx) {
    var parent = old.parent
    var parentAuto = parent.type === 'FRAME' && parent.layoutMode !== 'NONE'
    if (old.type === 'SECTION' && levelsOf(old) > 0) return await patchSectionTree(old, pn, ctx)
    if (old.type === 'FRAME' && pn.type === 'frame') {
      // Di dalam section bertingkat, posisi berasal dari auto layout pen (tidak ada x/y di node pen): pertahankan.
      var keepPos = parent.type === 'SECTION' && pn.x === undefined && pn.y === undefined
      var px = old.x, py = old.y
      var res = await patchFrame(old, pn, parent, parentAuto, ctx)
      if (keepPos) { res.x = px; res.y = py }
      return res
    }
    if (ctx.guarded(old)) {
      // Tipe berubah, jadi node lama tidak bisa diperbarui di tempat; karena ada comment, node lama dibiarkan.
      ctx.commentKept.push({ id: old.id, name: old.name, reason: 'tidak diperbarui: tipe berubah, ganti node akan melepas comment' })
      return old
    }
    var idx = parent.children.indexOf(old)
    var made = await tryCreate(pn, parent, parentAuto, ctx)
    if (!made) throw new Error('node pengganti gagal dibangun')
    parent.insertChild(idx, made)
    old.remove()
    return made
  }
  // ── Induk ikut menyesuaikan (butir 24) ──────────────────────────────────
  // Layar atau bagian di dalamnya yang diperbarui sendiri (pen_sync, push node) bisa berubah ukuran. Section tidak
  // punya auto layout, jadi tanpa ini section induknya tetap seukuran lama dan layar sebelahnya tidak bergeser.
  // Section biasa (tanpa layout di pen): lebar atau tinggi fit_content mengikuti kotak anak, angka tetap dipakai apa
  // adanya. Section dari auto layout pen: posisi anak dan ukuran section dihitung Figma di frame sementara yang dibangun
  // dari sifat tata letak pen, dengan kotak seukuran tiap anak, sama seperti patchSectionTree.
  function fitSection(sec, pn) {
    var w = initialDim(parseSize(pn.width), null), h = initialDim(parseSize(pn.height), null)
    if (w !== null && h !== null) {
      if (Math.abs(sec.width - w) < 0.01 && Math.abs(sec.height - h) < 0.01) return false
    } else {
      if (!sec.children.length) return false
      var maxR = 0, maxB = 0
      for (var c = 0; c < sec.children.length; c++) {
        maxR = Math.max(maxR, sec.children[c].x + sec.children[c].width)
        maxB = Math.max(maxB, sec.children[c].y + sec.children[c].height)
      }
      if (w === null) w = maxR
      if (h === null) h = maxB
    }
    if (Math.abs(sec.width - w) < 0.01 && Math.abs(sec.height - h) < 0.01) return false
    sec.resizeWithoutConstraints(Math.max(1, w), Math.max(1, h))
    return true
  }
  async function relayoutSection(sec, pn, ctx) {
    var shallow = {}
    for (var k in pn) if (k !== 'children' && k !== 'childCount' && k !== 'childPos' && k.charAt(0) !== '_') shallow[k] = pn[k]
    shallow.children = []
    var temp = await createNode(shallow, figma.currentPage, false, ctx)
    ctx.made--
    var kids = sec.children.slice()
    var boxes = []
    for (var i = 0; i < kids.length; i++) {
      var r = figma.createRectangle()
      r.resize(Math.max(0.01, kids[i].width), Math.max(0.01, kids[i].height))
      r.fills = []
      r.visible = kids[i].visible
      temp.appendChild(r)
      boxes.push(r)
    }
    try { temp.resize(Math.max(0.01, temp.width), Math.max(0.01, temp.height)) } catch (e) {}
    var moved = false
    for (var j = 0; j < kids.length; j++) {
      if (Math.abs(kids[j].x - boxes[j].x) > 0.01 || Math.abs(kids[j].y - boxes[j].y) > 0.01) moved = true
      kids[j].x = boxes[j].x
      kids[j].y = boxes[j].y
    }
    var resized = Math.abs(sec.width - temp.width) > 0.01 || Math.abs(sec.height - temp.height) > 0.01
    if (resized) sec.resizeWithoutConstraints(Math.max(1, temp.width), Math.max(1, temp.height))
    temp.remove()
    return moved || resized
  }
  // parents: induk pen dari yang terdekat ke root (server, subtreePaths). Berhenti di induk pertama yang tidak cocok.
  async function refitParents(made, parents, ctx) {
    var node = made.parent
    var fixed = []
    for (var p = 0; p < parents.length && node && node.type !== 'PAGE'; p++) {
      var pn = parents[p]
      var same = sourceOf(node) === String(pn.id) || node.name === pn.name
      if (!same || node.children.length !== pn.childCount) {
        if (node.type === 'SECTION') ctx.warn('Ukuran section "' + node.name + '" tidak disesuaikan: susunannya sudah beda dari pen.')
        break
      }
      if (node.type === 'SECTION') {
        var changed = false
        if (levelsOf(node) > 0 && hasLayout(pn)) changed = await relayoutSection(node, pn, ctx)
        else {
          // Section biasa: posisi anak dari x dan y pen. Sidik layar tidak memuat posisi, jadi layar yang hanya
          // bergeser (karena layar sebelahnya melebar) tidak ikut di-sync tanpa ini.
          var pos = pn.childPos || []
          var byId = {}
          for (var bi = 0; bi < node.children.length; bi++) { var sid = sourceOf(node.children[bi]); if (sid) byId[sid] = node.children[bi] }
          for (var cp = 0; cp < pos.length; cp++) {
            var at = pos[cp]
            if (!at) continue
            var kid = byId[String(at.id)] || node.children[cp]
            if (!kid) continue
            if (Math.abs(kid.x - at.x) > 0.01 || Math.abs(kid.y - at.y) > 0.01) { kid.x = at.x; kid.y = at.y; changed = true }
          }
          if (fitSection(node, pn)) changed = true
        }
        if (changed) fixed.push({ id: node.id, name: node.name, width: node.width, height: node.height })
      } else if (node.type === 'FRAME' && node.layoutMode !== 'NONE') {
        // Frame auto layout menyesuaikan sendiri.
      } else {
        break
      }
      node = node.parent
    }
    return fixed
  }

  // ── Section bertingkat (sectionLevels) ──────────────────────────────────
  // Root (dan pada level 2 ke atas, frame anaknya) dijadikan Section Figma. Section tidak punya auto layout, jadi
  // posisinya selalu dihitung Figma dulu di frame biasa yang dibangun dari pen, baru isinya dipindah ke section.
  // Dengan begitu posisi sama persis dengan versi frame. Gaya frame yang tidak dimiliki section (garis, bayangan,
  // sudut) tidak ikut; fitur ini untuk frame penata kanvas (halaman, baris layar), bukan untuk desain.
  function levelsOf(node) {
    try { return Number(node.getPluginData('sectionLevels')) || 0 } catch (e) { return 0 }
  }
  function convertible(pn) { return pn.type === 'frame' && (pn.children || []).length > 0 }
  function newSection(parent, name, w, h, fills, levels) {
    var sec = figma.createSection()
    parent.appendChild(sec)
    sec.name = name
    sec.resizeWithoutConstraints(Math.max(1, w), Math.max(1, h))
    try { sec.fills = fills } catch (e) {}
    try { sec.setPluginData('sectionLevels', String(levels)) } catch (e) {}
    return sec
  }
  // Frame yang sudah dibangun (posisi anak sudah dihitung Figma) diganti section berisi anak-anaknya.
  function frameToSection(frame, pn, levels, parent, ctx) {
    var sec = newSection(parent, frame.name, frame.width, frame.height, frame.fills, levels)
    sec.x = frame.x
    sec.y = frame.y
    var kids = frame.children.slice()
    var pkids = pn.children || []
    // Posisi dibaca sebelum ada yang dipindah: frame auto layout menata ulang sisa anaknya begitu satu anak keluar.
    var pos = kids.map(function (k) { return { x: k.x, y: k.y } })
    var deeper = levels > 1 && kids.length === pkids.length
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i]
      if (deeper && k.type === 'FRAME' && convertible(pkids[i])) {
        var sub = frameToSection(k, pkids[i], levels - 1, sec, ctx)
        sub.x = pos[i].x
        sub.y = pos[i].y
        markSource(sub, pkids[i].id, ctx.opts.sourceFile)
        k.remove()
      } else {
        sec.appendChild(k)
        k.x = pos[i].x
        k.y = pos[i].y
      }
    }
    try { sec.setPluginData('pk', subtreeKey(pn)) } catch (e) {}
    return sec
  }
  // Update section bertingkat: isi yang bukan section diperbarui bertahap di frame sementara yang dibangun dari pen
  // (supaya auto layout menghitung posisi), section anak diperbarui lebih dulu dan diwakili kotak seukurannya.
  async function patchSectionTree(sec, pn, ctx) {
    var levels = levelsOf(sec)
    var shallow = {}
    for (var k in pn) if (k !== 'children' && k.charAt(0) !== '_') shallow[k] = pn[k]
    shallow.children = []
    var temp = await createNode(shallow, figma.currentPage, false, ctx)
    ctx.made--
    var pkids = pn.children || []
    var olds = sec.children.slice()
    var used = {}
    var subs = {}
    for (var i = 0; i < pkids.length; i++) {
      if (!(levels > 1 && convertible(pkids[i]))) continue
      var os = null
      for (var j = 0; j < olds.length && !os; j++) {
        var o = olds[j]
        if (!used[o.id] && o.type === 'SECTION' && (sourceOf(o) === String(pkids[i].id) || o.name === pkids[i].name)) os = o
      }
      if (os) {
        used[os.id] = true
        await patchSectionTree(os, pkids[i], ctx)
        subs[i] = os
      } else {
        var built = await tryCreate(pkids[i], figma.currentPage, false, ctx)
        if (built) {
          subs[i] = frameToSection(built, pkids[i], levels - 1, sec, ctx)
          markSource(subs[i], pkids[i].id, ctx.opts.sourceFile)
          built.remove()
        }
      }
    }
    // Isi biasa pindah ke frame sementara, lalu diperbarui bertahap seperti anak frame.
    var plain = [], plainIdx = []
    for (var a = 0; a < pkids.length; a++) if (!(a in subs) && !(levels > 1 && convertible(pkids[a]))) { plain.push(pkids[a]); plainIdx.push(a) }
    for (var b = 0; b < olds.length; b++) if (!used[olds[b].id] && olds[b].type !== 'SECTION') temp.appendChild(olds[b])
    var auto = hasLayout(pn)
    var out = await patchChildren(temp, plain, auto, ctx)
    // Kotak pengganti section anak, di urutan pen, supaya auto layout memberi tempat yang sama.
    var holders = {}
    var order = []
    for (var c = 0, pi = 0; c < pkids.length; c++) {
      if (c in subs) {
        var r = figma.createRectangle()
        r.resize(Math.max(0.01, subs[c].width), Math.max(0.01, subs[c].height))
        r.fills = []
        holders[c] = r
        order.push(r)
      } else if (plainIdx[pi] === c) { if (out[pi]) order.push(out[pi]); pi++ }
    }
    for (var d = 0; d < order.length; d++) temp.insertChild(d, order[d])
    try { temp.resize(Math.max(0.01, temp.width), Math.max(0.01, temp.height)) } catch (e) {}
    var pos = order.map(function (n) { return { x: n.x, y: n.y } })
    sec.resizeWithoutConstraints(Math.max(1, temp.width), Math.max(1, temp.height))
    try { sec.fills = temp.fills } catch (e) {}
    for (var e2 = 0; e2 < order.length; e2++) {
      var node = order[e2]
      var target = node
      for (var hc in holders) if (holders[hc] === node) target = subs[hc]
      sec.appendChild(target)
      target.x = pos[e2].x
      target.y = pos[e2].y
      if (target !== node) node.remove()
    }
    // Section lama yang tidak ada lagi di pen dibuang.
    for (var f = 0; f < olds.length; f++) if (!used[olds[f].id] && olds[f].type === 'SECTION') ctx.drop(olds[f], 'tidak ada lagi di pen')
    temp.remove()
    sec.name = pn.name ? String(pn.name) : sec.name
    try { sec.setPluginData('pk', subtreeKey(pn)) } catch (e) {}
    ctx.patched++
    return sec
  }

  // Bisa diperbarui bertahap kalau root atau bagian di dalamnya sudah punya sidik per layer. Root lama yang sidiknya
  // hanya ada di dalam (misalnya karena bagiannya pernah diimpor satu per satu) tetap diperbarui bertahap: frame
  // dicocokkan lewat sidik atau nama, jadi yang tidak berubah tidak dibangun ulang. Root tanpa sidik sama sekali
  // dibangun ulang utuh sekali (lebih cepat daripada menelusuri), lalu sidiknya tercatat.
  function hasMarks(node) {
    if (keyOf(node)) return true
    try { return node.findAllWithCriteria({ pluginData: { keys: ['pk'] } }).length > 0 } catch (e) { return false }
  }
  function canPatch(old, root) {
    if (!hasMarks(old)) return false
    if (old.type === 'SECTION') return root.type === 'frame'
    return old.type === 'FRAME' && root.type === 'frame'
  }

  function collectFonts(nodes, out) {
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i]
      if (n.type === 'text') out.push({ family: n.fontFamily || 'Inter', weight: normWeight(n.fontWeight), italic: n.fontStyle === 'italic' })
      if (n.children) collectFonts(n.children, out)
    }
  }

  function contentBounds(page) {
    var maxR = null, minY = null
    for (var i = 0; i < page.children.length; i++) {
      var c = page.children[i]
      if (!('x' in c)) continue
      maxR = maxR === null ? c.x + c.width : Math.max(maxR, c.x + c.width)
      minY = minY === null ? c.y : Math.min(minY, c.y)
    }
    return { right: maxR, top: minY }
  }

  // Penanda asal (id node pen) di plugin data. Tidak terlihat di nama layer.
  // Dipasang di root dan di anak langsung section, supaya impor berikutnya bisa menemukan dan menggantinya.
  function markSource(node, id, file) {
    try {
      if (id) node.setPluginData('sourceId', String(id))
      if (file) node.setPluginData('sourceFile', String(file))
      // Id node sendiri ikut dicatat. Salinan yang dibuat orang di Figma membawa penanda ini tapi id-nya berbeda,
      // jadi salinan bisa dibedakan dari hasil impor asli.
      node.setPluginData('selfId', node.id)
      if (figma.currentUser && figma.currentUser.name) node.setPluginData('importedBy', String(figma.currentUser.name))
    } catch (e) {}
  }
  // Hasil impor asli (bukan salinan buatan orang). Penanda lama tanpa selfId dianggap asli.
  function isOriginal(node) {
    var self = ''
    try { self = node.getPluginData('selfId') || '' } catch (e) {}
    return !self || self === node.id
  }
  // Sidik isi: jumlah layer, jumlah karakter teks, posisi dan ukuran semua layer, serta tampilan tiap layer (isian,
  // garis, efek, opasitas, tampil atau sembunyi), dicatat sesudah impor. Kalau saat impor berikutnya beda, ada orang
  // yang menambah, menghapus, menggeser, mengubah ukuran, mengubah teks, atau mengganti warna di dalamnya.
  function r4(v) { return typeof v === 'number' ? Math.round(v * 10000) / 10000 : v }
  function colorKey(c) { return c ? [r4(c.r), r4(c.g), r4(c.b), c.a === undefined ? 1 : r4(c.a)].join(',') : '' }
  function paintKey(p) {
    var k = [p.type, p.visible === false ? 0 : 1, p.opacity === undefined ? 1 : r4(p.opacity), p.blendMode || '']
    if (p.color) k.push(colorKey(p.color))
    if (p.gradientStops) k.push(p.gradientStops.map(function (g) { return r4(g.position) + '@' + colorKey(g.color) }).join(';'))
    if (p.gradientTransform) k.push(p.gradientTransform.map(function (row) { return row.map(r4).join(',') }).join(';'))
    if (p.imageHash) k.push(p.imageHash, p.scaleMode || '')
    return k.join('|')
  }
  function paintsKey(v) {
    if (!v || v === figma.mixed || !v.length) return ''
    var out = []
    for (var i = 0; i < v.length; i++) out.push(paintKey(v[i]))
    return out.join('/')
  }
  function effectsKey(v) {
    if (!v || v === figma.mixed || !v.length) return ''
    return v.map(function (e) {
      var o = e.offset ? r4(e.offset.x) + ',' + r4(e.offset.y) : ''
      return [e.type, e.visible === false ? 0 : 1, r4(e.radius), r4(e.spread), o, colorKey(e.color), e.blendMode || ''].join('|')
    }).join('/')
  }
  function looksKey(n) {
    var k = [n.visible === false ? 0 : 1, 'opacity' in n ? r4(n.opacity) : 1]
    if ('fills' in n) {
      if (n.fills === figma.mixed && n.type === 'TEXT') {
        // Teks dengan warna per rentang: warna tiap rentang ikut dicatat.
        try { k.push(n.getStyledTextSegments(['fills']).map(function (sg) { return sg.start + '-' + sg.end + ':' + paintsKey(sg.fills) }).join(';')) } catch (e) { k.push('mixed') }
      } else k.push(paintsKey(n.fills))
    }
    if ('strokes' in n) k.push(paintsKey(n.strokes))
    if ('effects' in n) k.push(effectsKey(n.effects))
    return k.join('#')
  }
  function strHash(str) {
    var h = 2166136261
    for (var i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619)
    return h >>> 0
  }
  function fingerprint(node) {
    if (!('findAll' in node)) return '0:0:0:0'
    var all = node.findAll(function () { return true })
    var chars = 0, geo = 0, look = 0
    for (var i = 0; i < all.length; i++) {
      var n = all[i]
      if (n.type === 'TEXT') chars += n.characters.length
      // Posisi dan ukuran tiap layer, dibulatkan, dijumlah tanpa bergantung urutan.
      var h = Math.imul(Math.round(n.x) + 7919, 31) ^ Math.imul(Math.round(n.y) + 104729, 131) ^ Math.imul(Math.round(n.width) + 1299709, 524287) ^ Math.imul(Math.round(n.height) + 15485863, 8191)
      geo = (geo + (h >>> 0)) >>> 0
      // Tampilan digabung dengan posisi layernya, supaya dua layer yang bertukar warna tetap terbaca.
      look = (look + ((strHash(looksKey(n)) ^ h) >>> 0)) >>> 0
    }
    return all.length + ':' + chars + ':' + geo + ':' + look
  }
  function stampFingerprint(node) {
    try { node.setPluginData('contentPrint', fingerprint(node)) } catch (e) {}
  }
  function editedSinceImport(node) {
    var saved = ''
    try { saved = node.getPluginData('contentPrint') || '' } catch (e) {}
    if (saved === '') return false
    var now = fingerprint(node)
    // Sidik versi lama hanya punya dua bagian (layer dan karakter) atau tiga (tanpa tampilan): bandingkan bagian
    // yang ada saja.
    var parts = saved.split(':').length
    if (parts < 4) return saved !== now.split(':').slice(0, parts).join(':')
    return saved !== now
  }
  function sourceOf(node) {
    try { return node.getPluginData('sourceId') || '' } catch (e) { return '' }
  }
  // Penanda dari berkas lain tidak dianggap cocok. Penanda lama tanpa nama berkas tetap diterima.
  function sameFile(node, file) {
    var f = ''
    try { f = node.getPluginData('sourceFile') || '' } catch (e) {}
    return !f || !file || f === String(file)
  }

  // Mencari node Figma yang berasal dari node pen ini. Bawaannya hanya lewat penanda asal, yaitu node yang memang
  // dibuat plugin ini (termasuk salinannya, karena salinan di Figma membawa penanda yang sama). Desain orang lain
  // tidak punya penanda, jadi tidak pernah ikut terpilih. Pencocokan lewat nama hanya kalau diminta (byName), untuk
  // section lama yang dibuat sebelum penanda ada atau lewat alat lain.
  // Indeks penanda asal di satu page: sourceId -> daftar node. Dibuat sekali per panggilan impor, bukan per root,
  // karena memindai page berisi puluhan ribu node itu mahal.
  function indexMarked(page) {
    var marked = [], map = {}
    try { marked = page.findAllWithCriteria({ pluginData: { keys: ['sourceId'] } }) } catch (e) { marked = [] }
    for (var i = 0; i < marked.length; i++) {
      var k = sourceOf(marked[i])
      if (k) (map[k] = map[k] || []).push(marked[i])
    }
    return map
  }
  function findExisting(page, root, file, byName, index) {
    var marked = (index || indexMarked(page))[String(root.id)] || []
    var hits = []
    for (var i = 0; i < marked.length; i++) if (!marked[i].removed && sameFile(marked[i], file)) hits.push(marked[i])
    if (!byName || !root.name) return hits
    var name = String(root.name)
    var hadMarked = hits.length > 0
    for (var j = 0; j < page.children.length; j++) {
      var c = page.children[j]
      if (c.name === name && !sourceOf(c)) hits.push(c)
      // Di dalam section, nama hanya dipakai kalau belum ada yang berpenanda (nama layar sering berulang).
      if (!hadMarked && c.type === 'SECTION') {
        for (var k = 0; k < c.children.length; k++) if (c.children[k].name === name && !sourceOf(c.children[k])) hits.push(c.children[k])
      }
    }
    return hits
  }

  async function buildRoot(root, container, ctx, asSection) {
    if (asSection) {
      var sec = figma.createSection()
      container.appendChild(sec)
      sec.name = root.name ? String(root.name) : 'Section'
      ctx.made++
      var w = initialDim(parseSize(root.width), null), h = initialDim(parseSize(root.height), null)
      sec.resizeWithoutConstraints(Math.max(1, w || 100), Math.max(1, h || 100))
      var paints = makePaints(root.fill, ctx)
      sec.fills = paints
      var kids = root.children || []
      for (var i = 0; i < kids.length; i++) {
        var kid = await tryCreate(kids[i], sec, false, ctx)
        if (kid) {
          markSource(kid, kids[i].id, ctx.opts.sourceFile)
          if (kids[i].penHash) try { kid.setPluginData('penHash', String(kids[i].penHash)) } catch (e) {}
        }
      }
      // Lebar atau tinggi fit_content (tanpa angka cadangan): section seukuran kotak anak, bukan 100 x 100.
      if (w === null || h === null) {
        var maxR = 0, maxB = 0
        for (var c = 0; c < sec.children.length; c++) {
          maxR = Math.max(maxR, sec.children[c].x + sec.children[c].width)
          maxB = Math.max(maxB, sec.children[c].y + sec.children[c].height)
        }
        if (sec.children.length) sec.resizeWithoutConstraints(Math.max(1, w === null ? maxR : w), Math.max(1, h === null ? maxB : h))
      }
      return sec
    }
    return await tryCreate(root, container, false, ctx)
  }

  /**
   * payload: { roots, icons: {key: svg}, images: {url: Uint8Array} }
   * opts: { mode: 'new'|'replace'|'update', replaceNodeId, pageId, asSection: 'auto'|true|false, gap, keepName, fallbackFamily, positions: {id: {x, y}}, duplicates: 'replace'|'skip', onProgress }
   */
  async function build(payload, opts) {
    opts = opts || {}
    var ctx = new Ctx(payload, opts)
    var roots = payload.roots || []
    if (!roots.length) throw new Error('Tidak ada node untuk diimpor.')

    var page = figma.currentPage
    if (opts.pageId) {
      var p = await figma.getNodeByIdAsync(opts.pageId)
      if (!p || p.type !== 'PAGE') throw new Error('Page ' + opts.pageId + ' tidak ditemukan.')
      page = p
      await figma.setCurrentPageAsync(page)
    }

    // Uji coba (dryRun): hanya laporkan node Figma mana yang akan diganti untuk tiap node pen, tanpa mengubah apa pun.
    if (opts.dryRun) {
      var index = indexMarked(page)
      var plan = []
      for (var dr = 0; dr < roots.length; dr++) {
        var found = findExisting(page, roots[dr], opts.sourceFile, opts.matchByName === true, index)
        if (!found.length && opts.subtrees && opts.subtrees[roots[dr].id]) {
          var inner = locateSubtree(page, opts.subtrees[roots[dr].id], opts.sourceFile, ctx)
          if (inner) found = [inner]
        }
        var orig = [], copyList = []
        for (var df = 0; df < found.length; df++) {
          var fnode = found[df]
          var info = { id: fnode.id, name: fnode.name, type: fnode.type, parent: fnode.parent ? fnode.parent.name : null }
          if (sourceOf(fnode) && !isOriginal(fnode)) copyList.push(info)
          else {
            info.edited = editedSinceImport(fnode)
            // Sudah punya sidik per layer: update hanya membangun ulang bagian yang berubah.
            info.patchable = hasMarks(fnode)
            orig.push(info)
          }
        }
        plan.push({ source: roots[dr].id, name: roots[dr].name, action: orig.length === 1 ? 'ganti' : orig.length > 1 ? 'ganti satu, hapus kembaran' : opts.onlyExisting ? 'lewati (belum ada di Figma)' : 'impor baru', targets: orig, copies: copyList })
      }
      return { dryRun: true, plan: plan, created: [], removed: [], copiesLeft: [], editedSkipped: [], nodes: 0, penNodes: 0, lostNodes: 0, fonts: [], warnings: [], page: { id: page.id, name: page.name } }
    }

    if (!opts.cacheSession || SUBTREES.session !== opts.cacheSession) SUBTREES = { session: opts.cacheSession || null, map: {}, score: {} }
    // Font: daftar font diambil sekali per sesi plugin, dan tiap font hanya dimuat sekali.
    var t0 = now()
    if (!FONT_LIST) FONT_LIST = await figma.listAvailableFontsAsync()
    ctx.fontBook = new FontBook(FONT_LIST, opts.fallbackFamily)
    var req = []
    collectFonts(roots, req)
    var toLoad = {}
    for (var i = 0; i < req.length; i++) {
      var f = ctx.fontBook.resolve(req[i].family, req[i].weight, req[i].italic)
      toLoad[f.family + '|' + f.style] = f
    }
    var loading = []
    for (var k in toLoad) {
      if (LOADED_FONTS[k]) continue
      loading.push((function (key) {
        return figma.loadFontAsync(toLoad[key]).then(function () { LOADED_FONTS[key] = true }, function () { ctx.warn('Font gagal dimuat: ' + key) })
      })(k))
    }
    await Promise.all(loading)
    ctx.timing.fonts = now() - t0
    var tBuild = now()

    var gap = opts.gap !== undefined ? opts.gap : 600
    var created = []
    var aborted = false
    var removed = []
    var copies = []
    var edited = []
    var notFound = []
    var fixedOld = null
    if (opts.mode === 'replace') {
      if (roots.length !== 1) throw new Error('Mode replace hanya untuk satu node.')
      fixedOld = await figma.getNodeByIdAsync(opts.replaceNodeId)
      if (!fixedOld || !fixedOld.parent) throw new Error('Node yang mau diganti (' + opts.replaceNodeId + ') tidak ditemukan.')
    }

    var bounds = contentBounds(page)
    var cursorX = bounds.right === null ? 0 : bounds.right + gap
    var top = bounds.top === null ? 0 : bounds.top

    // Susunan kanvas pen: geseran diambil dari hasil impor yang sudah ada di page (supaya impor bertahap tetap
    // satu susunan). Kalau belum ada tapi page berisi desain lain, susunan ditaruh di kanan desain itu.
    var posOff = { dx: 0, dy: 0 }
    if (opts.positions) {
      var anchor = null, foreign = []
      for (var pc = 0; pc < page.children.length; pc++) {
        var ch = page.children[pc]
        if (!('x' in ch)) continue
        var chSrc = sourceOf(ch)
        if (chSrc && opts.positions[chSrc] && sameFile(ch, opts.sourceFile) && isOriginal(ch)) { if (!anchor) anchor = { node: ch, pos: opts.positions[chSrc] } }
        else foreign.push(ch)
      }
      if (anchor) posOff = { dx: anchor.node.x - (Number(anchor.pos.x) || 0), dy: anchor.node.y - (Number(anchor.pos.y) || 0) }
      else if (foreign.length) {
        var all = []
        for (var pk in opts.positions) all.push(opts.positions[pk])
        posOff = besideOthers(foreign, all, gap)
      }
    }

    for (var r = 0; r < roots.length; r++) {
      var root = roots[r]
      var old = fixedOld
      var subtree = false
      if (opts.mode === 'update') {
        // Ganti hasil impor yang sudah ada; kalau belum ada, impor sebagai baru.
        if (!ctx.existing) ctx.existing = indexMarked(page)
        var found = findExisting(page, root, opts.sourceFile, opts.matchByName === true, ctx.existing)
        // Salinan buatan orang (penanda sama, id beda) tidak pernah diganti atau dihapus, hanya dilaporkan.
        var hits = []
        for (var hf = 0; hf < found.length; hf++) {
          if (sourceOf(found[hf]) && !isOriginal(found[hf])) copies.push({ id: found[hf].id, name: found[hf].name, copyOf: root.id })
          else hits.push(found[hf])
        }
        if (hits.length > 1) {
          // Lebih dari satu hasil impor asli untuk root yang sama (misalnya impor baru dijalankan dua kali).
          var unsure = false
          for (var hu = 0; hu < hits.length; hu++) if (!sourceOf(hits[hu]) && hits[hu].parent !== page) unsure = true
          if (opts.duplicates === 'skip' || unsure) {
            ctx.warn('"' + (root.name || root.id) + '" dilewati: ada ' + hits.length + ' node yang cocok di page, tidak jelas mana yang diganti.')
            continue
          }
          var keep = hits[hits.length - 1]
          for (var hi = 0; hi < hits.length; hi++) if (sourceOf(hits[hi])) keep = hits[hi]
          var blocked = false
          for (var hj = 0; hj < hits.length; hj++) {
            if (hits[hj] === keep) continue
            // Kembaran yang isinya sudah diubah orang tidak dihapus.
            if (opts.overwriteEdited !== true && editedSinceImport(hits[hj])) { edited.push({ id: hits[hj].id, name: hits[hj].name, source: root.id, kept: 'kembaran' }); continue }
            if (ctx.guarded(hits[hj])) { ctx.drop(hits[hj], 'kembaran lama'); continue }
            removed.push({ id: hits[hj].id, name: hits[hj].name, duplicateOf: root.id })
            hits[hj].remove()
          }
          hits = [keep]
        }
        old = hits.length === 1 ? hits[0] : null
        // Node di dalam layar: dicari lewat jalurnya dari root hasil impor (penanda asal hanya ada di root dan layar).
        if (!old && opts.subtrees && opts.subtrees[root.id]) {
          old = locateSubtree(page, opts.subtrees[root.id], opts.sourceFile, ctx)
          if (old) subtree = true
          else ctx.warn('"' + (root.name || root.id) + '" tidak ditemukan di dalam root ' + opts.subtrees[root.id].rootId + ' di Figma: susunannya sudah beda dari pen. Impor ulang root-nya.')
        }
        // Hanya mengganti yang sudah ada di Figma: node pen yang belum punya pasangan dilewati, tidak diimpor baru.
        if (!old && opts.onlyExisting) {
          notFound.push({ source: root.id, name: root.name })
          continue
        }
        // Hasil impor yang isinya sudah diubah di Figma tidak ditimpa, kecuali diminta.
        if (old && !subtree && opts.overwriteEdited !== true && editedSinceImport(old)) {
          edited.push({ id: old.id, name: old.name, source: root.id })
          continue
        }
      }
      // Root level atas pen yang baru diimpor selalu jadi Section (Umar, 27 Okt 2026), juga kalau memakai auto
      // layout: dibangun sebagai frame dulu supaya ukuran dan posisi anak dihitung Figma, lalu diganti section.
      var topNew = !old && opts.mode !== 'replace' && opts.asSection !== false && convertible(root) &&
        (opts.asSection === true || (opts.topLevel || []).indexOf(String(root.id)) >= 0)
      var levels = old ? (old.type === 'SECTION' ? levelsOf(old) : 0) : Math.max(topNew && root.layout !== 'none' ? 1 : 0, Number(opts.sectionLevels) || 0)
      // Butir 23: replace yang hasilnya Section (node lama Section, atau asSection true) dengan root ber-auto layout
      // dibangun sebagai frame dulu lalu diubah jadi section, sama seperti impor baru. Dibangun langsung sebagai
      // section, anak tanpa x dan y bertumpuk di 0,0 dan section-nya 100 x 100 kalau lebar pen fit_content. Section
      // lama yang punya sectionLevels dulu dibangun sebagai frame lalu menggantikan section-nya.
      var replaceSection = opts.mode === 'replace' && old && opts.asSection !== false && (opts.asSection === true || old.type === 'SECTION')
      if (replaceSection && root.layout !== 'none' && convertible(root)) levels = Math.max(levels, Number(opts.sectionLevels) || 0, 1)
      if (old && old.type !== 'SECTION' && Number(opts.sectionLevels) > 0) ctx.warn('"' + (root.name || root.id) + '" sudah ada sebagai frame: sectionLevels hanya berlaku untuk impor baru supaya id tidak berubah.')
      if (levels > 0 && !convertible(root)) levels = 0
      var asSection = levels > 0 ? false : opts.asSection === true || (opts.asSection !== false && (old ? old.type === 'SECTION' : root.type === 'frame' && root.layout === 'none' && (root.children || []).length > 0))
      if (opts.deadline && Date.now() > opts.deadline) {
        ctx.warn('Impor dihentikan karena tenggat lewat: ' + (roots.length - r) + ' dari ' + roots.length + ' root belum diimpor, mulai dari "' + (root.name || root.id) + '".')
        aborted = true
        break
      }
      var container = old ? old.parent : page
      var made
      var before = {}
      for (var bc = 0; bc < container.children.length; bc++) before[container.children[bc].id] = true
      var patched = false
      try {
        if (subtree) {
          made = await patchSubtree(old, root, ctx)
          patched = true
        } else if (old && levels > 0 && opts.mode === 'update') {
          made = await patchSectionTree(old, root, ctx)
          patched = true
        } else if (levels > 0 && (!old || opts.mode === 'replace')) {
          var asFrame = await buildRoot(root, container, ctx, false)
          made = asFrame ? frameToSection(asFrame, root, levels, container, ctx) : null
          if (asFrame) asFrame.remove()
        } else if (old && opts.mode === 'update' && opts.patch !== false && opts.inPlace !== false && canPatch(old, root)) {
          made = await patchRoot(old, root, ctx)
          patched = true
        } else {
          made = await buildRoot(root, container, ctx, asSection)
        }
      } catch (e) {
        if (e && e.penAbort) {
          // Tenggat lewat di tengah root ini: buang yang setengah jadi supaya file tidak berisi section tanggung.
          // Root yang sudah selesai dibiarkan, dan yang lama (mode update) belum disentuh.
          var kids = container.children.slice()
          for (var kc = 0; kc < kids.length; kc++) if (!before[kids[kc].id]) kids[kc].remove()
          ctx.warn('Impor dihentikan karena tenggat lewat: ' + (roots.length - r) + ' dari ' + roots.length + ' root belum diimpor, mulai dari "' + (root.name || root.id) + '".')
          aborted = true
          break
        }
        dropTemplates(ctx)
        throw new Error('Impor "' + (root.name || root.id) + '" gagal: ' + e.message)
      }
      if (!made) continue
      var inPlace = false
      if (old) {
        var replacedId = old.id
        if (patched) {
          inPlace = true
        } else if ((opts.inPlace !== false || ctx.guarded(old)) && canAdopt(old, made)) {
          // Ganti isi di tempat (juga kalau inPlace=false tapi node lama punya comment): node lama (dan layar di dalam section) tetap dipakai, jadi id dan tautan Figma ke
          // section atau layar itu tidak berubah. Hasil bangun baru hanya jadi sumber isi, lalu dibuang.
          adopt(old, made, ctx)
          if (opts.keepName === false) old.name = made.name
          made.remove()
          made = old
          inPlace = true
        } else if (ctx.guarded(old)) {
          // Tipe berubah (frame lawan section): id lama tidak bisa dipertahankan, dan node lama punya comment.
          // Node lama dibiarkan apa adanya; hasil bangun baru dibuang supaya tidak ada kembaran.
          ctx.commentKept.push({ id: old.id, name: old.name, reason: 'tidak diperbarui: tipe berubah, ganti node akan melepas comment' })
          made.remove()
          continue
        } else {
          var idx = old.parent.children.indexOf(old)
          old.parent.insertChild(idx, made)
          made.x = old.x
          made.y = old.y
          if (opts.keepName !== false) made.name = old.name
          old.remove()
        }
      } else if (opts.positions && opts.positions[root.id]) {
        // Susunan kanvas pen: posisi root dipakai apa adanya
        made.x = (Number(opts.positions[root.id].x) || 0) + posOff.dx
        made.y = (Number(opts.positions[root.id].y) || 0) + posOff.dy
      } else {
        made.x = cursorX
        made.y = top
        cursorX += made.width + gap
      }
      ctx.fillSplits = (ctx.fillSplits || 0) + evenFills(made)
      // Butir 24: section induk ikut menyesuaikan ukuran (dan posisi layar sebelahnya) sesudah layar diperbarui.
      if (old && opts.subtrees && opts.subtrees[root.id] && opts.subtrees[root.id].parents) {
        var refit = await refitParents(made, opts.subtrees[root.id].parents, ctx)
        for (var rf = 0; rf < refit.length; rf++) ctx.refitted.push(refit[rf])
      }
      if (!subtree) {
        markSource(made, root.id, opts.sourceFile)
        stampFingerprint(made)
        try { made.setPluginData('penHash', root.penHash ? String(root.penHash) : '') } catch (e) {}
        try { made.setPluginData('pk', subtreeKey(root)) } catch (e) {}
      } else {
        // Isi induk-induknya ikut berubah: sidik subpohon mereka tidak berlaku lagi.
        for (var anc = made.parent; anc && anc.type !== 'PAGE' && anc.type !== 'DOCUMENT'; anc = anc.parent) {
          try { if (anc.getPluginData('pk')) anc.setPluginData('pk', '') } catch (e) {}
        }
      }
      // Layar di dalam section diganti: sidik isi section induknya ikut diperbarui, supaya tidak terbaca diubah orang.
      if (old) {
        for (var up = made.parent; up && up.type !== 'PAGE' && up.type !== 'DOCUMENT'; up = up.parent) {
          var had = ''
          try { had = up.getPluginData('contentPrint') || '' } catch (e) {}
          if (had) stampFingerprint(up)
        }
      }
      var entry = { id: made.id, name: made.name, type: made.type, width: made.width, height: made.height }
      if (old) { entry.replaced = replacedId; entry.inPlace = inPlace; if (patched) entry.patched = true; if (subtree) entry.subtreeOf = opts.subtrees[root.id].rootId }
      created.push(entry)
    }

    ctx.timing.build = now() - tBuild
    ctx.timing.clonedLayers = ctx.cloned || 0
    ctx.timing.reusedLayers = ctx.reused
    ctx.timing.patchedFrames = ctx.patched
    ctx.timing.cloneRejected = ctx.cloneRejected || 0
    ctx.timing.fillSplits = ctx.fillSplits || 0
    dropTemplates(ctx)
    var missingFonts = Object.keys(ctx.fontBook.missing)
    if (missingFonts.length) ctx.warn('Font tidak terpasang, diganti ' + ctx.fontBook.fallbackFamily + ': ' + missingFonts.join(', '))
    for (var c in ctx.counts) ctx.warn(ctx.counts[c] + 'x ' + c)
    var penTotal = 0
    for (var pt = 0; pt < roots.length; pt++) penTotal += countTree(roots[pt])
    var skippedRoots = 0
    for (var sr = 0; sr < edited.length; sr++) if (!edited[sr].kept) skippedRoots++
    if (ctx.lost) ctx.warn(ctx.lost + ' node pen tidak menjadi layer (rinciannya di catatan lain: tipe yang dilewati, path kosong, group kosong, atau node gagal).')
    var fonts = []
    for (var ff in ctx.fontUse) fonts.push({ family: ff, texts: ctx.fontUse[ff] })
    if (removed.length) ctx.warn(removed.length + ' kembaran lama dihapus: ' + removed.map(function (x) { return x.name + ' (' + x.id + ')' }).join(', '))
    if (copies.length) ctx.warn(copies.length + ' salinan buatan orang dibiarkan: ' + copies.map(function (x) { return x.name + ' (' + x.id + ')' }).join(', '))
    if (edited.length) ctx.warn(edited.length + ' hasil impor tidak ditimpa karena isinya sudah diubah di Figma: ' + edited.map(function (x) { return x.name + ' (' + x.id + ')' }).join(', ') + '. Pakai overwriteEdited kalau memang mau ditimpa.')
    if (ctx.commentKept.length) ctx.warn(ctx.commentKept.length + ' node dengan comment tidak dihapus: ' + ctx.commentKept.map(function (x) { return x.name + ' (' + x.id + ', ' + x.reason + ')' }).join(', '))
    if (notFound.length) ctx.warn(notFound.length + ' node pen dilewati karena belum ada pasangannya di Figma (onlyExisting): ' + notFound.map(function (x) { return x.name + ' (' + x.source + ')' }).join(', '))
    return { timing: ctx.timing, created: created, notFound: notFound, aborted: aborted, removed: removed, commentKept: ctx.commentKept, sectionsResized: ctx.refitted, copiesLeft: copies, editedSkipped: edited, nodes: ctx.made, reusedNodes: ctx.reused, penNodes: penTotal, lostNodes: ctx.lost, fonts: fonts, warnings: ctx.warnings, page: { id: page.id, name: page.name } }
  }

  // Butir 22: pen membagi ruang sisa rata ke anak fill_container. Figma menyisihkan padding tiap anak FILL dulu, baru
  // membagi sisanya: panel ber-padding 32 jadi 752 px dan tetangganya 688, di pen keduanya 720. Kalau hasil Figma
  // menyimpang dari bagian rata, tiap anak FILL diberi ukuran minimum sebesar bagian itu: tetap FILL, ukurannya sama
  // dengan pen. Ditelusuri dari atas ke bawah karena ukuran anak bergantung pada induknya. Hasil: jumlah induk yang
  // disamakan.
  function evenFills(root) {
    var fixed = 0
    var queue = [root]
    for (var q = 0; q < queue.length; q++) {
      var n = queue[q]
      if (!('children' in n) || n.type === 'INSTANCE') continue
      if ((n.type === 'FRAME' || n.type === 'COMPONENT') && n.layoutMode && n.layoutMode !== 'NONE' && evenFillSplit(n)) fixed++
      for (var i = 0; i < n.children.length; i++) queue.push(n.children[i])
    }
    return fixed
  }
  function evenFillSplit(n) {
    if (n.layoutWrap === 'WRAP' || n.primaryAxisSizingMode !== 'FIXED' || n.primaryAxisAlignItems === 'SPACE_BETWEEN') return false
    var horiz = n.layoutMode === 'HORIZONTAL'
    var dim = horiz ? 'width' : 'height', min = horiz ? 'minWidth' : 'minHeight', sizing = horiz ? 'layoutSizingHorizontal' : 'layoutSizingVertical'
    var flow = [], fills = [], taken = 0
    for (var i = 0; i < n.children.length; i++) {
      var k = n.children[i]
      if (!k.visible || k.layoutPositioning === 'ABSOLUTE') continue
      flow.push(k)
      if (k[sizing] === 'FILL') fills.push(k)
      else taken += k[dim]
    }
    if (fills.length < 2) return false
    var inner = n[dim] - (horiz ? n.paddingLeft + n.paddingRight : n.paddingTop + n.paddingBottom)
    var share = (inner - n.itemSpacing * (flow.length - 1) - taken) / fills.length
    if (!(share > 0)) return false
    var off = false
    for (var f = 0; f < fills.length; f++) if (Math.abs(fills[f][dim] - share) > 0.5) off = true
    if (!off) return false
    for (var g = 0; g < fills.length; g++) if (min in fills[g]) try { fills[g][min] = share } catch (e) {}
    return true
  }

  // Geseran supaya susunan pen (posisi items) berada di kanan node lain, rata atas.
  function besideOthers(others, items, gap) {
    var right = null, top = null, minX = null, minY = null
    for (var i = 0; i < others.length; i++) {
      var o = others[i]
      right = right === null ? o.x + o.width : Math.max(right, o.x + o.width)
      top = top === null ? o.y : Math.min(top, o.y)
    }
    for (var j = 0; j < items.length; j++) {
      var ix = Number(items[j].x) || 0, iy = Number(items[j].y) || 0
      minX = minX === null ? ix : Math.min(minX, ix)
      minY = minY === null ? iy : Math.min(minY, iy)
    }
    return { dx: right + (gap !== undefined ? gap : 600) - minX, dy: top - minY }
  }

  /**
   * Merapikan: memindahkan node level atas page ke posisi kanvas pen.
   * items: [{ id, name, x, y }] dari file .pen. Dicocokkan lewat penanda asal, lalu lewat nama yang unik.
   * Hanya x dan y yang diubah. Node yang tidak cocok tidak disentuh.
   */
  async function arrange(items, opts) {
    opts = opts || {}
    var page = figma.currentPage
    if (opts.pageId) {
      var p = await figma.getNodeByIdAsync(opts.pageId)
      if (!p || p.type !== 'PAGE') throw new Error('Page ' + opts.pageId + ' tidak ditemukan.')
      page = p
    }
    var byId = {}, byName = {}, nameCount = {}
    for (var i = 0; i < items.length; i++) {
      byId[items[i].id] = items[i]
      nameCount[items[i].name] = (nameCount[items[i].name] || 0) + 1
      byName[items[i].name] = items[i]
    }
    var figNameCount = {}
    for (var j = 0; j < page.children.length; j++) figNameCount[page.children[j].name] = (figNameCount[page.children[j].name] || 0) + 1
    var used = {}, skipped = [], pairs = [], others = []
    for (var k = 0; k < page.children.length; k++) {
      var n = page.children[k]
      if (!('x' in n)) continue
      var sid = sourceOf(n)
      // Salinan buatan orang membawa penanda yang sama, tapi bukan milik plugin: tidak dipindah.
      var it = sid && byId[sid] && sameFile(n, opts.sourceFile) && isOriginal(n) ? byId[sid] : null
      if (!it && !sid && opts.matchByName === true && nameCount[n.name] === 1 && figNameCount[n.name] === 1) it = byName[n.name]
      if (!it) { others.push(n); continue }
      if (used[it.id]) { skipped.push({ id: n.id, name: n.name, reason: 'kembar' }); others.push(n); continue }
      used[it.id] = true
      pairs.push({ node: n, item: it })
    }
    // Geseran: angka dari pemanggil dipakai apa adanya. Tanpa itu, kalau page berisi desain lain, seluruh susunan
    // pen ditaruh di kanan isi itu (jarak 600, rata atas) supaya tidak pernah menimpa. Page yang isinya hanya hasil
    // impor memakai koordinat pen langsung.
    var auto = opts.offsetX === undefined && opts.offsetY === undefined
    var dx = Number(opts.offsetX) || 0, dy = Number(opts.offsetY) || 0
    if (auto && others.length && pairs.length) {
      var off = besideOthers(others, pairs.map(function (q) { return q.item }), opts.gap)
      dx = off.dx; dy = off.dy
    }
    var moved = []
    for (var m = 0; m < pairs.length; m++) {
      var node = pairs[m].node, item = pairs[m].item
      var x = (Number(item.x) || 0) + dx, y = (Number(item.y) || 0) + dy
      if (node.x !== x || node.y !== y) { node.x = x; node.y = y }
      moved.push({ id: node.id, name: node.name, x: x, y: y })
    }
    var unmatched = []
    for (var u = 0; u < items.length; u++) if (!used[items[u].id]) unmatched.push({ id: items[u].id, name: items[u].name })
    return { moved: moved, skipped: skipped, notInFigma: unmatched, offset: { x: dx, y: dy, auto: auto && others.length > 0 }, otherNodes: others.length, page: { id: page.id, name: page.name } }
  }

  function dropTemplates(ctx) {
    for (var tk in ctx.iconTemplates) { try { if (!ctx.iconTemplates[tk].removed) ctx.iconTemplates[tk].remove() } catch (e) {} }
    ctx.iconTemplates = {}
  }

  /** Kunci isi gambar yang hash-nya sudah ada di sesi plugin ini dan masih dikenal Figma. */
  function cachedImages(keys) {
    var have = []
    for (var i = 0; i < keys.length; i++) {
      var h = IMAGE_CACHE[keys[i]]
      if (!h) continue
      try { if (figma.getImageByHash(h)) have.push(keys[i]) } catch (e) {}
    }
    return { have: have }
  }

  /** Hasil impor asli untuk tiap id node pen: id, nama, induk, sidik isi pen, dan apakah sudah diubah orang. */
  async function lookup(ids, opts) {
    opts = opts || {}
    var page = figma.currentPage
    var index = indexMarked(page)
    var found = {}
    for (var i = 0; i < ids.length; i++) {
      var list = (index[String(ids[i])] || []).filter(function (n) { return !n.removed && sameFile(n, opts.sourceFile) && isOriginal(n) })
      found[ids[i]] = list.map(function (n) {
        var h = ''
        try { h = n.getPluginData('penHash') || '' } catch (e) {}
        return { id: n.id, name: n.name, parent: n.parent ? n.parent.name : null, penHash: h, keyed: !!keyOf(n), edited: editedSinceImport(n) }
      })
    }
    return { found: found, page: { id: page.id, name: page.name } }
  }

  /** Mencatat sidik isi pen pada node yang sudah ada tanpa mengimpor (Figma dianggap sudah sesuai). */
  async function stamp(items) {
    var done = []
    for (var i = 0; i < items.length; i++) {
      var n = await figma.getNodeByIdAsync(items[i].id)
      if (!n) continue
      try { n.setPluginData('penHash', String(items[i].penHash || '')) } catch (e) { continue }
      // Sidik isi versi lama (tanpa tampilan) yang belum terbaca diubah ditingkatkan ke versi sekarang.
      var print = n.getPluginData('contentPrint')
      if (!print || (print.split(':').length < 4 && !editedSinceImport(n))) stampFingerprint(n)
      done.push(n.id)
    }
    return { stamped: done }
  }

  // Sidik per layer untuk hasil impor lama yang isinya masih sama dengan pen (sidik layarnya cocok): pohon Figma dan
  // pohon pen ditelusuri bersama dan sidik dicatat tanpa membangun ulang apa pun. Frame hanya diberi sidik kalau
  // seluruh isinya cocok (jumlah anak, tipe, nama); bagian yang tidak cocok dibiarkan tanpa sidik, jadi nanti
  // diperiksa ulang, bukan dipakai mentah-mentah.
  var STAMP_TYPES = { frame: ['FRAME', 'SECTION'], text: ['TEXT'], rectangle: ['RECTANGLE'], ellipse: ['ELLIPSE'], polygon: ['POLYGON'], line: ['LINE'],
    path: ['FRAME', 'VECTOR', 'BOOLEAN_OPERATION'], icon: ['FRAME', 'VECTOR', 'GROUP', 'BOOLEAN_OPERATION', 'INSTANCE'], group: ['GROUP', 'FRAME'] }
  function stampTree(f, pn) {
    var allowed = STAMP_TYPES[pn.type]
    if (!f || f.removed || !allowed || allowed.indexOf(f.type) < 0) return { n: 0, ok: false }
    var n = 0, ok = true
    if (pn.type === 'frame' || pn.type === 'group') {
      var kids = pn.children || [], fk = 'children' in f ? f.children : []
      if (fk.length !== kids.length) ok = false
      else {
        for (var i = 0; i < kids.length; i++) {
          if (kids[i].type !== 'text' && kids[i].name && fk[i].name !== String(kids[i].name)) { ok = false; continue }
          var r = stampTree(fk[i], kids[i])
          n += r.n
          if (!r.ok) ok = false
        }
      }
    }
    if (ok) { try { f.setPluginData('pk', subtreeKey(pn)); n++ } catch (e) { ok = false } }
    return { n: n, ok: ok }
  }
  async function stampKeys(items) {
    var out = []
    for (var i = 0; i < items.length; i++) {
      var f = await figma.getNodeByIdAsync(items[i].id)
      var r = f ? stampTree(f, items[i].root) : { n: 0, ok: false }
      out.push({ id: items[i].id, layers: r.n, complete: r.ok })
    }
    return { stamped: out }
  }

  return { FontBook: FontBook, build: build, arrange: arrange, lookup: lookup, stamp: stamp, stampKeys: stampKeys, cachedImages: cachedImages, _test: { parseColor: parseColor, gradientPaint: gradientPaint, parseSize: parseSize, normWeight: normWeight } }
})()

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
