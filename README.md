# Backend Utama — Kayutangan Heritage

REST API tunggal untuk aplikasi **Flutter** (pengunjung & admin lapangan) dan **Next.js** (dashboard admin).
Express 5 + MySQL/MariaDB. Fitur AI diteruskan ke service internal `../backend-ai`.

```
Flutter / Web ──► backend-utama (:3000) ──► MySQL
                        └──► backend-ai (:4000, internal) ──► Google Gemini
```

## Menjalankan

```bash
cp .env.example .env          # isi JWT_SECRET, dll. (lihat komentar di file)
npm install
npm run migrate               # menerapkan database/migrations/*.sql ke DB_NAME
npm run seed:admin            # membuat admin pertama dari ADMIN_SEED_* di .env
npm run dev                   # TypeScript langsung (tsx watch), tanpa build
```

Backend ditulis dalam **TypeScript** (`strict`, modul CommonJS). Produksi: `npm run build`
(hasil ke `dist/`, tidak di-commit) lalu `npm start` (`node dist/server.js`).

| Perintah | Fungsi |
|---|---|
| `npm run typecheck` | Cek tipe seluruh source + test (`tsc --noEmit`) |
| `npm run build` / `npm start` | Compile ke `dist/` / jalankan hasil build |
| `npm run migrate:status` | Melihat migrasi yang sudah/belum dijalankan |
| `npm run migrate:prod` | Migrasi memakai hasil build (`dist/scripts/migrate.js`) |
| `npm test` | Test integrasi di database terpisah `kayutangan_heritage_test` (dibuat ulang otomatis) |

## Struktur

```
app.ts / server.ts     instance Express (dapat diuji) / entry point + pemeliharaan status tiket tiap menit
config/                env (semua secret dari .env), pool database
middleware/            auth (JWT + role), validate (zod), rateLimit, errorHandler
validators/            skema request
routes/                authRoutes, publicRoutes, adminRoutes -> apiRoutes (/api)
controllers/           logika endpoint
services/              tiket (harga, kode, status), aiClient, fcmService, uploadService, tokenService
models/                query SQL (selalu parameterized)
database/              schema.sql (baseline) + migrations/
types/                 augmentasi tipe Express (req.user, req.validated, req.rawBody)
tests/                 Jest (ts-jest) + supertest
```

## Kontrak API

Base URL: `/api`. Semua body & respons JSON (kecuali upload: `multipart/form-data`).

### Format respons

```jsonc
// sukses
{ "success": true, "message": "…", "data": { } }
// gagal
{ "success": false, "message": "Pesan aman untuk ditampilkan", "error": { "code": "VALIDATION_ERROR", "fields": { "email": "…" } } }
```

| HTTP | `error.code` | Arti |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Input tidak valid (`fields` berisi pesan per field) |
| 401 | `UNAUTHORIZED` | Belum login / token tidak valid / kedaluwarsa |
| 403 | `FORBIDDEN` | Role tidak cukup atau akun nonaktif |
| 404 | `NOT_FOUND` | Data tidak ada (juga untuk tiket milik orang lain) |
| 409 | `CONFLICT` | Bentrok aturan bisnis (email terdaftar, tiket sudah dipakai, dll.) |
| 413 | `VALIDATION_ERROR` | Body terlalu besar |
| 429 | `RATE_LIMITED` | Terlalu banyak permintaan |
| 500 | `INTERNAL_ERROR` | Kesalahan server (detail hanya di log server) |

Beberapa endpoint lama juga mengirim field lama di level atas (mis. `kode_tiket`, `status_pembayaran`,
`saran_langkah`, `akses`) untuk kompatibilitas sementara. Client baru membaca dari `data`.

### Autentikasi

`Authorization: Bearer <token>` (JWT HS256, default 24 jam). Identitas & role selalu dari token —
`user_id` di body/URL tidak dipercaya. Role & status akun dibaca ulang dari DB di setiap request.

Role: `pengunjung` (default registrasi) dan `admin`.

### Endpoint

Legenda akses: 🌐 publik · 👤 login · 🛡️ admin

**Auth & profil**

| Method | Path | Akses | Body / catatan |
|---|---|---|---|
| POST | `/auth/register` | 🌐 | `{nama_lengkap, email, nomor_telepon, kata_sandi}` — sandi min 8, huruf+angka. 201 → `data` = user |
| POST | `/auth/login` | 🌐 | `{identifier \| email, kata_sandi}` (identifier = email/no. telepon) → `data: {token, token_type, expires_in, user}` |
| GET | `/auth/me` | 👤 | → `{id, nama_lengkap, email, nomor_telepon, role}` |
| GET | `/users/me` | 👤 | profil lengkap (`tanggal_lahir`, `domisili`, `foto_profil`, `status_akun`, `created_at`) |
| PUT | `/users/me` | 👤 | sebagian dari `{nama_lengkap, email, nomor_telepon, tanggal_lahir, domisili}` |
| PUT | `/users/me/kata-sandi` | 👤 | `{kata_sandi_lama, kata_sandi_baru}` |

**Katalog**

| Method | Path | Akses | Catatan |
|---|---|---|---|
| GET | `/kategori` | 🌐 | `[{id, nama_kategori, icon_kategori, deskripsi, jumlah_tempat}]` |
| GET | `/kategori/:id/tempat` | 🌐 | daftar tempat aktif dalam kategori |
| GET | `/tempat?kategori_id=&q=` | 🌐 | `[{id, nama_tempat, kategori_id, nama_kategori, deskripsi, jam_operasional, latitude, longitude, status, foto_utama, rating_rata, jumlah_ulasan}]` |
| GET | `/tempat/:id` | 🌐 | + `foto: [{id, url_foto}]` |
| GET | `/tempat/:id/ulasan` | 🌐 | `{ringkasan: {rating_rata, jumlah_ulasan}, items: [...]}` |
| POST | `/ulasan` | 👤 | `{tempat_id, rating 1-5, komentar?}` |
| GET | `/rute?kategori_id=&q=&dengan_titik=1` | 🌐 | rute aktif; `dengan_titik=1` menyertakan `titik: [{id, nama_titik, keterangan, latitude, longitude, urutan}]` (dipakai peta Flutter) |
| GET | `/rute/:id` | 🌐 | + `tempat: [...]` dan `titik: [...]` (berurutan) |

🗺️ = fitur Maps: wajib login + tiket valid hari ini (`403 TIKET_DIPERLUKAN` bila tidak; admin tidak dibatasi). Berlaku untuk `/tempat/terdekat`, `/lokasi/cari`, `/routing`, `/ai/rekomendasi-terdekat`.

URL gambar (`url_foto`, `gambar`) relatif terhadap host backend, mis. `http://host:3000/uploads/tempat/…png`.

**Tiket** — pesanan → pembayaran via payment gateway (`PAYMENT_PROVIDER`: **Midtrans** default — QRIS & Virtual Account lewat Core API, metode lain lewat Snap; atau DOKU Checkout) → tiket terbit otomatis (tanpa verifikasi admin).
**1 akun = 1 tiket = 1 tanggal kunjungan**: jumlah tiket selalu 1; pesanan aktif (menunggu bayar / gagal tapi masih bisa dibayar / dibayar) dikunci UNIQUE `pesanan.kunci_harian` (migrasi 008) sehingga request bersamaan tidak bisa membuat pesanan ganda. Kedaluwarsa/dibatalkan melepas kunci.

```
POST /tiket/beli ─► pesanan MENUNGGU_PEMBAYARAN ─(POST /pesanan/:kode/bayar {metode})─► halaman bayar gateway
   │   pembelian 24 jam; JAM KUNJUNGAN (WIB, jam server) menurut hari pada tanggal kunjungan:
   │   Sen–Jum 07.00–19.30, Sab–Min 07.00–22.00 (waktu_kunjungan wajib di dalamnya; tiket hari ini
   │   tidak bisa dipesan/dibayar setelah jam kunjungan hari ini berakhir; scan masuk di luar jam ditolak)
   ├─ webhook gateway (signature valid) / Status API gateway ─► SUCCESS ─► DIBAYAR + tiket ACTIVE + QR token
   ├─ FAILED ─► GAGAL (boleh pilih metode lain sebelum batas bayar)
   └─ EXPIRED / lewat BATAS_BAYAR_MENIT ─► KEDALUWARSA      (user: POST /pesanan/:kode/batal ─► DIBATALKAN)
Tiket: ACTIVE ─(scan pertama, hari H)─► CHECKED_IN ─(scan berikutnya hari H)─► RE_ENTRY dicatat
       tanggal kunjungan lewat ─► EXPIRED (QR tidak diberikan lagi, scan → EXPIRED)
```

| Method | Path | Akses | Catatan |
|---|---|---|---|
| GET | `/tiket/harga` | 🌐 | `penyedia_pembayaran`, harga, `biaya_tambahan`, `batas_bayar_menit`, `jadwal_pembelian` (kompatibilitas: `buka` selalu true, `tanggal_default`, `kunjungan_hari_ini_berakhir`, `pesan`), `jadwal_kunjungan` (`senin_jumat`, `sabtu_minggu`), `metode_pembayaran` |
| POST | `/tiket/beli` | 👤 | `{nama_pengunjung, tanggal_kunjungan, waktu_kunjungan, kategori_pengunjung}` (`jumlah_tiket` opsional, hanya boleh 1) → 201 **pesanan** (+`jam_kunjungan` {hari, jenis, buka, tutup}); 400 bila `waktu_kunjungan` di luar jam kunjungan hari itu; 422 `JAM_KUNJUNGAN_BERAKHIR` untuk tiket hari ini setelah jam kunjungan berakhir; 409 `PESANAN_MASIH_AKTIF` / `TIKET_SUDAH_ADA` (+`fields.kode_pesanan`) bila tanggal itu sudah dipakai |
| GET | `/pesanan/saya` | 👤 | riwayat transaksi (termasuk pesanan sistem lama, `sumber: "lama"`) |
| GET | `/pesanan/:kode` | 👤 | detail pesanan (halaman konfirmasi / bukti) |
| POST | `/pesanan/:kode/bayar` | 👤 | `{metode}` → transaksi di gateway aktif. QRIS/VA Midtrans: `pembayaran.instruksi` = `{jenis: QRIS, qr_string, qr_image_url, simulator_url}` atau `{jenis: VA/BILL, bank, nomor, biller_code?, simulator_url}` (`simulator_url` hanya sandbox); metode lain: `pembayaran.payment_url` (Snap/DOKU). `pembayaran.jumlah` = nominal yang ditagihkan (= total). Idempoten per metode; metode lama dibatalkan di gateway (best effort) |
| GET | `/pesanan/:kode/status` | 👤 | status terverifikasi server (cek ke gateway bila masih menunggu) + `tiket` bila sudah terbit |
| POST | `/pesanan/:kode/batal` | 👤 | batalkan pesanan yang belum dibayar |
| POST | `/pembayaran/midtrans/notifikasi` | Midtrans | webhook; `signature_key` SHA-512 diverifikasi, `transaction_id`+status dicatat (idempoten) |
| POST | `/pembayaran/doku/notifikasi` | DOKU | webhook (bila `PAYMENT_PROVIDER=doku`); Signature HMAC-SHA256, Request-Id dicatat |
| GET | `/tiket/saya` | 👤 | tiket terbit; `qr` hanya untuk tiket yang masih berlaku |
| GET | `/tiket/:kode` | 👤 | pemilik (dengan QR) / admin (tanpa QR) |
| GET | `/tiket/cek-akses` | 👤 | `{akses, kode_tiket, tanggal_hari_ini, tiket_berikutnya}` — akses fitur Maps: tiket dibayar, ACTIVE/CHECKED_IN, tanggal kunjungan = hari ini (WIB) |

Objek tiket: `{kode_tiket, kode_pesanan, nama_pengunjung, tanggal_kunjungan, waktu_kunjungan, kategori_pengunjung, jumlah_tiket,
harga_satuan, total_harga, status_pembayaran, status_penggunaan, berlaku_hari_ini, qr_tersedia, qr, check_in_pertama,
metode_pembayaran, dibayar_pada, created_at}` (+ `pemesan` untuk admin). Isi QR = `KHT1.<token acak 256-bit>`.

**AI & perangkat**

| Method | Path | Akses | Catatan |
|---|---|---|---|
| POST | `/ai/gemini-route` | 🌐 (20/menit) | `{nama_tempat?, kategori?, jarak?}` → `{nama_tempat_tujuan, saran_langkah, sumber: "ai"\|"fallback"}` |
| POST | `/ai/rekomendasi-terdekat` | 🗺️ (20/menit) | `{latitude, longitude, radius?, preferensi?}` — jarak dihitung server, AI memilih & memberi alasan |
| GET | `/ai-template`, `/ai/templates` | 🌐 | template pertanyaan AI |
| POST | `/devices` | 👤 | `{token, platform: android\|ios\|web}` — token FCM |
| DELETE | `/devices/:token` | 👤 | panggil saat logout |

Notifikasi FCM: `data: {type: "payment", target_id: "<kode_tiket>"}` saat tiket terbit (pembayaran terverifikasi).

**Admin** (`/admin/*`, semuanya 🛡️)

| Method | Path | Catatan |
|---|---|---|
| GET | `/admin/dashboard/ringkasan?dari=&sampai=` | total pendapatan (lokal/turis), tiket terjual, total tempat/rute/kategori/pengguna, menunggu_pembayaran, check_in_hari_ini, pengunjung_hari_ini, pendapatan_harian, kunjungan_harian, aktivitas_terbaru. Default 30 hari terakhir |
| GET | `/admin/pendapatan?dari=&sampai=` | `{ringkasan, harian, transaksi}` |
| GET | `/admin/tiket?q=&status_penggunaan=&dari=&sampai=&page=&limit=` | daftar tiket; `q` = kode tiket / nomor transaksi / nama |
| GET | `/admin/tiket/:kode` | detail + `riwayat_scan` |
| GET | `/admin/pesanan?q=&status=&page=&limit=` | transaksi & status pembayaran (hanya baca) |
| POST | `/admin/tiket/scan/validasi` | `{qr}` → `{hasil, label, pesan, boleh_masuk, tiket, riwayat_hari_ini}` tanpa check-in |
| POST | `/admin/tiket/scan/konfirmasi` | `{qr}` → check-in pertama (`CHECK_IN`) / re-entry (`RE_ENTRY_DIIZINKAN`); baris dikunci (aman untuk scan bersamaan) |
| GET/POST | `/admin/kategori` | `{nama_kategori, icon_kategori?, deskripsi?}` |
| PUT/DELETE | `/admin/kategori/:id` | hapus ditolak bila masih dipakai |
| GET/POST | `/admin/tempat` | `{nama_tempat, kategori_id?, deskripsi, jam_operasional?, latitude?, longitude?, status?}` |
| GET/PUT/DELETE | `/admin/tempat/:id` | hapus ditolak bila ada ulasan (gunakan status Nonaktif) |
| POST | `/admin/tempat/:id/foto` | multipart field `foto` (JPG/PNG/WEBP, maks `UPLOAD_MAX_MB`) |
| DELETE | `/admin/foto/:id` | |
| GET/POST | `/admin/rute` | `{nama_rute, kategori_id?, deskripsi?, latitude?, longitude?, status?, tempat_ids?: number[]}` (urutan = urutan array) |
| GET/PUT/DELETE | `/admin/rute/:id` | |
| POST | `/admin/rute/:id/gambar` | multipart field `gambar` |
| GET/POST | `/admin/rute/:id/titik` | titik rute berkoordinat; POST `{nama_titik, keterangan?, latitude, longitude, urutan?}` (tanpa `urutan` = di akhir, dengan `urutan` = disisipkan) |
| PUT/DELETE | `/admin/titik-rute/:id` | ubah nama/koordinat (pin digeser) / hapus (urutan dirapatkan) |
| PUT | `/admin/rute/:id/titik/urutan` | `{titik_ids: [...]}` — urutan baru, wajib berisi semua titik rute |
| GET/POST | `/admin/users` | Kelola Pengguna = **akun admin saja** (difilter server; akun pengunjung tidak ditampilkan/diubah dan tetap tersimpan). List `?q=&status_akun=&page=&limit=`; tambah `{nama_lengkap, email, nomor_telepon, kata_sandi}` (role selalu admin) |
| PUT/DELETE | `/admin/users/:id` | hanya akun admin (lainnya 404); ubah `{nama_lengkap?, nomor_telepon?, status_akun?}`; hapus hanya akun tanpa tiket/ulasan; admin aktif terakhir dilindungi |

## Deploy ke Railway + TiDB Cloud

Konfigurasi build/start ada di `railway.json` (build `npm run build`, start `node dist/server.js`,
healthcheck `GET /health`). Server listen di `0.0.0.0:$PORT` (PORT diberikan Railway).

Variable Railway minimal: `NODE_ENV=production`, `JWT_SECRET`, `CORS_ORIGINS`, `TRUST_PROXY=true`,
`DB_HOST`, `DB_PORT` (TiDB: `4000`), `DB_USER` (TiDB Serverless: `<prefix>.root`), `DB_PASSWORD`, `DB_NAME`.

TiDB Cloud mewajibkan TLS. TLS aktif otomatis untuk host `*.tidbcloud.com` (atau set `DB_SSL=true`);
TiDB Dedicated juga butuh `DB_SSL_CA`. Tanpa TLS, TiDB menolak koneksi dengan error 1105
(`ER_UNKNOWN_ERROR` di mysql2). Saat start, error koneksi dicatat lengkap (code, errno, sqlState,
pesan server) tanpa password.

Migrasi berjalan otomatis sebagai Pre-Deploy Command Railway (`npm run migrate:prod`, lihat
`railway.json`): hanya migrasi yang belum tercatat di `schema_migrations` yang dijalankan, dan bila
migrasi gagal deploy dibatalkan sehingga versi lama tetap berjalan. Seluruh migrasi idempoten dan
sudah diuji di MariaDB dan TiDB v8.5.

## Keamanan

- Secret hanya dari `.env` (tidak ada fallback hardcode). `JWT_SECRET` wajib ≥ 32 karakter — server menolak start bila kurang.
- bcrypt (cost 12), pesan login gagal seragam, akun nonaktif ditolak.
- Validasi semua input (zod), query SQL parameterized, error 5xx tanpa detail internal.
- Helmet, CORS allowlist (`CORS_ORIGINS`), rate limit (global, login, register, AI, upload), body JSON maks 100 KB.
- Upload diverifikasi dari isi file (magic bytes), nama file acak, path traversal ditolak.
- Production: jalankan di belakang HTTPS (set `TRUST_PROXY=true`), isi `CORS_ORIGINS`.
#   b a c k e n d - u t a m a - a p p s - w e b 
 
 