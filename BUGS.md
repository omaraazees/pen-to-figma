# Catatan bug Pen to Figma

Dicatat 11 Okt 2026 dari sesi impor besar ke file Resumedone A/B test, page .CV Domain
(delapan root dari `cv-domain-integration-feature.pen`, sekitar 35.000 node Figma). Build plugin `db0071e8`.

Tiap butir diberi tanda: **Terbukti** (terlihat langsung di sesi) atau **Dugaan** (dibaca dari kode, belum diuji).

## 1. `pen_figma_arrange` tidak menjawab, lalu plugin ikut diam

**Terbukti.**

- Urutan kejadian: lima panggilan `pen_import` selesai normal. Sesudah itu delapan section lama dihapus lewat
  Figma MCP (`use_figma`), lalu `pen_figma_arrange` dipanggil dengan `offsetX: -21496`, `offsetY: -3221`.
- Hasil: "Plugin tidak menjawab dalam 60 detik." Posisi section dicek lewat server sesudahnya dan belum berubah.
- Beberapa menit kemudian `pen_figma_status` juga gagal: "Plugin tidak menjawab dalam 10 detik."
- Di saat yang sama aplikasi Figma Umar beku.

**Dugaan penyebab.** Fungsi `arrange` di `plugin/builder.js` sendiri ringan (hanya membaca `getPluginData` anak
level atas dan mengubah x, y). Jadi kemungkinan besar bukan `arrange` yang macet, tetapi thread utama Figma yang
sedang sibuk: baru menerima sekitar 35.000 node baru, lalu penghapusan delapan section besar dari luar plugin.
Selama thread utama sibuk, plugin tidak bisa membalas pesan apa pun. Ini belum diuji ulang.

**Status 11 Okt (build `0ab2a066`): diringankan, penyebab pasti belum diuji ulang.** `arrange` tidak lagi menggeser
layar ke hasil kecuali diminta (`focus: true`), batas waktunya naik ke 15 menit, dan `status` dijawab dari panel
sehingga plugin sibuk bisa dibedakan dari plugin mati. Kalau thread utama Figma memang beku, `arrange` tetap
menunggu, tapi tidak lagi dilaporkan gagal lalu jalan diam-diam (butir 2). Belum diuji di file besar.

## 2. Permintaan yang kena timeout tidak dibatalkan

**Dugaan, dari kode.**

- `server/lib/bridge.mjs` `request()`: saat timer habis, server hanya menghapus `pending` dan melempar error.
  Pesan ke plugin sudah terkirim dan tidak ditarik.
- `plugin/src/main.js`: semua permintaan masuk satu antrean (`queue = queue.then(...)`).
- Akibat: `arrange` yang dilaporkan gagal masih bisa jalan belakangan saat Figma longgar, dan memindahkan section
  sesudah orang lain atau alat lain mengatur posisinya. Pemanggil mengira tidak terjadi apa apa.
- Di sesi ini tidak merusak karena posisi yang kemudian diatur manual memakai geseran yang sama.

**Usul.** Beri tiap permintaan batas waktu di sisi plugin juga (plugin menolak menjalankan permintaan yang sudah
lewat tenggatnya), atau kirim pesan `cancel` dari server saat timeout.

**Status: diperbaiki, teruji lewat simulasi.** Server mengirim `deadline` di tiap permintaan
(`server/lib/bridge.mjs`). Panel menolak permintaan yang tiba sesudah tenggat, dan sandbox memeriksa lagi saat
gilirannya tiba di antrean (`plugin/src/main.js`). Permintaan yang sudah mulai dikerjakan tidak dihentikan di
tengah jalan.

## 3. Tidak bisa membedakan plugin sibuk dengan plugin mati

**Terbukti gejalanya, penyebab dari kode.**

- `status` ikut antre di belakang pekerjaan lain, dan batas waktunya 10 detik.
- Saat impor atau Figma sedang berat, `pen_figma_status` gagal dengan pesan yang sama seperti kalau plugin
  tertutup.

**Usul.** Jawab `status` di luar antrean, dan sertakan `busy: true` beserta aksi yang sedang berjalan.

**Status: diperbaiki, teruji lewat simulasi.** `status` dijawab oleh panel (`plugin/ui.html`, `statusNow`), bukan
sandbox, jadi tetap terjawab selama impor. Isinya ditambah `busy`, `running` (aksi, lama berjalan, progres node),
dan `queued`. Info file, page, dan pilihan diambil dari kabar terakhir sandbox.

## 4. Batas waktu `arrange` tetap 60 detik

**Terbukti.** `server/server.mjs` baris 203 memakai `timeoutMs: 60000`, padahal impor memakai 15 menit. Di file
sebesar ini 60 detik tidak cukup kalau Figma sedang menggambar ulang.

**Status: diperbaiki.** `arrange` memakai batas waktu yang sama dengan impor, 15 menit (`LONG_TIMEOUT`).

## 5. Selisih jumlah node tanpa penjelasan

**Terbukti.** Hasil impor melaporkan `penNodes` lebih besar dari `figmaNodesCreated`, dengan `warnings: []`.

| Root pen | penNodes | figmaNodesCreated | Selisih |
| --- | --- | --- | --- |
| `JcbWY` | 8143 | 7888 | 255 |
| `pnhk9` | 8135 | 7880 | 255 |
| `sOrq7` | 8118 | 7863 | 255 |
| `aeD67` | 4608 | 4550 | 58 |
| `pduGd`, `mkPWl`, `KusWc`, `iUclg` | 6620 | 6616 | 4 |
| `pduGd` ke file Untitled | 1601 | 1600 | 1 |

Jumlah layar per section cocok dengan versi lama, jadi belum terlihat ada layar yang hilang. Yang belum jelas:
node apa yang dilewati. Selisih 255 yang sama persis di tiga funnel dashboard menunjuk ke satu jenis node yang
berulang. Belum diselidiki.

**Usul.** Laporkan node yang dilewati per jenis di `warnings`.

**Status: penyebab ketemu dan diperbaiki.** Ini salah hitung, bukan node yang hilang. Section root dan node `group`
dibuat di Figma tapi tidak ikut dihitung: `JcbWY` punya 254 group ditambah 1 section (255), `aeD67` 57 group
ditambah 1 (58), `pduGd` 1 section (1). Sekarang keduanya dihitung. Node yang benar-benar tidak menjadi layer
dicatat lewat `tryCreate` dan dilaporkan di `lostNodes` serta `warnings`.

## 6. Font hilang tidak dilaporkan

**Terbukti.**

- File Untitled: sesudah impor `pduGd`, server Figma melaporkan Gilroy hilang di ke-342 teks. Plugin
  mengembalikan `warnings: []`. Di komputer Umar tampil benar karena Gilroy terpasang lokal.
- File Resumedone A/B test: Copenhagen (`iUclg`) dilaporkan 424 teks Inter Tight hilang saat pertama dicek.
  Tiga funnel dashboard masing masing sempat melaporkan 5 teks hilang, lalu nol saat dicek ulang.
- Plugin memeriksa font dari sisi aplikasi desktop, jadi font yang hanya ada di komputer lokal lolos tanpa
  peringatan walau orang lain akan melihat font hilang.

**Usul.** Sesudah impor, hitung `hasMissingFont` dan sebutkan keluarga font yang bukan font Google atau font
organisasi.

**Status: diperbaiki, penyebab dipastikan di file asli.** Dicek lewat server Figma di page .CV Domain:

- Inter Tight memang tidak ada di Figma. `loadFontAsync` menjawab "The font family Inter Tight does not exist", dan
  dari 1.944 keluarga yang tersedia hanya ada "Inter". Jadi 424 teks Copenhagen terlihat hilang bagi siapa pun
  yang tidak memasang Inter Tight sendiri. Ini bukan salah impor: desain pen memakai font yang tidak dimiliki Figma.
- Gilroy aman. Gilroy adalah font organisasi dan tersedia di server. Lima teks Gilroy ExtraBold per funnel yang
  sempat dilaporkan hilang jadi nol saat dicek ulang: itu sementara, font belum selesai dimuat di sisi server.
- Di file Untitled, Gilroy terbaca hilang di semua teks karena file itu ada di draf pribadi, di luar organisasi.

Yang dipasang: `spec/figma-fonts.json` (acuan keluarga font yang tersedia di Figma), `server/lib/fonts.mjs`,
peringatan di baris pertama hasil `pen_import` beserta `fontsNotInFigma`, tool baru `pen_fonts` untuk mengecek
sebelum impor, dan pilihan `fontMap` untuk mengganti keluarga font saat impor.

Yang masih perlu keputusan Umar untuk Copenhagen: minta admin memasang Inter Tight sebagai font organisasi (desain
tetap), atau ganti fontnya.

## 7. Impor memaksa Figma menggambar semua hasil sekaligus

**Dugaan, dari kode.** `plugin/src/main.js` memanggil `figma.viewport.scrollAndZoomIntoView(nodes)` untuk semua
node hasil impor sebelum membalas. Untuk section berisi 8.000 node, ini memaksa render penuh di tiap impor dan
bisa ikut menyumbang beku di butir 1.

**Usul.** Beri pilihan `focus: false`, dan pakai itu untuk impor beruntun.

**Status: diperbaiki.** Pilihan `focus` ada di `pen_import` dan `pen_figma_arrange`. Bawaan impor: layar hanya
digeser kalau hasilnya sampai 3000 layer. Bawaan `arrange`: tidak digeser.

## 8. Pemindaian satu page penuh di tiap impor

**Dugaan, dari kode.** `plugin/builder.js` baris 772 memanggil `page.findAllWithCriteria({ pluginData: ... })`
di tiap impor untuk mencari kembaran, dan `fingerprint()` memanggil `node.findAll(() => true)` atas seluruh
section. Di page berisi puluhan ribu node, biayanya naik di tiap impor berikutnya.

**Status: diperbaiki sebagian.** Pemindaian penanda sekarang sekali per panggilan impor (`indexMarked`), bukan
sekali per root, dan hanya di mode `update`. `fingerprint()` masih menelusuri seluruh section sekali sesudah tiap
root dibuat; dibiarkan karena itu dasar deteksi suntingan.

## 9. Rapikan bisa memindahkan salinan buatan orang

**Terbukti lewat uji asap, sudah diperbaiki (build `a28a06a2`).** `arrange` mencocokkan node lewat penanda asal
tanpa memeriksa apakah node itu hasil impor asli. Salinan yang dibuat orang di Figma membawa penanda yang sama,
jadi kalau urutannya lebih dulu di page, salinan itulah yang dipindah. Sekarang `arrange` dan penjangkaran
`arrange: "pen"` hanya memakai hasil impor asli (`isOriginal`).

## 10. Ikon garis (path ber-viewBox dengan stroke) jadi kotak

**Terbukti, sudah diperbaiki (build `193c795c`, 19 Okt 2026).** Ditemukan di file Resumedone A/B test, page
LinkedIn Parser: ikon dokumen di kartu "Keep content", tanda centang di kartu pilihan, dan ikon "Headings only"
muncul sebagai kotak bergaris, dan lingkaran centang tampak terpotong oleh kotak putih.

- Penyebab: `createPath` membangun path yang punya `viewBox` sebagai frame pembungkus hasil `createNodeFromSvg`.
  Sesudah itu `configureNode` memanggil `applyStroke` pada node yang dikembalikan, yaitu frame pembungkus itu.
  Stroke jadi milik kotak frame, bukan milik garis vektor di dalamnya. Garis terbuka tanpa fill (gaya ikon
  lucide yang di-detach) jadi tidak terlihat, yang tampak hanya bingkai kotaknya.
- Perbaikan: untuk path yang hasilnya frame, stroke frame dikosongkan dan `applyStroke` dipasang ke tiap vektor
  anaknya. Path tanpa `viewBox` tidak berubah karena sejak awal mengembalikan vektor langsung.
- Uji: `test/builder.test.mjs` "stroke path ber-viewBox dipasang ke garis, bukan ke frame pembungkus".
- Catatan: tebal stroke dipakai apa adanya dalam piksel, sama dengan pen, karena SVG sudah diskalakan ke ukuran
  node sebelum stroke dipasang. `strokeLinecap` dan `strokeLinejoin` ikut kalau ada di pen.

## 11. Instance komponen ikut jadi absolut di x 0 (badge centang menutupi isi field)

**Terbukti, sudah diperbaiki (19 Okt 2026).** Ditemukan di file Resumedone A/B test, page LinkedIn Parser, hero
Landing page - Creative (semua lebar layar): kotak hijau "Valid" di field FIRST NAME dan CITY menempel di kiri,
menutupi teks "Emily" dan "New York". Di pen badge itu ada di kanan teks.

- Penyebab: badge adalah ref ke komponen library `7:m7KdB` (Validation badge). Akar komponen itu menyimpan
  `layoutPosition: absolute` dengan x 0, y 0, yaitu penempatannya di file library asal. Pen tidak mewariskan
  penempatan akar komponen ke instance, jadi di pen badge tetap ikut alur auto layout. `expandRef` di
  `server/lib/normalize.mjs` sudah membuang `x` dan `y` akar komponen, tapi `layoutPosition` ikut terbawa.
  Plugin lalu memasang `layoutPositioning = 'ABSOLUTE'` dengan x 0, dan teks `fill_container` mengambil seluruh
  lebar.
- Perbaikan: `expandRef` juga membuang `layoutPosition` akar komponen. Instance yang sendiri memasang
  `layoutPosition: absolute` (dengan x, y miliknya) tetap absolut.
- Uji: `test/normalize.test.mjs` "layoutPosition absolute di akar komponen tidak ikut ke instance".
- Catatan: perbaikan ada di server, bukan di plugin Figma. Server MCP yang sudah jalan sebelum perbaikan masih
  memakai kode lama; impor ulang lewat proses baru (`node server/_call.mjs pen_import ...`) atau sesi baru. Sesudah
  impor ulang section Creative (`update`, `inPlace`), 40 badge Valid tidak ada lagi yang absolut dan id section
  tetap.

## 12. Perubahan kecil membangun ulang seluruh section

**Terbukti, sudah diperbaiki dan aktif bawaan (19 Okt 2026, diuji di file Resumedone A/B test).** Mengubah satu
teks testimoni di "Landing page - Creative" (LinkedIn Parser) membuat sync membangun ulang 11.810 layer.

- Penyebab: `pen_sync` hanya mengenali layar satu tingkat di bawah root tanpa auto layout. Root yang susunannya
  root, flow row, frame Screens, lalu layar dianggap satu layar utuh, dan update di tempat (`adoptFrame`)
  membuang semua anak lama lalu memasukkan hasil bangun baru.
- Perbaikan: tiap layer hasil impor diberi sidik isi subpohon (`pk`). Dengan `patch: true`, update menelusuri
  pohon lama bersama pohon pen: bagian yang sidiknya sama dipakai apa adanya, frame yang berubah diperbarui di
  tempat (id tetap), hanya layer yang berubah yang dibangun ulang. Bagian fill di induk tanpa auto layout tidak
  dipakai ulang karena ukurannya dihitung saat dibangun. Node yang memakai gambar lokal diberi revisi berkas
  (`imageRev`) supaya gambar yang diganti di tempat ikut terbaca.
- Hasil impor sebelum build ini belum punya sidik per layer: update pertama tetap membangun ulang utuh sekali dan
  mencatat sidiknya.
- Uji: `test/builder.test.mjs` "update hanya membangun ulang bagian yang berubah, id lain tetap".
- Impor satu bagian di dalam layar (`pen_import` mode update dengan id node dalam, misalnya blok review `KMx84`):
  server mengirim jalur dari root ke node itu, plugin mencarinya di Figma dan hanya mengganti bagian itu.
- Uji di Figma (Landing page - Creative, 11.810 layer): tanpa perubahan 3 detik, 0 layer dibangun, sidik identik.
  Satu teks diubah (lewat salinan pen; gambar ikut terbaca berubah karena salinan tidak membawa folder gambarnya):
  51 layer dibangun, 11.369 dipakai ulang, 13 detik, lalu dikembalikan dan sidik akhirnya identik dengan awal.
  Sebelumnya 55 detik dan 11.810 layer. Impor `KMx84` saja: 2 detik, sidik seluruh landing page (26.477 layer) tetap.

## 13. Sync pertama pada impor lama tetap membangun ulang hampir semuanya

**Terbukti, sudah diperbaiki (19 Okt 2026).** Di sesi lain, sync sesudah merapikan ikon membangun 19.503 layer di
LinkedIn Parser, padahal yang berubah hanya ikon. Bagian yang diimpor sebelum ada sidik per layer tidak bisa
dikenali sebagai sama, jadi semua teks dan ikonnya dibangun ulang (frame tetap dipakai ulang lewat nama).

- Perbaikan: `pen_sync` memberi sidik per layer pada layar yang isinya masih sama dengan pen tapi belum punya sidik
  (`stampKeys`): pohon Figma dan pen ditelusuri bersama, tidak ada yang dibangun. Frame hanya diberi sidik kalau
  seluruh isinya cocok (jumlah anak, tipe, nama), jadi isi yang sudah diubah orang tidak ikut dianggap sama.
- Uji di Figma: Creative 11.810 layer diberi sidik dalam 1,9 detik, landing page 25.538 layer dalam 3,3 detik, lalu
  update tanpa perubahan membangun 0 layer di keduanya. Uji builder: "impor lama tanpa sidik per layer diberi sidik".
- Laporan `pen_sync` kini memuat `reusedLayers`, `patched`, dan `seconds`, supaya impor ulang besar langsung terlihat.
- Diubah 20 Okt 2026 (ketepatan lebih dulu): pencatatan sidik pada impor lama kini hanya dengan `assumeCurrent: true`,
  karena impor lama bisa berasal dari versi pembangun yang masih punya bug (misalnya butir 10 dan 16), dan mencatat
  sidiknya mengunci hasil yang salah.
- Yang tetap tidak bisa: layar lama yang isinya sudah berubah sebelum sidiknya dicatat. Layar itu dibangun ulang
  bertahap sekali (frame dipakai ulang, teks dan ikon dibangun), sesudah itu bertahap penuh.

## 14. Sync bertahap menimpa nama root yang diganti di Figma

**Terbukti, sudah diperbaiki (19 Okt 2026, dilaporkan sesi lain).** Root `38650:2` yang diganti nama oleh Umar di
Figma ("Landing page - EnhanceCV Mirror ") kembali ke nama pen sesudah `pen_sync`, dua kali.

- Penyebab: `patchFrame` menyalin nama dari frame hasil bangun (`old.name = made.name`) dan `patchRoot` memakainya
  untuk root juga. Ganti di tempat dan replace sudah menghormati `keepName`, jalur patch belum.
- Perbaikan: `patchRoot` mempertahankan posisi dan nama root, kecuali `keepName: false`. Nama layer di dalam layar
  tetap mengikuti pen.
- Uji: tes builder "impor lama tanpa sidik per layer..." memeriksa nama root dari Figma tetap. Di Figma: dua kali sync,
  nama root tetap.

## 15. Creative selalu terbaca berubah di `pen_sync`

**Terbukti, sudah diperbaiki (19 Okt 2026, dilaporkan sesi lain).** `jz4F0` selalu dilaporkan "isi berubah", juga
dryRun tepat sesudah sync yang membangun 0 layer.

- Penyebab: sidik isi layar menggabungkan revisi gambar menurut urutan `norm.images`. Urutan itu bergantung pada root
  lain yang ikut dinormalisasi. Sync dua root (`z4H3RT`, `jz4F0`) dan impor satu root menghasilkan urutan berbeda
  untuk gambar yang dipakai bersama, jadi sidik Creative tidak pernah cocok. Urutan yang sama juga dipakai untuk
  revisi gambar di sidik per layer.
- Perbaikan: daftar gambar diurutkan menurut path di `imageStatsOf` dan `markImageRevisions`.
- Uji di Figma: sync pertama sesudah perbaikan membaca kedua root berubah sekali (sidik lama), membangun 0 layer dan
  memakai ulang 37.346 dalam 6,6 detik; sync kedua dan dryRun membaca keduanya tidak berubah.

## 16. Gradien angular mulai dari kanan, bukan dari atas (pita #OpenToWork bergeser)

**Terbukti, sudah diperbaiki (20 Okt 2026, build `5654b444`).** Ditemukan di file Resumedone A/B test, page LinkedIn
Parser: pita hijau #OpenToWork di foto kartu LinkedIn (Mirror 1920/1440/920, Creative semua lebar) muncul di kiri atas
foto, padahal di pen ada di kiri bawah, di belakang tulisan #OPENTOWORK.

- Penyebab: `gradientPaint` membangun transform yang sama untuk radial dan angular. Angular di pen (seperti
  `conic-gradient` CSS) mulai dari atas dan berputar searah jarum jam; `GRADIENT_ANGULAR` di Figma mulai dari kanan.
  Tanpa koreksi, semua stop bergeser 90° searah jarum jam.
- Perbaikan: untuk angular, transform dikalikan rotasi 90° di ruang gradien (`[[0,-1,1],[1,0,0]]`), jadi titik atas
  node jatuh di posisi 0 gradien. Radial dan linear tidak berubah.
- Uji: `test/builder.test.mjs` "gradien angular mulai dari atas seperti di pen, bukan dari kanan". Dicek juga di
  Figma: render 8 pita sama dengan pen.
- Catatan: 8 pita di file itu dibetulkan langsung di Figma dengan transform yang sama karena plugin yang sedang terbuka
  masih build lama. Impor berikutnya dengan build baru menghasilkan transform yang sama.
- Hasil pemeriksaan piksel pen lawan Figma di 10 layar landing (diburamkan supaya beda anti-aliasing teks tidak ikut):
  tidak ada selisih lain dari plugin. Sisa beda: ekspor PNG pen sendiri masih menaruh badge Valid di kiri (Figma benar,
  lihat butir 11), bayangan tipis di tepi kiri galeri 1440 hanya ada di render pen, dan satu kutipan di Creative 390
  memecah baris di tempat berbeda karena metrik font.

## 17. Ganti warna saja di dalam hasil impor tidak terbaca sebagai suntingan

**Dugaan dari kode, diperbaiki 24 Okt 2026 (build `ae8e5fd6`), teruji lewat simulasi, belum di Figma.** Sidik isi
(`contentPrint`) hanya mencatat jumlah layer, jumlah karakter, serta posisi dan ukuran. Orang yang mengganti warna
tanpa menggeser apa pun tidak terdeteksi, jadi `update` menimpa warnanya.

- Perbaikan: sidik diberi bagian keempat, tampilan tiap layer (isian dan garis termasuk gradien dan gambar, efek,
  opasitas, tampil atau sembunyi; teks berwarna per rentang dibaca per rentang), digabung dengan posisi layernya
  supaya dua layer yang bertukar warna tetap terbaca.
- Sidik lama tiga bagian dibandingkan pada tiga bagian itu saja, jadi hasil impor lama tidak mendadak terbaca
  berubah. `stamp` (sync) meningkatkan sidik lama ke versi baru kalau belum terbaca diubah.
- Tidak mengubah layer hasil impor, hanya plugin data, jadi `OUTPUT_REV` tetap.
- Catatan: warna yang terikat variabel ikut terbaca berubah kalau nilai variabelnya diganti.

## 18. Ikon Material Symbols 14 persen lebih besar, ikon lucide versi lama

**Terbukti lewat uji piksel, diperbaiki 24 Okt 2026, teruji di Figma.** Ditemukan oleh probe P16 (4,22 persen beda).

- Pen.dev menggambar ikon dari font (dibaca dari aplikasinya): lucide-static 0.563.0, Material Symbols font variabel.
  Plugin memakai SVG lucide 0.460.0 (bentuk hati lama) dan SVG Material bobot 400 opsz 48.
- Diukur di 6 pustaka x 8 ukuran (16 sampai 96 px): tanpa `weight`, pen memakai Material bobot 200 pada opsz 24
  (lebar home 560/960, search 655/960, sama persis dengan SVG resmi wght200). Bobot eksplisit 100 sampai 700
  dipetakan apa adanya. Lucide dan feather 1:1 dengan SVG.
- Perbaikan (`server/lib/assets.mjs`): lucide 0.563.0; Material dari SVG resmi Google per varian
  (`.../materialsymbols<gaya>/<nama>/<wghtNNN|default><fill1>/24px.svg`) dengan bobot bawaan 200, paket npm jadi
  cadangan. Kunci ikon memuat versi sumber (`ICON_SOURCE`), jadi ikon lucide dan Material yang sudah diimpor
  terbaca berubah dan dibangun ulang sekali saat update atau sync berikutnya; pustaka lain tidak tersentuh.
- Hasil: 48 ikon uji, Material dan lucide selisih di bawah 0,5 persen di semua ukuran (sebelumnya sampai 9 persen).
  Update di file uji membangun ulang tepat 32 ikon yang sumbernya berubah dan memakai ulang 16 sisanya.
- Sisa kecil: phosphor (pen memakai font 1.4.2, plugin SVG 2.1.1) dan feather sedikit bergeser, di bawah 0,2 px
  pada ikon 24 px.

## 19. Teks tanpa lineHeight bergeser 1 px di ukuran tertentu

**Terbukti lewat uji piksel, diperbaiki 24 Okt 2026 (build `c938416b`), teruji di Figma.** Probe P11 dan P20.
Diukur dengan 37 teks Inter (10 sampai 36 px, plus bold dan italic) di pen.dev dan Figma, skala 4:

- Kotak teks sama di keduanya: tinggi = bulatkan((ascent + descent) x ukuran), posisi dan lebar sama.
- Letak baseline di dalam kotak beda aturan:
  - pen.dev: baseline = bulatkan(ascent x ukuran) dari atas kotak.
  - Figma: baseline = bulatkan(ascent x ukuran + (tinggi kotak - tinggi baris asli) / 2).
- Untuk Inter hasilnya beda tepat 1 px di 15 dan 16 px (Figma lebih tinggi) serta 17, 18, dan 22 px (Figma lebih
  rendah). Bold dan italic mengikuti pola yang sama.
- Perbaikan (pilihan Umar: kunci kotak teks):
  - Server (`server/lib/metrics.mjs`) mengambil ascent dan descent dari berkas font Google Fonts (tabel hhea,
    disimpan di `~/.cache/pen-to-figma/font-metrics.json`) dan memberi node teks satu baris tanpa lineHeight nilai
    `baselineShift` kalau gesernya bukan nol. Rumus di atas memprediksi kelima ukuran Inter dengan tepat.
  - Pembangun: kotak dikunci seukuran hasil ukur otomatis (textAutoResize NONE), tinggi baris = tinggi kotak +
    2 x geser, rata atas. Kotak tetap, huruf pindah tepat 1 px.
  - `baselineShift` ikut sidik, jadi update hanya membangun ulang teks yang bergeser. `OUTPUT_REV` sengaja tidak
    dinaikkan (alasan di komentar di atasnya).
- Hasil: 37 teks uji selisih posisi di bawah 0,07 px (sebelumnya 1 px), update membangun ulang tepat 9 teks dan
  memakai ulang 28, id tetap. Probe: P20 dari 1,02 ke 0,46 persen (lulus), P09 dari 0,57 ke 0,19 persen.
- Akibat: teks yang dikoreksi tidak melebar sendiri saat diedit di Figma (lebarnya tetap).
- Belum dicakup: teks banyak baris (ada baris baru atau terbungkus), teks dengan lineHeight eksplisit (P12 sudah
  sama), dan font yang tidak ada di Google Fonts (tanpa metrik, dibangun tanpa koreksi).
- Sisa di P11 bukan posisi: Inter Italic di pen sedikit lebih lebar dari di Figma (versi font beda).

Catatan dari putaran yang sama:
- `underline` dan `strikethrough` tidak didukung pen.dev versi ini: dibuang saat membaca berkas dan saat disetel
  lewat API-nya. Berkas pen asli tidak memuatnya, jadi plugin tidak perlu diubah.
- Teks: selain geser di atas, beda yang tersisa hanya rasterisasi huruf (sekitar 4 persen piksel tepi huruf).
- Letter spacing: pen menghitung jarak sesudah huruf terakhir ke lebar kotak (SPASI HURUF 101 px, Figma 99 px).
  Belum terlihat dampaknya karena teks itu tidak di dalam auto layout yang memeluk isi.

## 20. Push bisa melepas pin comment dari layar

**Dugaan, dari kode; diperbaiki 28 Okt 2026 (build `cb2c0080`), belum diuji di Figma.**

- Comment Figma menempel ke id node. Jalur yang menghapus node lama lalu memasang node baru (`inPlace: false`, mode
  `replace` tanpa di tempat, root yang tipenya berubah, kembaran yang dihapus, layar yang dibuang karena tidak ada
  lagi di pen) membuat pin comment lepas dari layarnya. Comment-nya sendiri tidak terhapus.
- Bukti bahwa jalur bawaan aman: push mode `update` 28 Okt ke section Post-purchase (`39516:2`) mempertahankan id
  keempat layar, dan lima comment Ruben tetap menempel di `39516:979`, `:2395`, `:2518`, `:2630`.
- Perbaikan: server membaca comment lewat REST (`server/lib/comments.mjs`) dan mengirim `protect` ke plugin;
  `Ctx.drop` tidak menghapus node terlindungi dan mencatatnya di `commentKept`.
- Belum teruji di Figma karena token Figma di Keychain kedaluwarsa (401 "Token has expired").


## 21. Ikon path menciut di frame yang dipakai ulang saat update

**Ditemukan 3 Nov 2026 di file Resumedone (Upsell webfunnel Version 1), diperbaiki di `plugin/builder.js`.**

- Gejala: kaca pembesar `Phosphor / Regular / MagnifyingGlass` (frame 20 px berisi `path` 16,27 px) jadi
  0,87 x 1,47 px di Figma setelah `pen_import` mode update. Node pen-nya baru; frame lama yang dicocokkan lewat
  nama atau urutan punya ukuran lain.
- Sebab: `patchFrame` membangun anak di dalam frame lama, lalu `old.resize()` ke ukuran baru. Vector dari
  `createNodeFromSvg` ber-constraint SCALE, jadi ikut diskala. Pola sama ada di `adoptFrame` dan di
  `applyFrameSizing` untuk frame tanpa layout dengan ukuran fit (ukuran sementara 100 lalu diubah).
- Perbaikan: ketiganya pakai `resizeWithoutConstraints`. Pen tidak punya constraints, posisi anak sudah final.
- `OUTPUT_REV` tidak dinaikkan: layer yang sudah rusak tidak terdeteksi lewat kunci, dan menaikkan revisi membangun
  ulang semua layer. Layer rusak yang sudah ada diperbaiki per kasus (4 ikon di Version 1 sudah dikembalikan ke
  ukuran pen).
- Uji mekanisme 3 Nov 2026 di file draf `pen-to-figma uji butir 21` lewat Plugin API, dengan path dan urutan langkah
  yang sama dengan builder: frame lama 374 x 222 lalu `resize(20, 20)` menghasilkan ikon 0,87 x 1,47 px di 0,1 / 0,17
  (persis yang terjadi di file Resumedone); `resizeWithoutConstraints` tetap 16,27 px di 1,85 / 1,86. Kasus frame fit
  tanpa layout (ukuran sementara 100) juga rusak di cara lama (2,95 px) dan benar di cara baru, jadi mode `new` ikut
  kena kalau frame pembungkus ikon tidak punya ukuran tetap.
- Belum diuji ujung ke ujung lewat plugin di file uji (plugin harus dibuka di file itu).

## 22. Panel FILL tidak terbagi rata, sidebar berhenti di tengah, label terlipat

**Ditemukan 4 Nov 2026 di impor ATS Match Report (Feature ATS, page ATS Match Report), diperbaiki di build
`0043788e`.** Sesi ATS membetulkan ketiganya langsung di Figma; plugin belum.

- **Lebar FILL.** Layar 1440 berisi `content` (padding 32) dan `bg`, keduanya fill_container. Pen: 720 dan 720.
  Figma: 752 dan 688. Kartu grid juga: Skills 351 dan Spacer 325, di pen 322 dan 322. Sebab: Figma menyisihkan
  padding (dan stroke) tiap anak FILL dulu, baru membagi sisanya; pen membagi rata. Terbukti di file uji: dua anak
  FILL dengan padding 32 dan 0 di baris 1440 jadi 752/688. Perbaikan: `evenFills` sesudah tiap root dibangun atau
  diperbarui, dari atas ke bawah. Kalau anak FILL menyimpang lebih dari 0,5 px dari bagian rata, tiap anak FILL diberi
  `minWidth`/`minHeight` sebesar bagian itu. Tetap FILL. Uji di file uji: 720/720 dan 322/322. Laporan impor memuat
  `timing.fillSplits`.
- **Tinggi frame saat update.** Sidebar CV (frame vertikal, tinggi tetap 840) jadi 694 sesudah `pen_import` mode
  update. Sebab: regresi dari butir 21. `patchFrame` memanggil `resizeWithoutConstraints` pada frame lama yang masih
  HUG, dan Figma mengabaikannya (uji: frame HUG 50 x 100 tetap 50 x 100). Sesudah itu mode FIXED disalin, jadi ukuran
  salah membeku. Perbaikan: mode ukuran dibuat FIXED dulu, baru diubah ukurannya, lalu mode asli disalin.
- **Label terlipat.** "Portfolio:", "LinkedIn:" dan seterusnya (Lato 9 px, lebar tetap dari pen) terlipat di Figma
  karena huruf Figma sedikit lebih lebar dari ukuran pen (34,16 px). Perbaikan di `buildText`: teks berlebar tetap
  tanpa baris baru yang di pen setinggi satu baris dilebarkan ke lebar ukur Figma kalau lebih lebar; x digeser untuk
  rata tengah atau kanan.
- `OUTPUT_REV` tidak dinaikkan, sama alasannya dengan butir 21: layer rusak tidak terbaca lewat kunci, dan menaikkan
  revisi membangun ulang semua layer.
- Audit hari yang sama: 21 layar Proofread lawan ekspor pen beda 0,4 sampai 1,2 persen, hanya tepi huruf. Struktur
  Upsell V1 (6.667 layer pen) sama dengan Figma kecuali lebar judul hasil pencarian 287 lawan 289. Ekspor pen.dev
  untuk file CV Domain rusak (gambar acak) saat file tidak terbuka di app, jadi uji pikselnya tidak bisa dipakai.
- Belum diuji ujung ke ujung lewat plugin; plugin di Figma masih build lama sampai dibuka ulang.

## 23. Teks fixed-width melebar jadi satu baris, replace ke Section menumpuk anak (4 Nov, build `a22d1231`)

Muncul saat tiga landing brand LinkedIn Parser (Dream Resume, CV Elevator, Elegant CV) diimpor baru dengan build
`0043788e`.

- **Teks melebar.** Perbaikan label terlipat di butir 22 menganggap teks satu baris kalau tinggi kotaknya kurang dari
  1,5 baris. Teks `fixed-width` di pen tidak menyimpan tinggi, jadi tinggi yang dipakai adalah tinggi bawaan Figma,
  yaitu satu baris. Semua teks fixed-width tanpa baris baru dilebarkan ke lebar satu barisnya: "Turn one profile into
  any design." 400 jadi 560, subjudul hero 600 jadi satu baris panjang, dan induk HUG ikut melebar sehingga teks
  `fill_container` di sebelahnya tidak lagi selebar kolom pen. Perbaikan: kotak hanya dilebarkan kalau kelebihannya
  kecil, paling banyak 3 persen ditambah 0,5 px (selisih huruf pen lawan Figma), bukan teks yang memang terlipat.
- **Replace ke Section.** Replace dengan `asSection: true` membangun root ber-auto layout langsung sebagai section:
  anak tanpa x dan y bertumpuk di 0,0 dan section 100 x 100 karena lebar pen `fit_content`. Replace pada section
  hasil impor baru (yang punya `sectionLevels`) membangun root sebagai frame lalu menggantikan section-nya. Perbaikan:
  replace yang hasilnya section (node lama section, atau `asSection: true`) dengan root ber-auto layout dibangun
  sebagai frame lalu diubah jadi section, sama seperti impor baru, dan isi section lama ditukar di tempat (id tetap).
  Section dari root tanpa layout dan berukuran `fit_content` sekarang seukuran kotak anaknya.
- `OUTPUT_REV` tidak dinaikkan: layer yang salah hanya dari impor 4 Nov sore dengan build `0043788e`.

Uji di page Tests file Resumedone A/B test:

| Uji | Hasil |
| --- | --- |
| Impor baru `eAg8Z` | 8.008 layer dari 8.008 node; lebar dan baris teks hero, kartu 400 px, dan teks `fill_container` di 768 dan 390 sama dengan pen |
| Piksel per baris (skala 0,5) | Viewports 1,14 persen, tiga flow row 0,31 sampai 0,69 persen; sisa beda di huruf kecil thumbnail resume |
| Replace section `eAg8Z` tanpa `asSection` | Tetap SECTION, id tetap, 4 anak di posisi pen |
| Replace frame `jljBn` dengan `asSection: true` | SECTION 6.552 x 15.100 seperti pen, anak tidak bertumpuk |
| Section utuh lawan pen (skala 0,25) | 1,40 dan 1,39 persen; impor lama Simple hero yang benar 1,48 persen di skala yang sama |

## 24. Section tidak ikut melebar saat layar di dalamnya di-sync atau di-push (5 Nov, build `c27f4106`)

Umar: sync dan push update harus ikut mengubah lebar section di Figma.

- **Penyebab.** `pen_sync` dan push node memperbarui layar di dalam section, bukan section-nya. Section tidak punya
  auto layout, jadi ukurannya tetap ukuran lama dan layar sebelahnya tidak bergeser. Update root section biasa juga
  memakai ukuran section lama kalau lebar atau tinggi pen `fit_content`.
- **Perbaikan.** Server mengirim induk pen tiap node yang diperbarui (sifat tata letak dan jumlah anak, tanpa isi)
  lewat `subtrees[id].parents`. Sesudah layar diperbarui, plugin menelusuri induknya di Figma: section biasa diberi
  ukuran pen kalau angka tetap, atau seukuran kotak anaknya kalau `fit_content`; section dari auto layout pen
  (`sectionLevels`) dihitung ulang di frame sementara berisi kotak seukuran tiap anak, jadi layar sebelahnya ikut
  bergeser dan section ikut melebar. Frame auto layout di tengah jalan dilewati karena menyesuaikan sendiri. Kalau
  susunan induk di Figma sudah beda dari pen (nama dan jumlah anak), berhenti dan memberi peringatan.
- **Posisi layar di section biasa.** Sidik layar tidak memuat x dan y, jadi layar yang hanya bergeser karena layar
  sebelahnya melebar tidak ikut di-sync, dan section tidak melebar karena kotak anaknya tetap. Server sekarang ikut
  mengirim posisi pen tiap anak (`childPos`); plugin memindahkan anak section biasa ke posisi pen (dicocokkan lewat
  penanda asal, cadangannya urutan) sebelum mengukur section.
- Laporan impor dan sync memuat `sectionsResized` (id, nama, ukuran baru).
- `OUTPUT_REV` tidak dinaikkan: hanya ukuran section dan posisi layar di dalamnya yang berubah, isi layer tidak.

Uji di file Untitled dengan probe sendiri (`section-probe.pen` di scratchpad, dua section berisi layar 300 sampai 400):

| Uji | Hasil |
| --- | --- |
| Push `Layar D` 300 jadi 600 di section auto layout (build `517e1068`) | 0 layer dibangun, section 1200 jadi 1500 seperti pen, Layar E bergeser, jarak tetap 100 |
| `pen_sync` `Layar A` 400 jadi 700 di section biasa (build `517e1068`) | Layar A 700, tapi Layar B tidak bergeser dan section tetap 900: dasar perbaikan posisi di atas |
| `pen_sync` `Layar A` 700 jadi 750 di section biasa (build `c27f4106`, server dimulai ulang) | 0 layer dibangun, Layar B pindah ke x 850 seperti pen, section 900 jadi 1250 (`sectionsResized`) |

Yang belum: kalau di pen hanya posisi layar yang berubah (tidak ada layar yang isinya berubah), `pen_sync` melaporkannya di
`outsideScreensChanged` dan tidak memindahkan apa pun.

## Putaran perbaikan dan uji di Figma (11 Okt, build `9a3c569b`)

Diuji di file `Untitled` (draf, bukan file Resumedone) dengan plugin sungguhan:

| Uji | Hasil |
| --- | --- |
| `update` section yang sudah ada | Diganti di tempat, 303 layer dari 303 node pen |
| `update` lagi tanpa perubahan | Diganti lagi, tidak terbaca "diubah" (tidak ada alarm palsu) |
| Salinan section dibuat lewat Figma | Dikenali, dibiarkan, dilaporkan di `copiesLeft` |
| Satu layer digeser 15 px | `update` melewati section itu, dilaporkan di `editedSkipped` |
| `overwriteEdited: true` | Section yang diubah ditimpa |
| Impor baru dua kali lalu `update` | Satu diganti, satu dihapus (`removed`), salinan orang tetap ada |
| `arrange` saat ada node lain di page | 10 section pindah ke kanan node itu, tidak menimpa |
| `arrange` di page tanpa node lain | Koordinat pen apa adanya |
| Impor 8.143 node (`JcbWY`) | 8.143 layer, sekitar 35 detik, `focus: false` |
| `status` di tengah impor itu | Terjawab kurang dari 1 detik: `busy`, `running.nodesDone` 3200 lalu 6400 dari 8143 |
| `update` Copenhagen | Peringatan "Font tidak ada di Figma: Inter Tight (424 teks)" di baris pertama |

Yang diperbaiki di putaran ini:

- Bobot font dicek per keluarga yang dikenal (`spec/figma-font-styles.json`, `weightsNotInFigma`), bukan hanya
  keberadaan keluarganya.
- Font organisasi yang baru dipasang bisa didaftarkan di `tambahan` pada `spec/figma-font-styles.json` tanpa
  membangun ulang `spec/figma-fonts.json`.
- Sidik isi sekarang memuat posisi dan ukuran semua layer, jadi geseran dan ubah ukuran ikut terbaca.
- Impor berhenti bersih kalau tenggat lewat: dicek sebelum tiap root dan tiap 250 node, root yang setengah jadi
  dibuang, hasilnya `aborted: true`.

## Risiko yang masih ada

- Bobot font hanya dicek untuk keluarga yang tercantum di `spec/figma-font-styles.json`.
- Beku di butir 1 belum direproduksi. Impor 8.143 node dan `arrange` sesudahnya berjalan lancar di file uji, tapi
  urutan aslinya (35.000 node lalu penghapusan section besar dari alat lain) tidak diulang.
- Server MCP milik sesi Claude yang sudah lama berjalan masih memakai kode lama. Kalau sesi lama itu yang memegang
  port, `pen_figma_status` tidak memuat `busy` sampai sesi itu ditutup. Sesi baru memuat kode baru.
- Menjalankan plugin lewat menu Figma hanya berhasil saat Figma di depan.

## Yang berjalan baik

- Delapan root masuk tanpa error, jumlah layar per section sama dengan versi lama.
- Dua layar yang dicek lewat tangkapan server (M1 Domain 1920, Change resume 1920) rapi.
- Nama layer tidak diberi tambahan nama tool.

## Belum diperiksa

- Apakah garis (stroke) hasil plugin ini kena masalah "geometri basi" seperti hasil html.to.design (garis kartu
  terpotong di aplikasi desktop padahal render server utuh).
- Apakah `arrange` yang kena timeout akhirnya tetap jalan.
