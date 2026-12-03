import { z, teks, teksOpsional, idParam, kodeTiket, tanggal, koordinat, statusAktif, pagination, email, nomorTelepon, kataSandiBaru } from './common';

// ---------- Auth & Profil ----------
const register = z.object({
  nama_lengkap: teks('Nama lengkap', { min: 3, max: 100 }),
  email,
  nomor_telepon: nomorTelepon,
  kata_sandi: kataSandiBaru,
});

// `identifier` = email atau nomor telepon. Field `email` tetap diterima
// karena aplikasi Flutter versi sekarang mengirim `{ email, kata_sandi }`.
const login = z
  .object({
    identifier: z.string().trim().max(100).optional(),
    email: z.string().trim().max(100).optional(),
    kata_sandi: z.string({ error: 'Kata sandi wajib diisi.' }).min(1, 'Kata sandi wajib diisi.').max(200),
  })
  .transform((value) => ({ identifier: (value.identifier || value.email || '').trim(), kata_sandi: value.kata_sandi }))
  .refine((value) => value.identifier.length > 0, {
    message: 'Email atau nomor telepon wajib diisi.',
    path: ['identifier'],
  });

const updateProfil = z
  .object({
    nama_lengkap: teks('Nama lengkap', { min: 3, max: 100 }).optional(),
    email: email.optional(),
    nomor_telepon: nomorTelepon.optional(),
    tanggal_lahir: z.preprocess((v) => (v === '' ? null : v), tanggal('Tanggal lahir').nullable().optional()),
    domisili: teksOpsional('Domisili', { max: 100 }),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Tidak ada data yang diubah.', path: ['_'] });

const gantiKataSandi = z.object({
  kata_sandi_lama: z.string({ error: 'Kata sandi lama wajib diisi.' }).min(1, 'Kata sandi lama wajib diisi.'),
  kata_sandi_baru: kataSandiBaru,
});

// ---------- Katalog ----------
const kategoriBody = z.object({
  nama_kategori: teks('Nama kategori', { max: 50 }),
  icon_kategori: teksOpsional('Ikon kategori', { max: 255 }),
  deskripsi: teksOpsional('Deskripsi', { max: 2000 }),
});

// ---------- Jam operasional terjadwal ----------
const jam = z
  .string({ error: 'Jam harus berformat HH:mm.' })
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, 'Jam harus berformat HH:mm.')
  .transform((v) => v.slice(0, 5));

/** Aturan satu hari: tutup, buka 24 jam, atau jam buka-tutup (boleh lewat tengah malam). */
const aturanJam = z
  .object({
    tutup: z.boolean().default(false),
    buka_24_jam: z.boolean().default(false),
    jam_buka: jam.nullable().optional(),
    jam_tutup: jam.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.tutup && v.buka_24_jam) {
      ctx.addIssue({ code: 'custom', path: ['buka_24_jam'], message: 'Pilih salah satu: tutup atau buka 24 jam.' });
    }
    if (!v.tutup && !v.buka_24_jam) {
      if (!v.jam_buka) ctx.addIssue({ code: 'custom', path: ['jam_buka'], message: 'Jam buka wajib diisi.' });
      if (!v.jam_tutup) ctx.addIssue({ code: 'custom', path: ['jam_tutup'], message: 'Jam tutup wajib diisi.' });
      if (v.jam_buka && v.jam_buka === v.jam_tutup) {
        ctx.addIssue({ code: 'custom', path: ['jam_tutup'], message: 'Jam tutup tidak boleh sama dengan jam buka (gunakan Buka 24 jam).' });
      }
    }
  })
  .transform((v) => ({
    tutup: v.tutup,
    buka_24_jam: v.buka_24_jam,
    jam_buka: v.tutup || v.buka_24_jam ? null : v.jam_buka,
    jam_tutup: v.tutup || v.buka_24_jam ? null : v.jam_tutup,
  }));

const jadwalOperasional = z
  .object({
    mingguan: z
      .array(z.intersection(z.object({ hari: z.coerce.number().int().min(1, 'Hari 1-7.').max(7, 'Hari 1-7.') }), aturanJam))
      .max(7, 'Maksimal 7 hari.')
      .default([])
      .refine((items) => new Set(items.map((i) => i.hari)).size === items.length, 'Hari dalam jadwal tidak boleh duplikat.'),
    khusus: z
      .array(
        z.intersection(
          z.object({ tanggal: tanggal('Tanggal jadwal khusus'), keterangan: teksOpsional('Keterangan', { max: 150 }) }),
          aturanJam,
        ),
      )
      .max(60, 'Maksimal 60 jadwal khusus.')
      .default([])
      .refine((items) => new Set(items.map((i) => i.tanggal)).size === items.length, 'Tanggal jadwal khusus tidak boleh duplikat.'),
  })
  .nullable();

const tempatBody = z.object({
  nama_tempat: teks('Nama tempat', { max: 100 }),
  kategori_id: idParam('Kategori').nullable().optional(),
  deskripsi: teks('Deskripsi', { max: 5000 }),
  jam_operasional: teksOpsional('Catatan jam operasional', { max: 255 }),
  // undefined = jadwal tidak diubah; null = hapus jadwal.
  jadwal_operasional: jadwalOperasional.optional(),
  latitude: koordinat('Latitude', -90, 90).optional(),
  longitude: koordinat('Longitude', -180, 180).optional(),
  status: statusAktif.optional(),
});

/** Latitude & longitude wajib diisi berpasangan (atau dikosongkan keduanya). */
const koordinatBerpasangan = (
  value: { latitude?: number | null; longitude?: number | null },
  ctx: z.RefinementCtx,
): void => {
  const hasLat = value.latitude !== null && value.latitude !== undefined;
  const hasLng = value.longitude !== null && value.longitude !== undefined;
  if (hasLat !== hasLng) {
    ctx.addIssue({
      code: 'custom',
      path: [hasLat ? 'longitude' : 'latitude'],
      message: 'Latitude dan longitude harus diisi bersamaan.',
    });
  }
};

const tempatQuery = z.object({
  kategori_id: idParam('Kategori').optional(),
  q: z.string().trim().max(100).optional(),
});

const rating = z.coerce
  .number({ error: 'Rating wajib diisi.' })
  .int('Rating harus bilangan bulat.')
  .min(1, 'Rating 1-5.')
  .max(5, 'Rating 1-5.');

// Dipakai untuk JSON maupun multipart (nilai field multipart selalu string).
const ulasanBody = z.object({
  tempat_id: idParam('Tempat'),
  rating,
  komentar: teksOpsional('Komentar', { max: 1000 }),
});

/** "1,2,3" (multipart) atau [1,2,3] (JSON) → array ID unik. */
const daftarId = (label: string) =>
  z.preprocess(
    (v) => {
      if (v === undefined || v === null || v === '') return [];
      if (Array.isArray(v)) return v;
      return String(v).split(',').map((s) => s.trim()).filter(Boolean);
    },
    z.array(idParam(label)).max(20).transform((ids) => [...new Set(ids)]),
  );

const ulasanUpdate = z.object({
  rating,
  komentar: teksOpsional('Komentar', { max: 1000 }),
  hapus_foto_ids: daftarId('Foto'),
});

/** Urutan galeri tempat (+ foto utama opsional). */
const urutanFotoBody = z
  .object({
    foto_ids: z
      .array(idParam('Foto'), { error: 'Daftar foto wajib diisi.' })
      .min(1, 'Daftar foto wajib diisi.')
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, 'Foto tidak boleh duplikat.'),
    foto_utama_id: idParam('Foto utama').optional(),
  })
  .refine((v) => !v.foto_utama_id || v.foto_ids.includes(v.foto_utama_id), {
    message: 'Foto utama harus termasuk dalam daftar foto.',
    path: ['foto_utama_id'],
  });

// ---------- Lokasi pengguna (tidak disimpan) ----------
const lat = koordinat('Latitude', -90, 90).refine((v): v is number => v !== null, 'Latitude wajib diisi.');
const lng = koordinat('Longitude', -180, 180).refine((v): v is number => v !== null, 'Longitude wajib diisi.');

const terdekatQuery = z.object({
  lat,
  lng,
  radius: z.coerce.number().int().min(100, 'Radius minimal 100 m.').max(20000, 'Radius maksimal 20 km.').optional(),
  limit: z.coerce.number().int().min(1).max(30).default(10),
  kategori_id: idParam('Kategori').optional(),
});

const rekomendasiTerdekat = z.object({
  latitude: lat,
  longitude: lng,
  radius: z.coerce.number().int().min(100, 'Radius minimal 100 m.').max(20000, 'Radius maksimal 20 km.').optional(),
  kategori_id: idParam('Kategori').nullable().optional(),
  preferensi: teksOpsional('Preferensi', { max: 200 }),
});

const cariLokasiQuery = z.object({
  q: teks('Kata kunci', { min: 2, max: 100 }),
});

// ---------- Tiket ----------
const beliTiket = z.object({
  nama_pengunjung: teks('Nama pengunjung', { min: 3, max: 100 }),
  tanggal_kunjungan: tanggal('Tanggal kunjungan'),
  waktu_kunjungan: z
    .string({ error: 'Waktu kunjungan wajib diisi.' })
    .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Waktu kunjungan harus berformat HH:mm.'),
  // Kategori (Lokal/Turis) ditentukan SERVER dari jenis pengguna (kode negara
  // nomor telepon). Nilai dari client lama boleh dikirim tetapi diabaikan.
  kategori_pengunjung: z.enum(['Lokal', 'Turis'], { error: 'Kategori pengunjung harus Lokal atau Turis.' }).optional(),
  // 1 pengguna = 1 tiket = 1 tanggal kunjungan. Field lama boleh dikirim
  // client lama, tetapi hanya bernilai 1 (jumlah ditentukan server).
  jumlah_tiket: z.coerce
    .number()
    .refine((n) => n === 1, 'Satu akun hanya dapat membeli 1 tiket per tanggal kunjungan.')
    .optional(),
});

const kodeTiketParam = z.object({ kode_tiket: kodeTiket });

const kodePesananParam = z.object({
  kode_pesanan: z
    .string()
    .trim()
    .min(3, 'Kode pesanan tidak valid.')
    .max(40, 'Kode pesanan tidak valid.')
    .regex(/^[A-Za-z0-9-]+$/, 'Kode pesanan tidak valid.'),
});

const bayarPesanan = z.object({
  metode: z
    .string({ error: 'Metode pembayaran wajib dipilih.' })
    .trim()
    .regex(/^[A-Za-z0-9_]{3,60}$/, 'Metode pembayaran tidak valid.'),
});

// Isi QR dari scanner (token tiket). Format diperiksa lagi di service.
const scanQr = z.object({
  qr: z.string({ error: 'QR wajib diisi.' }).trim().min(1, 'QR wajib diisi.').max(200, 'QR tidak valid.'),
});

const adminPesananQuery = z.object({
  status: z.enum(['MENUNGGU_PEMBAYARAN', 'DIBAYAR', 'GAGAL', 'DIBATALKAN', 'KEDALUWARSA']).optional(),
  q: z.string().trim().max(100).optional(),
  ...pagination,
});

const adminTiketQuery = z.object({
  status_penggunaan: z.enum(['ACTIVE', 'CHECKED_IN', 'EXPIRED', 'CANCELLED']).optional(),
  q: z.string().trim().max(100).optional(),
  dari: tanggal('Tanggal awal').optional(),
  sampai: tanggal('Tanggal akhir').optional(),
  ...pagination,
});

const periodeQuery = z
  .object({ dari: tanggal('Tanggal awal').optional(), sampai: tanggal('Tanggal akhir').optional() })
  .refine((v) => !v.dari || !v.sampai || v.dari <= v.sampai, {
    message: 'Tanggal awal harus sebelum tanggal akhir.',
    path: ['dari'],
  });

// ---------- Admin pengguna ----------
const adminUserCreate = z.object({
  nama_lengkap: teks('Nama lengkap', { min: 3, max: 100 }),
  email,
  nomor_telepon: nomorTelepon,
  kata_sandi: kataSandiBaru,
  // Kelola Pengguna hanya membuat akun admin (role ditentukan server).
  role: z.literal('admin', { error: 'Hanya akun admin yang dapat dibuat di sini.' }).optional(),
});

const adminUserUpdate = z
  .object({
    nama_lengkap: teks('Nama lengkap', { min: 3, max: 100 }).optional(),
    nomor_telepon: nomorTelepon.optional(),
    status_akun: statusAktif.optional(),
  })
  // Field tidak dikenal (mis. role) ditolak. Catatan: zod 4 `.strict()` tidak
  // menerima pesan custom (argumen lama diabaikan saat runtime), jadi pesannya
  // tetap pesan bawaan zod seperti sebelum migrasi.
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Tidak ada data yang diubah.', path: ['_'] });

const adminUserQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status_akun: statusAktif.optional(),
  ...pagination,
});

// ---------- AI & perangkat ----------
const saranRute = z.object({
  nama_tempat: teksOpsional('Nama tempat', { max: 100 }),
  kategori: teksOpsional('Kategori', { max: 50 }),
  jarak: teksOpsional('Jarak', { max: 20 }),
});

const perangkatBody = z.object({
  token: teks('Token perangkat', { min: 20, max: 255 }),
  platform: z.enum(['android', 'ios', 'web'], { error: 'Platform harus android, ios, atau web.' }),
});

const perangkatParam = z.object({ token: teks('Token perangkat', { min: 20, max: 255 }) });

const id = (label: string) => z.object({ id: idParam(label) });

// ---------- Routing (mengikuti jalan) ----------
const routingQuery = z.object({
  mode: z.enum(['jalan', 'kendaraan'], { error: 'Mode harus jalan atau kendaraan.' }).default('jalan'),
  // "lat,lng;lat,lng[;...]" — titik berurutan (asal → ... → tujuan).
  titik: z
    .string({ error: 'Titik rute wajib diisi.' })
    .max(1200)
    .transform((value, ctx) => {
      const parts = value.split(';').map((p) => p.trim()).filter(Boolean);
      if (parts.length < 2 || parts.length > 25) {
        ctx.addIssue({ code: 'custom', message: 'Titik rute harus 2 sampai 25 koordinat.' });
        return z.NEVER;
      }
      const points: { latitude: number; longitude: number }[] = [];
      for (const part of parts) {
        const [lat, lng, extra] = part.split(',').map((n) => Number(n));
        if (
          extra !== undefined ||
          lat === undefined ||
          lng === undefined ||
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          Math.abs(lat) > 90 ||
          Math.abs(lng) > 180
        ) {
          ctx.addIssue({ code: 'custom', message: `Koordinat tidak valid: "${part.slice(0, 40)}".` });
          return z.NEVER;
        }
        points.push({ latitude: lat, longitude: lng });
      }
      return points;
    }),
});

const tempatBodyBerpasangan = tempatBody.superRefine(koordinatBerpasangan);
const userIdParam = z.object({ user_id: idParam('User') });

export {
  register,
  login,
  updateProfil,
  gantiKataSandi,
  kategoriBody,
  tempatBodyBerpasangan as tempatBody,
  tempatQuery,
  ulasanBody,
  ulasanUpdate,
  urutanFotoBody,
  terdekatQuery,
  rekomendasiTerdekat,
  cariLokasiQuery,
  beliTiket,
  kodeTiketParam,
  kodePesananParam,
  bayarPesanan,
  scanQr,
  adminPesananQuery,
  adminTiketQuery,
  periodeQuery,
  adminUserCreate,
  adminUserUpdate,
  adminUserQuery,
  saranRute,
  routingQuery,
  perangkatBody,
  perangkatParam,
  id,
  userIdParam,
};
