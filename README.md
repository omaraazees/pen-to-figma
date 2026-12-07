# Pen to Figma

Impor desain pen.dev (`.pen`) ke Figma langsung dari Claude Code. Polanya sama dengan html.to.design: plugin
dibuka di Figma desktop, Claude memanggil tool MCP. Bedanya, ini membaca file `.pen` langsung (tanpa HTML),
gratis, dan tanpa kuota.

```
Claude Code ──MCP──► server pen-to-figma (lokal) ──websocket :3056──► plugin "Pen to Figma" di Figma desktop
                     baca .pen + library, ikon, gambar               bangun layer (font lokal seperti Gilroy terbaca)
```

Aturan kerja untuk agen (kapan sync, kapan update satu node, kapan impor baru) ada di `AGENTS.md`.

## Pasang (sekali)

1. Clone repo ini ke `~/Umar Dev/Figma Plugin/pen-to-figma` (atau `git pull` kalau sudah ada):
   ```bash
   git clone https://github.com/omaraazees/pen-to-figma.git ~/"Umar Dev/Figma Plugin"/pen-to-figma
   ```
2. Di Terminal:
   ```bash
   ~/"Umar Dev/Figma Plugin"/pen-to-figma/install.sh
   ```
   Skrip ini menjalankan `npm install` dan mendaftarkan server MCP `pen-to-figma` ke Claude Code (scope user).
3. Figma desktop → **Plugins → Development → Import plugin from manifest…** → pilih
   `~/Umar Dev/Figma Plugin/pen-to-figma/plugin/manifest.json`.

## Pakai

1. Buka file Figma tujuan, jalankan **Plugins → Development → Pen to Figma**. Biarkan panelnya terbuka
   (titik hijau = tersambung ke Claude).
2. Di Claude Code (sesi baru sesudah instal), minta misalnya:
   - "Impor `iUclg` dari `~/Umar Dev/Pen.dev/Resumedone/cv-domain-integration-feature.pen` ke Figma."
   - "Impor `kW8qN` saja."
   - "Impor ulang `iUclg` dan replace section yang sedang kupilih."

Tool yang tersedia untuk Claude:

| Tool | Fungsi |
|---|---|
| `pen_list` | Daftar node di file `.pen` (id, nama, ukuran). Tidak butuh plugin. |
| `pen_sync` | Impor hanya layar yang isinya berubah sejak impor terakhir, di tempat. `dryRun` untuk melihat daftarnya dulu. |
| `pen_fonts` | Cek font yang dipakai node `.pen` dan apakah tersedia di Figma untuk semua orang. Tidak butuh plugin. |
| `pen_import` | Impor node ke Figma. Mode `new` (bawaan ditaruh sesuai susunan kanvas pen, mengikuti hasil impor lain dari file yang sama di page; `arrange: "row"` untuk berjajar di kanan isi page, jarak 600; node level atas yang berisi anak jadi Section, juga yang memakai auto layout) atau `replace` (ganti node tertentu atau yang sedang dipilih, posisi dan nama lama dipertahankan), atau `update` (tiap node mencari padanannya sendiri di page lalu diganti di tempat; yang belum ada jadi impor baru; kalau ada kembaran dari impor lama, satu diganti dan sisanya dihapus). Node yang punya comment tidak pernah dihapus (`figmaFile`, lihat "Comment Figma tetap menempel"). |
| `pen_figma_arrange` | Rapikan: pindahkan hasil impor di page ke posisi yang sama dengan kanvas pen. Kalau page berisi desain lain, susunan otomatis ditaruh di kanannya supaya tidak menimpa. Hanya posisi yang berubah. |
| `pen_figma_status` | Cek plugin tersambung, file, page, dan pilihan aktif. Dijawab juga saat plugin sibuk (`busy`, aksi yang berjalan, progres). |
| `pen_figma_check` | Periksa hasil: sidik tata letak tiap layer dan ekspor PNG node Figma, untuk dibandingkan dengan pen. Hanya membaca. |
| `pen_figma_focus` | Zoom ke node hasil impor. |
| `pen_render` | Impor lewat render browser (mode render, lihat di bawah). |

## Pakai di Figma browser (figma.com)

Plugin development hanya bisa dijalankan di Figma desktop. Supaya bisa dibuka di figma.com, plugin harus dipublish.
Server MCP tetap jalan di Mac sendiri: Claude Code dan file `.pen` tetap lokal, yang pindah ke browser hanya Figma-nya.

1. Figma desktop → **Plugins → Development → Pen to Figma → Publish**.
   - Private ke organisasi (plan Organization/Enterprise): tanpa review.
   - Community: lewat review Figma. Alasan akses localhost ada di `networkAccess.reasoning`.
2. Figma memberi id plugin baru. Ganti `"id": "pen-to-figma-local"` di `plugin/manifest.json` dengan id itu, lalu
   commit.
3. Buka file di figma.com → **Plugins** → cari "Pen to Figma" → jalankan.
4. Kalau browser (Chrome dan lainnya) minta izin akses jaringan lokal, izinkan. Tanpa izin ini titik status tetap
   merah.
5. Font lokal (misalnya Gilroy) baru terbaca di browser kalau Figma font installer terpasang.

Alamat `ws://localhost:3056` ada di `allowedDomains`, bukan `devAllowedDomains`, karena daftar dev tidak berlaku
untuk plugin yang sudah dipublish. Kalau port server diganti (`PEN_TO_FIGMA_PORT`), port di manifest dan
`plugin/ui.html` ikut diganti, lalu publish ulang.

## Yang ditangani

- Format `.pen` 2.26 (spesifikasi resmi: https://docs.pencil.dev/for-developers/the-pen-format), plus bentuk lama
  `icon_font` dan stroke objek, dan dokumen lama tanpa page.
- **Page** (2.26): anak dokumen berupa `page`. Node level atas = anak semua page, jadi `pen_list`, `pen_sync`, dan
  susunan kanvas tetap memakai layar di dalam page. Hasil `pen_list` memuat `pages` dan nama page tiap node; id page
  boleh dipakai sebagai `parentId` atau sebagai node impor (berarti semua node level atas di page itu). Semua page
  diimpor ke page Figma yang sedang terbuka.
- **Library `imports`** (alias `H:` dan seterusnya): komponen dari `.lib.pen` dimuat dari disk.
- Komponen dan instance (`ref`): override properti, override bersarang (`a/b`), ganti node (`type`), ganti anak
  (`children`/slot). Hasilnya layer biasa (bukan instance Figma).
- **Varian** (2.26): `ref` ke node `variants` memakai varian pertama yang cocok dengan `variant` (sumbu yang tidak
  disebut memakai nilai pertamanya). Override `descendants` dengan `variant` atau `ref` mengganti varian atau
  komponen instance bersarang. Node `variants` di kanvas dibangun sebagai frame biasa berisi semua varian.
- Variabel `$nama` dan tema (`theme` per node).
- Auto layout (arah, gap, padding, justify/align, `fill_container`, `fit_content`, posisi absolut), frame tanpa
  layout, group, clip.
- Fill solid, gradien linear/radial/angular, gambar (cover/contain/stretch), stroke (per sisi, inner/center/outer),
  bayangan, blur, background blur, sudut per pojok, opacity, rotasi, garis putus-putus (`strokeDash`).
- Teks: font dicocokkan dengan font yang terpasang (misalnya bobot 600 → "SemiBold" atau "Semi Bold", mana pun
  yang ada), ukuran, line height, letter spacing, perataan, auto width / fixed width / fixed.
- Ikon library pen.dev (Lucide, Feather, Phosphor, Material Symbols): SVG diambil dari unpkg dan disimpan di
  `~/.cache/pen-to-figma/icons`.
- Gambar lokal (relatif terhadap file `.pen` atau `.lib.pen`), termasuk WebP/SVG yang dirender ulang ke PNG.
  Gambar di atas 4096 px per sisi (batas Figma) diperkecil otomatis sampai muat.
- Flip (`flipX`, `flipY`), termasuk gabungan dengan rotasi (ikon yang dibalik vertikal).

Yang dilewati dengan catatan: `note`, `prompt`, `context`, `script`, `browser`, shader. Mesh gradient jadi
warna solid. Komponen yang tidak ditemukan jadi kotak magenta bernama "Komponen hilang: …".

## Mode render (`pen_render`)

Cara yang sama dengan html.to.design, tapi gratis dan dijalankan dari Claude: HTML ekspor pen.dev dirender di
Chromium lokal (Playwright global), lalu posisi, ukuran, dan gaya tiap elemen dari hasil render dibangun jadi layer
Figma berposisi tetap. Tata letak tidak dihitung ulang, jadi hasilnya mengikuti render browser. Tanpa auto layout.

1. Di MCP pencil: `Export([id], "html-css", "<path>.html", {includeLayerIds: true})`.
2. `pen_render` dengan `htmlFile`, `assetDir` (folder file `.pen`, untuk gambar relatif), dan `targets`
   (`{idPen: idFigma}`) untuk mengganti Section atau frame lama di tempat. Id node lama dan frame anak yang namanya
   sama dipakai ulang, jadi link Figma tetap hidup; posisi dan nama lama dikembalikan walau impor berhenti di tengah.
   Tanpa `targets` hasilnya jadi layar baru di kanan isi page.

Yang ditangani: gradien (juga teks dan border bergradien), bayangan, blur, outline, radius termasuk elips,
transform (rotasi, skala), gambar lokal, ikon SVG, teks dengan patahan baris yang disamakan dengan Chrome, dan teks di
bawah 1 px (thumbnail resume) yang dibangun sebagai vektor. Selisih yang tersisa: mesin teks kanvas pen sedikit lebih
rapat dari browser, jadi patahan baris kadang beda satu kata dari pen.

## Push per layar ke frame yang sudah diatur di Figma

Kalau susunan section diatur di Figma dan tautan ke layar harus tetap hidup, kirim per layar:

- `pen_import` dengan `mode: "update"`, `nodeIds` berisi id layar pen, dan `onlyExisting: true`. Tiap layar dicari
  lewat penanda asal di seluruh page (ikut walau sudah dipindah ke section lain), lalu isinya diganti di tempat.
  Id frame, posisi, dan nama di Figma tetap. Layar yang belum punya pasangan dilewati dan dilaporkan di `notFound`.
- `dryRun: true` menunjukkan dulu frame Figma mana yang akan diganti untuk tiap layar, tanpa mengubah file.
- Frame tanpa penanda (dibuat sebelum penanda ada atau lewat alat lain) diganti dengan `mode: "replace"` dan
  `replaceNodeId`. Sesudah itu frame itu berpenanda dan ikut cara di atas.

## Comment Figma tetap menempel

Comment Figma disimpan di level file dan menempel ke id node (biasanya layar atau frame level atas). Plugin tidak
pernah menghapus comment, tapi kalau node lama dihapus lalu diganti node baru, pin comment lepas dari layarnya.

- Update di tempat (bawaan mode `update` dan `pen_sync`) mempertahankan id layar, jadi comment aman.
- Sebelum impor, server membaca comment file lewat REST API Figma dan mengirim id node ber-comment ke plugin.
  Node itu tidak pernah dihapus atau diganti node baru: `inPlace: false` dipaksa di tempat, kembaran dan layar yang
  sudah tidak ada di pen dibiarkan, dan root yang tipenya berubah (frame lawan section) tidak diperbarui. Semuanya
  dilaporkan di `commentKept`, hasil cek di `commentCheck`.
- Kunci file: plugin publik tidak mendapat `figma.fileKey`, jadi isi `figmaFile` (tautan atau kunci file Figma) sekali
  di `pen_import` atau `pen_sync`. Kuncinya diingat per nama file di `~/.cache/pen-to-figma/file-keys.json`.
- Token: `FIGMA_TOKEN`, atau Keychain macOS service `figma-pat` (ganti lewat `PEN_TO_FIGMA_KEYCHAIN`). Simpan atau
  perbarui dengan `~/Umar Dev/bin/figma-token --set`.
- Kalau comment tidak bisa dicek (kunci belum ada, token kosong atau kedaluwarsa), impor tetap jalan dan
  `warnings` menyebut alasannya.

## Impor hanya yang berubah (`pen_sync`)

- Tiap impor menyimpan sidik isi pen (hash) di frame layar dan section hasil impor.
- `pen_sync` menghitung sidik layar di file `.pen` sekarang, membandingkannya dengan yang tersimpan di Figma, lalu
  hanya mengimpor ulang layar yang berbeda, di tempat (id, posisi, nama di Figma tetap). Layar lain tidak disentuh.
- Posisi dan nama layar di pen tidak ikut sidik, karena keduanya diatur di Figma. Gambar lokal ikut lewat ukuran
  dan waktu ubah berkas.
- Frame dari impor sebelum fitur ini belum punya sidik dan dianggap berubah. `assumeCurrent: true` mencatat sidik
  tanpa mengimpor, untuk kalau Figma memang sudah sesuai pen.
- Yang tidak disinkronkan: layar yang belum ada di Figma (`notInFigma`), kembar (`duplicates`), yang diubah orang
  (`editedSkipped`, kecuali `overwriteEdited`), dan perubahan di luar layar seperti judul section
  (`outsideScreensChanged`).
- Sync bertahap (bawaan; `patch: false` untuk mematikan): di dalam layar yang berubah, hanya layer yang berubah yang
  dibangun ulang. Bagian lain dipakai apa adanya, frame yang berubah diperbarui di tempat, jadi id layar dan bagian
  di dalamnya tetap. Berlaku untuk hasil impor yang sudah punya sidik per layer (`pk`, dicatat sejak build
  `14e84d75`); impor lama dibangun ulang utuh sekali dulu.
- Impor satu bagian di dalam layar: `pen_import` mode `update` dengan id node mana pun (misalnya satu blok review).
  Plugin mencarinya lewat jalur dari root hasil impor dan hanya mengganti bagian itu, id-nya tetap.

## Ketepatan lebih dulu, lalu kecepatan

Sejak 20 Okt 2026 plugin mengutamakan ketepatan: trik yang lebih cepat tapi bisa menghasilkan layer yang salah mati
secara bawaan.

- Salin bagian berulang (`cloneRepeats`) mati; nyalakan dengan `cloneRepeats: true` hanya untuk impor besar yang
  hasilnya akan dicek.
- Sidik per layer memuat revisi pembangun (`OUTPUT_REV` di `plugin/builder.js`). Perbaikan yang mengubah hasil
  menaikkan revisi itu, jadi bagian yang dibangun versi lama tidak dipakai ulang oleh update bertahap.
- Impor lama tanpa sidik per layer tidak diberi sidik otomatis oleh `pen_sync` (bisa berasal dari versi dengan bug);
  hanya dengan `assumeCurrent: true`.
- Update bertahap tetap aktif: bagian yang sidiknya sama persis dengan pen pada revisi pembangun yang sama memang
  identik.

## Uji piksel terhadap pen.dev

Cara ini meniru OpenPencil: pen.dev sendiri yang jadi acuan. `test/fixtures/pen-oracles/probes.pen` berisi satu
frame kecil (240 x 160) per fitur yang diterjemahkan pembangun: isian dan sudut, garis per perataan dan per sisi,
tiga jenis gradien, bayangan, blur, auto layout, gaya teks, bentuk, rotasi dan cermin, path, ikon pustaka, gambar,
opasitas dan potong, komponen dengan override, variabel dengan tema. PNG acuannya (`P01.png` dan seterusnya, skala 2)
diekspor langsung dari pen.dev.

1. Impor probe ke file Figma uji: `pen_import` file `probes.pen`, node `P01` sampai `P20`, mode `new`.
2. `pen_figma_compare` dengan `file` dan `oracleDir` folder itu. Batas per probe ada di `manifest.json`.
   Server lama tanpa alat itu: ekspor dengan `pen_figma_check` (`outDir`, `scale: 2`) lalu
   `node test/oracle/compare.mjs <outDir> P01=<idFigma> ...`.
3. Hasil per probe: persen piksel beda (selisih kanal di atas 24 dari 255, supaya anti-alias tidak dihitung), kotak
   area beda, PNG Figma, dan gambar selisih (merah = beda) di `hasil/` (tidak masuk git).

Hasil 24 Okt 2026: 20 dari 20 lulus, sesudah perbaikan ikon (butir 18) dan baseline teks (butir 19). P11 dan P12
memakai batas 4 dan 5 persen karena rasterisasi huruf Figma dan pen berbeda.

Ikon pustaka mengikuti sumber yang dipakai pen.dev sendiri: lucide-static 0.563.0 dan Material Symbols opsz 24
dengan bobot bawaan 200 (BUGS.md butir 18).

Probe baru: tambah di `test/oracle/make-probes.mjs`, jalankan, buka `probes.pen` di pen.dev, lalu
`Export(["Pxx"], "png", "<folder pen-oracles>", {scale: 2})` lewat MCP pencil. Perbaikan pembangun dianggap selesai
kalau probe yang menyangkut fitur itu lulus.

## Kecepatan

- Dengan `cloneRepeats: true`, bagian yang identik dan berulang (sidebar, header, kartu) dibangun sekali per impor lalu disalin (`clone`). Kunci
  "identik" memuat semua properti, isi teks, dan posisi anak; hanya posisi akar bagian itu yang boleh beda.
- Tiap salinan dicek sesudah ditempatkan: ukurannya harus sama dengan templat saat templat dibangun. Kalau beda
  (misalnya bagian selebar kolom yang disalin dari layar desktop ke tablet), salinan dibuang dan bagian itu dibangun
  normal. Bagian yang dua kali ditolak tanpa pernah diterima tidak dicoba disalin lagi. Matikan seluruhnya dengan
  `cloneRepeats: false`.
- Layer diatur lengkap sebelum dipasang ke induknya, font dan gambar disimpan selama plugin terbuka, ikon yang sama
  diurai sekali, file pen dibaca dengan `JSON.parse` dan disimpan selama tidak berubah, dan impor besar dikirim per
  potongan (12.000 node).
- Hasil terukur di file uji, sidik tata letak sama persis dengan impor tanpa salin: 9 layar funnel 1920 35 detik jadi
  11,8 detik; template Copenhagen (106 layar) 99 jadi 53 detik; template Florence (106 layar) 103 jadi 94 detik.
  Seluruh berkas Resumedone (19 root, 177.361 layer) ke halaman kosong: 417 detik, lawan 1.092 detik tanpa salin;
  1.293 dari 1.293 layar identik.
- Kecepatan Figma turun kalau halaman tujuan sudah berisi banyak layer: Florence 94 detik di halaman kosong, 182 detik
  di halaman yang sudah memuat ratusan ribu layer. Mode `update` dengan `inPlace: false` membangun dulu di samping isi
  lama, jadi selama impor halaman memuat dua kali lipat. Untuk impor besar, pakai halaman yang ringan.
- Memori Figma per file terbatas. Satu salinan berkas Resumedone utuh muat, tapi beberapa impor besar di file yang
  sama bisa membuat Figma kehabisan memori dan membuka file dalam mode pemulihan.
- Aturan mengubah pembangun: uji di file uji, bandingkan dengan `pen_figma_check` (sidik harus sama dengan patokan
  dari versi sebelumnya), baru dipakai di file tim. Path sebagai vektor langsung sempat dicoba dan dibatalkan
  (gambar sedikit berbeda, tidak lebih cepat).

## Font

Plugin berjalan di aplikasi desktop, yang ikut melihat font di komputermu. Jadi font yang hanya terpasang lokal
tampil benar di layarmu, tapi orang lain melihat font hilang. Untuk mencegahnya:

- `spec/figma-fonts.json` menyimpan daftar keluarga font yang tersedia di Figma (bawaan, Google, organisasi),
  diambil dari server Figma. `pen_import` membandingkannya dengan font di desain dan menaruh peringatan di baris
  pertama `warnings` kalau ada yang tidak tersedia, juga di `fontsNotInFigma`.
- `pen_fonts` melakukan pengecekan yang sama tanpa mengimpor.
- `fontMap` mengganti keluarga font saat impor, misalnya `{"Inter Tight": "Inter"}`.
- `spec/figma-font-styles.json` menyimpan bobot yang tersedia untuk keluarga yang sering dipakai, jadi bobot yang
  tidak ada di Figma ikut diperingatkan. Font organisasi yang baru dipasang cukup ditambahkan ke `tambahan` di
  berkas itu.
- Daftar itu perlu diperbarui kalau organisasi menambah font. Caranya: jalankan `listAvailableFontsAsync` lewat
  Figma MCP dan bangun ulang filternya (lihat catatan di berkas itu dan di `server/lib/fonts.mjs`).

## Keamanan

- Plugin hanya boleh tersambung ke `localhost:3056` (lihat `manifest.json`), tidak ke internet.
- Tool hanya menyentuh node buatannya sendiri. Tiap hasil impor diberi penanda asal (plugin data, tidak terlihat di
  nama layer) berisi id node pen dan nama berkas. Mode `update` dan `pen_figma_arrange` hanya mencari node
  berpenanda itu, jadi desain orang lain di file yang sama tidak pernah diganti, dipindah, atau dihapus.
- Salinan buatan orang dikenali dan dibiarkan. Penanda mencatat id node aslinya; salinan di Figma membawa penanda
  yang sama tapi id-nya berbeda, jadi mode `update` tidak mengganti atau menghapusnya, hanya melaporkannya di
  `copiesLeft`.
- Hasil impor yang isinya sudah diubah orang tidak ditimpa. Saat impor, plugin mencatat jumlah layer dan jumlah
  karakter teks, posisi dan ukuran semua layer di dalamnya, serta tampilan tiap layer (isian, garis, efek, opasitas,
  tampil atau sembunyi). Kalau saat `update` beda, node itu dilewati dan dilaporkan di `editedSkipped`. Timpa dengan
  `overwriteEdited: true`. Hasil impor sebelum 24 Okt 2026 sidiknya belum memuat tampilan, jadi ganti warna di sana
  baru terbaca sesudah node itu diimpor atau di-sync ulang sekali.
- Kalau hasil impor asli untuk root yang sama lebih dari satu (impor baru dijalankan dua kali), satu diganti dan
  sisanya dihapus, dilaporkan di `removed`. Matikan dengan `duplicates: "skip"`.
- Figma tidak menyimpan siapa pembuat tiap layer, jadi plugin tidak bisa tahu nama desainernya. Yang dicatat hanya
  siapa yang menjalankan impor (`importedBy`).
- `matchByName: true` memperluas pencocokan ke node tanpa penanda yang namanya persis sama. Pakai hanya untuk
  section lama, dan cek dulu isi page-nya.
- Susunan kanvas pen (`arrange: "pen"`, `pen_figma_arrange`) otomatis ditaruh di kanan desain lain di page.
- Mode `replace` dan `update` mengganti isi di dalam section atau frame lama, bukan nodenya, jadi id node dan tautan
  Figma ke section serta layar di dalamnya tetap hidup. Layar dicocokkan lewat penanda asal; layar baru ditambah,
  layar yang sudah tidak ada di pen dibuang. `inPlace: false` kembali ke cara lama (node baru, id berubah), kecuali
  untuk node yang punya comment (lihat "Comment Figma tetap menempel").
- Mode `replace` mengganti tepat satu node yang disebut. Tidak ada tool edit atau hapus bebas.

## Kalau format .pen atau Figma berubah

- Saat impor, importer memberi peringatan kalau versi dokumen lebih baru dari yang diuji (`TESTED_VERSION` di
  `server/lib/normalize.mjs`, sekarang 2.26), atau kalau ada tipe node atau properti yang belum dikenal. Peringatan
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
