import fs from 'node:fs';
import path from 'node:path';
import { resetDatabase, createUser, login, newApp, request, query, pool, tanggal } from './helpers';
import type { Json } from './helpers';
import * as ticketing from './ticketing';
import * as waktu from '../utils/waktu';
import { UPLOAD_ROOT } from '../services/uploadService';

const app = newApp();
let admin: string;
let visitor: string;
let adminId: number;
let visitorId: number;
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

// PNG 1x1 valid
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

beforeAll(async () => {
  await resetDatabase();
  adminId = await createUser({ email: 'admin@example.com', role: 'admin' });
  visitorId = await createUser({ email: 'visitor@example.com', telepon: '+6281200000001' });
  admin = await login(app, 'admin@example.com');
  visitor = await login(app, 'visitor@example.com');
});
afterAll(async () => {
  waktu.setNow(null);
  await pool.end();
  fs.rmSync(UPLOAD_ROOT, { recursive: true, force: true });
});

test('semua endpoint /api/admin menolak non-admin', async () => {
  for (const [method, url] of [
    ['get', '/api/admin/dashboard/ringkasan'],
    ['get', '/api/admin/users'],
    ['post', '/api/admin/kategori'],
    ['delete', '/api/admin/tempat/1'],
  ] as const) {
    expect((await request(app)[method](url)).status).toBe(401);
    expect((await request(app)[method](url).set(as(visitor))).status).toBe(403);
  }
});

describe('ikon kategori: dipilih admin, disimpan di DB, sama di API publik (Flutter)', () => {
  test('tambah dengan ikon Toilet, ubah ke Masjid; nilai tersimpan & terkirim apa adanya; tanpa ikon tetap aman', async () => {
    const TOILET = '\u{1F6BB}';
    const MASJID = '\u{1F54C}';
    const PARKIR = '\u{1F17F}\u{FE0F}';
    const dibuat = await request(app).post('/api/admin/kategori').set(as(admin)).send({ nama_kategori: 'Fasilitas Toilet', icon_kategori: TOILET });
    expect(dibuat.status).toBe(201);
    const id = dibuat.body.data.id;
    const [row] = await query('SELECT icon_kategori FROM kategori_tempat WHERE id = ?', [id]);
    expect(row.icon_kategori).toBe(TOILET);
    const ubah = await request(app).put(`/api/admin/kategori/${id}`).set(as(admin)).send({ nama_kategori: 'Masjid', icon_kategori: MASJID });
    expect(ubah.status).toBe(200);
    const publik = await request(app).get('/api/kategori');
    expect(publik.body.data.find((k: Json) => k.id === id)).toMatchObject({ nama_kategori: 'Masjid', icon_kategori: MASJID });
    // Emoji multi-codepoint (emoji + variation selector) tersimpan utuh.
    await request(app).put(`/api/admin/kategori/${id}`).set(as(admin)).send({ nama_kategori: 'Parkir', icon_kategori: PARKIR });
    expect((await request(app).get('/api/kategori')).body.data.find((k: Json) => k.id === id).icon_kategori).toBe(PARKIR);
    // Kategori tanpa ikon tetap valid (fallback ditangani Web & Flutter).
    const tanpa = await request(app).post('/api/admin/kategori').set(as(admin)).send({ nama_kategori: 'Kategori Lama Tanpa Ikon' });
    expect(tanpa.status).toBe(201);
    expect(tanpa.body.data.icon_kategori).toBeNull();
    await request(app).delete(`/api/admin/kategori/${id}`).set(as(admin));
    await request(app).delete(`/api/admin/kategori/${tanpa.body.data.id}`).set(as(admin));
  });
});

describe('katalog: kategori, tempat, foto, ulasan', () => {
  let kategoriId: number;
  let tempatId: number;
  let tempatNonaktifId: number;

  test('CRUD kategori + nama unik', async () => {
    const create = await request(app)
      .post('/api/admin/kategori')
      .set(as(admin))
      .send({ nama_kategori: 'Sejarah', icon_kategori: '🏛️', deskripsi: 'Bangunan bersejarah' });
    expect(create.status).toBe(201);
    kategoriId = create.body.data.id;
    const dup = await request(app).post('/api/admin/kategori').set(as(admin)).send({ nama_kategori: 'sejarah' });
    expect(dup.status).toBe(409);
    const update = await request(app)
      .put(`/api/admin/kategori/${kategoriId}`)
      .set(as(admin))
      .send({ nama_kategori: 'Sejarah & Budaya', icon_kategori: '🏛️' });
    expect(update.body.data.nama_kategori).toBe('Sejarah & Budaya');
  });

  test('CRUD tempat; tempat Nonaktif disembunyikan dari publik', async () => {
    const create = await request(app).post('/api/admin/tempat').set(as(admin)).send({
      nama_tempat: 'Rumah Kolonial 1870',
      kategori_id: kategoriId,
      deskripsi: 'Rumah peninggalan Belanda',
      jam_operasional: '08.00 - 17.00',
      latitude: -7.9784,
      longitude: '112.6304',
    });
    expect(create.status).toBe(201);
    tempatId = create.body.data.id;
    expect(create.body.data).toMatchObject({ latitude: -7.9784, longitude: 112.6304, status: 'Aktif', nama_kategori: 'Sejarah & Budaya' });

    const hidden = await request(app)
      .post('/api/admin/tempat')
      .set(as(admin))
      .send({ nama_tempat: 'Draft', deskripsi: 'Belum siap', status: 'Nonaktif' });
    tempatNonaktifId = hidden.body.data.id;

    const badKategori = await request(app)
      .post('/api/admin/tempat')
      .set(as(admin))
      .send({ nama_tempat: 'X', deskripsi: 'Y', kategori_id: 9999 });
    expect(badKategori.status).toBe(400);

    const publicList = await request(app).get('/api/tempat');
    expect(publicList.body.data.map((t: Json) => t.id)).toEqual([tempatId]);
    expect((await request(app).get(`/api/tempat/${tempatNonaktifId}`)).status).toBe(404);
    const adminList = await request(app).get('/api/admin/tempat').set(as(admin));
    expect(adminList.body.data).toHaveLength(2);

    const byKategori = await request(app).get(`/api/kategori/${kategoriId}/tempat`);
    expect(byKategori.body.data).toHaveLength(1);
    const kategori = await request(app).get('/api/kategori');
    expect(kategori.body.data[0]).toMatchObject({ id: kategoriId, jumlah_tempat: 1 });
  });

  test('kategori yang dipakai tidak bisa dihapus', async () => {
    const res = await request(app).delete(`/api/admin/kategori/${kategoriId}`).set(as(admin));
    expect(res.status).toBe(409);
  });

  test('upload foto: PNG valid diterima, file palsu ditolak', async () => {
    const ok = await request(app)
      .post(`/api/admin/tempat/${tempatId}/foto`)
      .set(as(admin))
      .attach('foto', PNG, { filename: 'foto.png', contentType: 'image/png' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.url_foto).toMatch(/^\/uploads\/tempat\/[\w-]+\.png$/);
    const served = await request(app).get(ok.body.data.url_foto);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toMatch(/image\/png/);

    const fake = await request(app)
      .post(`/api/admin/tempat/${tempatId}/foto`)
      .set(as(admin))
      .attach('foto', Buffer.from('<?php echo 1; ?> padding padding'), { filename: 'shell.jpg', contentType: 'image/jpeg' });
    expect(fake.status).toBe(400);

    const none = await request(app).post(`/api/admin/tempat/${tempatId}/foto`).set(as(admin));
    expect(none.status).toBe(400);

    const detail = await request(app).get(`/api/tempat/${tempatId}`);
    expect(detail.body.data.foto).toHaveLength(1);
    expect(detail.body.data.foto_utama).toBe(ok.body.data.url_foto);

    const del = await request(app).delete(`/api/admin/foto/${ok.body.data.id}`).set(as(admin));
    expect(del.status).toBe(200);
    expect(fs.existsSync(path.join(UPLOAD_ROOT, ok.body.data.url_foto.replace('/uploads/', '')))).toBe(false);
  });

  test('ulasan: user dari token, rating divalidasi, ringkasan dihitung', async () => {
    const unauth = await request(app).post('/api/ulasan').send({ tempat_id: tempatId, rating: 5 });
    expect(unauth.status).toBe(401);
    const bad = await request(app).post('/api/ulasan').set(as(visitor)).send({ tempat_id: tempatId, rating: 6 });
    expect(bad.status).toBe(400);
    const ok = await request(app)
      .post('/api/ulasan')
      .set(as(visitor))
      .send({ tempat_id: tempatId, user_id: adminId, rating: 4, komentar: 'Bagus' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.user_id).toBe(visitorId);
    await request(app).post('/api/ulasan').set(as(admin)).send({ tempat_id: tempatId, rating: 5 });
    const list = await request(app).get(`/api/tempat/${tempatId}/ulasan`);
    expect(list.body.data.ringkasan).toEqual({ rating_rata: 4.5, jumlah_ulasan: 2 });
    expect(list.body.data.items[0]).toHaveProperty('nama_pengguna');
  });

  test('tempat berulasan tidak bisa dihapus; tempat tanpa ulasan bisa', async () => {
    expect((await request(app).delete(`/api/admin/tempat/${tempatId}`).set(as(admin))).status).toBe(409);
    expect((await request(app).delete(`/api/admin/tempat/${tempatNonaktifId}`).set(as(admin))).status).toBe(200);
  });

  test('fitur Kelola Rute sudah dihapus (endpoint tidak tersedia)', async () => {
    expect((await request(app).get('/api/admin/rute').set(as(admin))).status).toBe(404);
    expect((await request(app).post('/api/admin/rute').set(as(admin)).send({ nama_rute: 'X' })).status).toBe(404);
    expect((await request(app).get('/api/rute')).status).toBe(404);
  });
});

describe('kelola pengguna (hanya akun admin, difilter server)', () => {
  test('daftar hanya berisi admin; pengunjung tidak muncul dan datanya tetap tersimpan', async () => {
    const list = await request(app).get('/api/admin/users?limit=100').set(as(admin));
    expect(list.status).toBe(200);
    expect(list.body.data.items.length).toBeGreaterThan(0);
    expect(list.body.data.items.every((u: Json) => u.role === 'admin')).toBe(true);
    expect(list.body.data.items.some((u: Json) => u.id === visitorId)).toBe(false);
    // Parameter role dari client diabaikan (tidak bisa "membuka" daftar pengunjung).
    const paksa = await request(app).get('/api/admin/users?role=pengunjung').set(as(admin));
    expect(paksa.status).toBe(200);
    expect(paksa.body.data.items.every((u: Json) => u.role === 'admin')).toBe(true);
    const cari = await request(app).get('/api/admin/users?q=visitor').set(as(admin));
    expect(cari.body.data.items).toHaveLength(0);
    // Akun pengunjung tidak bisa diubah/dihapus lewat Kelola Pengguna, dan tetap ada di database.
    expect((await request(app).put(`/api/admin/users/${visitorId}`).set(as(admin)).send({ status_akun: 'Nonaktif' })).status).toBe(404);
    expect((await request(app).delete(`/api/admin/users/${visitorId}`).set(as(admin))).status).toBe(404);
    const [row] = await query('SELECT role, status_akun FROM users WHERE id = ?', [visitorId]);
    expect(row).toEqual({ role: 'pengunjung', status_akun: 'Aktif' });
    // Role tidak bisa diubah dari sini; akun baru selalu admin.
    expect((await request(app).put(`/api/admin/users/${adminId}`).set(as(admin)).send({ role: 'pengunjung' })).status).toBe(400);
    expect(
      (
        await request(app).post('/api/admin/users').set(as(admin)).send({
          nama_lengkap: 'Coba Pengunjung',
          email: 'coba@example.com',
          nomor_telepon: '+6281211112222',
          kata_sandi: 'Rahasia123',
          role: 'pengunjung',
        })
      ).status,
    ).toBe(400);
  });

  test('list, tambah, ubah status, aturan hapus', async () => {
    const create = await request(app).post('/api/admin/users').set(as(admin)).send({
      nama_lengkap: 'Petugas Loket',
      email: 'petugas@example.com',
      nomor_telepon: '+6281299998888',
      kata_sandi: 'Petugas123',
      role: 'admin',
    });
    expect(create.status).toBe(201);
    expect(create.body.data).not.toHaveProperty('kata_sandi');
    const petugasId = create.body.data.id;

    const list = await request(app).get('/api/admin/users?q=petugas').set(as(admin));
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.pagination.total).toBe(1);

    const self = await request(app).put(`/api/admin/users/${adminId}`).set(as(admin)).send({ status_akun: 'Nonaktif' });
    expect(self.status).toBe(409);

    const deactivate = await request(app).put(`/api/admin/users/${petugasId}`).set(as(admin)).send({ status_akun: 'Nonaktif' });
    expect(deactivate.body.data.status_akun).toBe('Nonaktif');

    expect((await request(app).delete(`/api/admin/users/${petugasId}`).set(as(admin))).status).toBe(200);
    expect((await request(app).delete(`/api/admin/users/${adminId}`).set(as(admin))).status).toBe(409);
  });
});

describe('dashboard & pendapatan', () => {
  test('ringkasan menghitung hanya transaksi Berhasil', async () => {
    // Tiket hanya terbit (dan dihitung) setelah pembayaran DOKU terverifikasi.
    const hariIni = ticketing.jamBukaHariIni();
    const gateway = await ticketing.startFakeMidtrans();
    // 1 akun = 1 tiket per tanggal: transaksi kedua memakai akun lain.
    await createUser({ email: 'visitor2@example.com', telepon: '+6591234567' }); // TURIS (Singapura)
    const visitor2 = await login(app, 'visitor2@example.com');
    const body = (kategori: string, tgl: string = hariIni) => ({ nama_pengunjung: 'Visitor', tanggal_kunjungan: tgl, waktu_kunjungan: '10:00', kategori_pengunjung: kategori });
    try {
      await ticketing.pesanLunas(app, visitor, body('Lokal'));
      await ticketing.pesanLunas(app, visitor2, body('Turis'), 'bca_va');
      await request(app).post('/api/tiket/beli').set(as(visitor)).send(body('Turis', tanggal(1))); // belum dibayar -> tidak dihitung
    } finally {
      await gateway.close();
    }

    const res = await request(app).get('/api/admin/dashboard/ringkasan').set(as(admin));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      total_pendapatan: 20000,
      pendapatan_lokal: 5000,
      pendapatan_turis: 15000,
      tiket_terjual: 2,
      jumlah_transaksi: 2,
      pengunjung_hari_ini: 2,
    });
    expect(res.body.data.pendapatan_harian).toHaveLength(1);
    expect(res.body.data.kunjungan_harian[0]).toMatchObject({ tanggal: tanggal(0), pengunjung: 2 });
    expect(Array.isArray(res.body.data.aktivitas_terbaru)).toBe(true);

    const pendapatan = await request(app).get(`/api/admin/pendapatan?dari=${tanggal(-7)}&sampai=${tanggal(0)}`).set(as(admin));
    expect(pendapatan.body.data.ringkasan.total_pendapatan).toBe(20000);
    expect(pendapatan.body.data.transaksi).toHaveLength(2);
    expect(pendapatan.body.data.transaksi.map((t: Json) => t.metode_pembayaran).sort()).toEqual(['BCA Virtual Account', 'QRIS']);
    expect(res.body.data.menunggu_pembayaran).toBe(1);

    const badRange = await request(app).get(`/api/admin/pendapatan?dari=${tanggal(0)}&sampai=${tanggal(-7)}`).set(as(admin));
    expect(badRange.status).toBe(400);
  });
});

test('data uji tidak bocor ke database utama', async () => {
  const [row] = await query('SELECT DATABASE() AS db');
  expect(row.db).toBe('kayutangan_heritage_test');
});
