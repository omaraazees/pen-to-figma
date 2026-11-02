# Menjalankan pen-to-figma dari Grok Bot (atau agent lain tanpa Claude Code)

Cara tercepat (sekitar 6 detik untuk 829 layer), dites 2 Nov 2026.

## Syarat
- Mac Umar online dan tersambung ke agent (agent menjalankan perintah di Mac, tiap perintah minta izin).
- Figma desktop terbuka di file tujuan, plugin "Pen to Figma" (dev plugin) terbuka, titik hijau = tersambung.
- File .pen ada di `~/Developer/Pen.dev/...` (cari node: `grep -rl "<NodeID>" ~/Developer/Pen.dev | grep '\.pen$'`).

## Langkah
Semua dari folder `server/`:

```bash
cd "$HOME/Developer/Figma Plugin/pen-to-figma/server"

# 1. Cek plugin tersambung, file & page yang terbuka
node _call.mjs pen_figma_status '{}'

# 2. Dry run dulu: apakah node sudah ada di Figma (update) atau impor baru
node _call.mjs pen_import '{"file":"~/Developer/Pen.dev/<folder>/<file>.pen","nodeIds":["<NodeID>"],"mode":"update","pageId":"<pageId>","dryRun":true}'

# 3a. Sudah ada -> ganti di tempat (id, posisi, section, link tetap)
node _call.mjs pen_import '{"file":"...","nodeIds":["<NodeID>"],"mode":"update","pageId":"<pageId>"}'

# 3b. Belum ada -> impor baru, posisi mengikuti kanvas pen
node _call.mjs pen_import '{"file":"...","nodeIds":["<NodeID>"],"mode":"new","pageId":"<pageId>"}'

# 3c. Ganti frame Figma tertentu di posisi yang sama
node _call.mjs pen_import '{"file":"...","nodeIds":["<NodeID>"],"mode":"replace","replaceNodeId":"<figmaNodeId>"}'
```

`pageId` = `node-id` di URL Figma dengan `-` diganti `:` (contoh `35543-7633` -> `35543:7633`).
Link hasil: `https://www.figma.com/design/<fileKey>/?node-id=<id dengan : jadi ->`.

## Catatan
- `_call.mjs` menyalakan server MCP sekali jalan lewat stdio; tidak perlu Claude Code.
- Ikuti aturan di AGENTS.md (dry run untuk sync, jangan push ke file tim tanpa izin Umar).
- `FIGMA_TOKEN` / Keychain `figma-pat` dipakai hanya untuk menjaga komentar; kalau kedaluwarsa, impor tetap jalan.
- Alternatif tanpa Mac (lebih lambat): normalize di Linux + jalankan `plugin/builder.js` lewat Figma MCP `use_figma`. Marker-nya beda (sharedPluginData), jadi tidak cocok dengan mode update plugin Mac.
