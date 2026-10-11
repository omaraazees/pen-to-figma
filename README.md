# Pen to Figma

Impor desain pen.dev (`.pen`) ke Figma langsung dari Claude Code. Polanya sama dengan html.to.design: plugin
dibuka di Figma desktop, Claude memanggil tool MCP. Bedanya, ini membaca file `.pen` langsung (tanpa HTML),
gratis, dan tanpa kuota.

```
Claude Code ──MCP──► server pen-to-figma (lokal) ──websocket :3056──► plugin "Pen to Figma" di Figma desktop
                     baca .pen + library, ikon, gambar               bangun layer (font lokal seperti Gilroy terbaca)
```

## Pasang (sekali)

1. Clone repo ini ke `~/Developer/Figma Plugin/pen-to-figma` (atau `git pull` kalau sudah ada):
   ```bash
   git clone https://github.com/omaraazees/pen-to-figma.git ~/Developer/"Figma Plugin"/pen-to-figma
   ```
2. Di Terminal:
   ```bash
   ~/Developer/"Figma Plugin"/pen-to-figma/install.sh
   ```
   Skrip ini menjalankan `npm install` dan mendaftarkan server MCP `pen-to-figma` ke Claude Code (scope user).
3. Figma desktop → **Plugins → Development → Import plugin from manifest…** → pilih
   `~/Developer/Figma Plugin/pen-to-figma/plugin/manifest.json`.

## Pakai

1. Buka file Figma tujuan, jalankan **Plugins → Development → Pen to Figma**. Biarkan panelnya terbuka
   (titik hijau = tersambung ke Claude).
2. Di Claude Code (sesi baru sesudah instal), minta misalnya:
   - "Impor `iUclg` dari `~/Developer/Pen.dev/Resumedone/cv-domain-integration-feature.pen` ke Figma."
   - "Impor `kW8qN` saja."
   - "Impor ulang `iUclg` dan replace section yang sedang kupilih."

Tool yang tersedia untuk Claude:

| Tool | Fungsi |
|---|---|
| `pen_list` | Daftar node di file `.pen` (id, nama, ukuran). Tidak butuh plugin. |
| `pen_import` | Impor node ke Figma. Mode `new` (ditaruh di kanan isi page, jarak 600, atau di posisi kanvas pen dengan `arrange: "pen"`) atau `replace` (ganti node tertentu atau yang sedang dipilih, posisi dan nama lama dipertahankan), atau `update` (tiap node mencari padanannya sendiri di page lalu diganti di tempat; yang belum ada jadi impor baru; kalau ada kembaran dari impor lama, satu diganti dan sisanya dihapus). |
| `pen_figma_arrange` | Rapikan: pindahkan hasil impor di page ke posisi yang sama dengan kanvas pen. Hanya posisi yang berubah. |
| `pen_figma_status` | Cek plugin tersambung, file, page, dan pilihan aktif. |
| `pen_figma_focus` | Zoom ke node hasil impor. |

## Yang ditangani

- Format `.pen` 2.21 (spesifikasi resmi: https://docs.pencil.dev/for-developers/the-pen-format), plus bentuk lama
  `icon_font` dan stroke objek.
- **Library `imports`** (alias `H:` dan seterusnya): komponen dari `.lib.pen` dimuat dari disk.
- Komponen dan instance (`ref`): override properti, override bersarang (`a/b`), ganti node (`type`), ganti anak
  (`children`/slot). Hasilnya layer biasa (bukan instance Figma).
- Variabel `$nama` dan tema (`theme` per node).
- Auto layout (arah, gap, padding, justify/align, `fill_container`, `fit_content`, posisi absolut), frame tanpa
  layout, group, clip.
- Fill solid, gradien linear/radial/angular, gambar (cover/contain/stretch), stroke (per sisi, inner/center/outer),
  bayangan, blur, background blur, sudut per pojok, opacity, rotasi.
- Teks: font dicocokkan dengan font yang terpasang (misalnya bobot 600 → "SemiBold" atau "Semi Bold", mana pun
  yang ada), ukuran, line height, letter spacing, perataan, auto width / fixed width / fixed.
- Ikon library pen.dev (Lucide, Feather, Phosphor, Material Symbols): SVG diambil dari unpkg dan disimpan di
  `~/.cache/pen-to-figma/icons`.
- Gambar lokal (relatif terhadap file `.pen` atau `.lib.pen`), termasuk WebP/SVG yang dirender ulang ke PNG.
  Gambar di atas 4096 px per sisi (batas Figma) diperkecil otomatis sampai muat.
- Flip (`flipX`, `flipY`), termasuk gabungan dengan rotasi (ikon yang dibalik vertikal).

Yang dilewati dengan catatan: `note`, `prompt`, `context`, `script`, `browser`, shader. Mesh gradient jadi
warna solid. Komponen yang tidak ditemukan jadi kotak magenta bernama "Komponen hilang: …".

## Keamanan

- Plugin hanya boleh tersambung ke `localhost:3056` (lihat `manifest.json`), tidak ke internet.
- Tool hanya membuat node baru, mengganti satu node yang disebut secara eksplisit, atau memindahkan posisi hasil
  impor (`pen_figma_arrange`). Mode `update` juga menghapus kembaran hasil impor yang sama (dicocokkan lewat
  penanda asal atau nama root yang persis sama) dan melaporkannya di `removed`; matikan dengan `duplicates: "skip"`. Tidak ada tool edit atau
  hapus bebas.

## Kalau format .pen atau Figma berubah

- Saat impor, importer memberi peringatan kalau versi dokumen lebih baru dari yang diuji (`TESTED_VERSION` di
  `server/lib/normalize.mjs`, sekarang 2.21), atau kalau ada tipe node atau properti yang belum dikenal. Peringatan
  itu muncul di hasil `pen_import`.
- `node spec/check-spec.mjs` membandingkan skema resmi di https://docs.pencil.dev/for-developers/the-pen-format
  dengan salinan `spec/pen-format.ts`. Kalau berubah, skrip mencetak baris yang baru dan yang hilang.
- Urutan memperbarui: sesuaikan `normalize.mjs` (`KNOWN_PROPS`, `TESTED_VERSION`, logika) dan `plugin/builder.js`,
  tambah fixture dan tes, `npm test`, `node plugin/build.mjs`, uji builder lewat `use_figma` di file uji, lalu
  `node spec/check-spec.mjs --write` supaya skema baru jadi acuan.
- Rutinitas Claude mingguan menjalankan langkah-langkah ini otomatis (lihat wiki `project-pen-to-figma-mcp`).
- Di Mac, ambil versi terbaru dengan `git pull` di folder repo ini. Plugin memuat
  `code.js` dari disk tiap dijalankan, dan server MCP termuat ulang tiap sesi Claude baru.

## Pengembangan

```bash
(cd server && npm install && npm test)   # uji normalizer + jembatan MCP
node plugin/build.mjs                     # sesudah mengubah plugin/builder.js atau plugin/src/main.js
```

- `server/lib/normalize.mjs`: baca `.pen`, muat library, kembangkan komponen, selesaikan variabel dan tema.
- `server/lib/assets.mjs`: ambil SVG ikon dan baca gambar.
- `server/lib/bridge.mjs`: websocket. Sesi Claude pertama memegang port, sesi berikutnya menumpang lewat sesi pertama.
- `plugin/builder.js`: membangun node Figma (bisa diuji lewat `use_figma`).
- `plugin/code.js`: hasil gabungan builder + `src/main.js`, jangan diedit langsung.

Port bisa diganti dengan variabel lingkungan `PEN_TO_FIGMA_PORT` (ingat sesuaikan juga `manifest.json` dan
`ui.html`).

Terinspirasi plugin [Pencil to Figma](https://github.com/gui-uxdoccom/pencildev-to-figma) (MIT), yang ditulis
untuk format `.pen` lama (2.9) sehingga sering gagal pada file sekarang. Kode di sini ditulis ulang.
