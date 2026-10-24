# Pen to Figma: aturan untuk agen

Berlaku untuk setiap sesi Claude Code, Cursor, atau agen lain yang memakai MCP `pen-to-figma`. Detail teknis ada di
`README.md`, riwayat bug di `BUGS.md`.

## Push ke Figma: jangan bangun ulang dari nol

Umar tidak mau desain yang sudah ada di Figma diimpor ulang dari nol untuk perubahan kecil: lama, file membengkak,
dan link ke section atau layar bisa putus.

| Umar bilang | Yang dilakukan |
| --- | --- |
| "Impor/push/sync semua perubahan terbaru" (tanpa node id) | `pen_sync` dengan `dryRun: true` dulu, laporkan layar yang berubah, lalu `pen_sync` tanpa dryRun. |
| "Push node X" atau memberi node id | `pen_import` mode `update` dengan node id itu saja, bukan root-nya. Node di dalam layar (satu section, satu kartu) didukung. |
| "Cari sendiri viewport mana yang berubah" | `pen_import` mode `update` untuk node yang sama di tiap viewport. Yang tidak berubah tidak dibangun (`figmaNodesCreated: 0`). |
| Desain baru yang belum ada di Figma | `pen_import` mode `new`. Hanya untuk ini. |

- Mode `update` hanya membangun ulang layer yang berubah; sisanya dipakai apa adanya dan id tetap. `pen_sync` memberi
  sidik per layer pada layar lama yang belum berubah tanpa membangun ulang, jadi jalankan sync sebelum push kecil
  di file yang sudah lama diimpor. Layar lama yang sudah berubah sebelum bersidik dibangun ulang bertahap sekali.
- Jangan pakai mode `new` atau `replace` untuk desain yang sudah ada di Figma.
- Laporan sync memuat `figmaNodesCreated` dan `reusedLayers`. Kalau yang dibangun jauh lebih banyak dari yang diubah
  Umar, sebutkan itu dan cari penyebabnya; jangan melaporkan push sebagai berhasil tanpa angka ini.

## Ketepatan lebih dulu

Umar (20 Okt 2026): ketepatan 100 persen lebih penting daripada kecepatan.

- Jangan menyalakan `cloneRepeats` atau `assumeCurrent` tanpa alasan dan tanpa bilang ke Umar.
- Perbaikan di `plugin/builder.js` yang mengubah layer hasil impor wajib menaikkan `OUTPUT_REV` dan menulis alasannya
  di komentar di atasnya.
- Sesudah push, bandingkan hasil di Figma dengan pen untuk layar yang berubah (ekspor PNG lewat `pen_figma_check`
  dan ekspor pen), bukan hanya angka layer.

## Sebelum push

- Plugin membaca file `.pen` di disk. Kalau Umar baru mengubah sesuatu, cek waktu simpan file (`stat`) atau isi node
  lewat MCP `pencil`. Kalau hasilnya "tidak ada yang berubah" padahal Umar bilang sudah mengubah, curigai file belum
  tersimpan sebelum menyimpulkan apa pun.
- `pen_figma_status` memberi tahu file Figma yang sedang terbuka. Jangan push ke file tim tanpa aba-aba Umar.
- Server MCP yang dimulai sebelum perubahan kode masih menjalankan kode lama. Kalau fitur terasa tidak ada, mulai
  ulang sesi atau server `pen-to-figma`.

## Sesudah push

- Laporkan per bagian: berapa layer dibangun, berapa dipakai ulang, apakah id tetap.
- Untuk memastikan hasil, `pen_figma_check` (sidik tata letak, ekspor PNG) sebelum dan sesudah.

## Mengubah plugin

- Setiap perubahan di `plugin/builder.js` atau `plugin/src/main.js` wajib diikuti `node plugin/build.mjs`.
- Perbaikan pembangun diuji dengan uji piksel (README, "Uji piksel terhadap pen.dev"): impor probe yang menyangkut
  fitur itu ke file uji lalu `pen_figma_compare`. Selesai kalau probe itu lulus dan probe lain tidak memburuk.
- `npm test` di `server/` sebelum commit.
- Nama layer Figma tidak boleh menyebut pen.dev atau nama tool.
- Uji perubahan pembangun di file Figma uji (Untitled), satu perubahan per kali, sebelum dipakai di file tim.
