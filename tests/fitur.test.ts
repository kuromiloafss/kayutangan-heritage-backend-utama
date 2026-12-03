// Jam operasional, galeri foto tempat, foto ulasan, tempat terdekat,
// rekomendasi AI terdekat, dan pencarian lokasi eksternal.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resetDatabase, createUser, login, newApp, request, query, pool } from './helpers';
import type { Json } from './helpers';
import type { ResultSetHeader } from '../config/db';
import type { JadwalTempat } from '../services/jadwalService';
import { UPLOAD_ROOT } from '../services/uploadService';
import { env } from '../config/env';
import * as jadwalService from '../services/jadwalService';
import * as geocodingService from '../services/geocodingService';
import { haversineMeter } from '../utils/geo';

const app = newApp();
const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const fileAda = (url: string): boolean => fs.existsSync(path.join(UPLOAD_ROOT, url.replace(/^\/uploads\//, '')));

let admin: string;
let visitor: string;
let visitor2: string;
let kategoriId: number;

// Pusat Kayutangan & tempat uji di sekitarnya.
const PUSAT = { lat: -7.9830, lng: 112.6315 };

beforeAll(async () => {
  await resetDatabase();
  await createUser({ email: 'admin@example.com', role: 'admin' });
  await createUser({ email: 'v1@example.com' });
  await createUser({ email: 'v2@example.com' });
  admin = await login(app, 'admin@example.com');
  visitor = await login(app, 'v1@example.com');
  visitor2 = await login(app, 'v2@example.com');
  kategoriId = (await request(app).post('/api/admin/kategori').set(as(admin)).send({ nama_kategori: 'Kuliner' })).body.data.id;
});
afterAll(async () => {
  await pool.end();
  fs.rmSync(UPLOAD_ROOT, { recursive: true, force: true });
});

// Senin 1 Des 2025, waktu Jakarta (UTC+7) → buat Date dari jam lokal.
const wib = (tanggal: string, jam: string): Date => new Date(`${tanggal}T${jam}:00+07:00`);
const SENIN = '2025-12-01';
const SELASA = '2025-12-02';

describe('jam operasional: perhitungan status (Asia/Jakarta)', () => {
  const jadwal: JadwalTempat = {
    mingguan: [
      { hari: 1, nama_hari: 'Senin', tutup: false, buka_24_jam: false, jam_buka: '08:00', jam_tutup: '17:00' },
      { hari: 2, nama_hari: 'Selasa', tutup: true, buka_24_jam: false, jam_buka: null, jam_tutup: null },
      { hari: 3, nama_hari: 'Rabu', tutup: false, buka_24_jam: true, jam_buka: null, jam_tutup: null },
      { hari: 4, nama_hari: 'Kamis', tutup: false, buka_24_jam: true, jam_buka: null, jam_tutup: null },
      { hari: 5, nama_hari: 'Jumat', tutup: false, buka_24_jam: false, jam_buka: '18:00', jam_tutup: '02:00' },
    ],
    khusus: [{ tanggal: '2025-12-08', tutup: true, buka_24_jam: false, jam_buka: null, jam_tutup: null, keterangan: 'Libur' }],
  };

  test('zona waktu dipakai: 01:00 UTC = 08:00 WIB', () => {
    expect(jadwalService.waktuLokal(new Date('2025-12-01T01:00:00Z'))).toEqual({ tanggal: SENIN, hari: 1, menit: 480 });
  });

  test('buka, akan tutup, tutup + jam buka berikutnya', () => {
    expect(jadwalService.hitungStatus(jadwal, wib(SENIN, '10:00'))).toMatchObject({ status: 'buka', keterangan: 'Buka hingga 17:00' });
    expect(jadwalService.hitungStatus(jadwal, wib(SENIN, '16:30'))).toMatchObject({ status: 'akan_tutup', label: 'Akan Tutup', jam_tutup_berikutnya: '17:00' });
    expect(jadwalService.hitungStatus(jadwal, wib(SENIN, '07:00')).buka_berikutnya?.label).toBe('Buka hari ini 08:00');
    // Selasa tutup → buka berikutnya Rabu 00:00 (24 jam).
    const selasa = jadwalService.hitungStatus(jadwal, wib(SELASA, '12:00'));
    expect(selasa).toMatchObject({ status: 'tutup' });
    expect(selasa.buka_berikutnya?.label).toBe('Buka besok 00:00');
  });

  test('buka 24 jam bersambung & melewati tengah malam', () => {
    expect(jadwalService.hitungStatus(jadwal, wib('2025-12-03', '23:30'))).toMatchObject({ status: 'buka', keterangan: 'Buka 24 jam' });
    // Jumat 18:00-02:00 → Sabtu 01:30 masih buka (akan tutup).
    expect(jadwalService.hitungStatus(jadwal, wib('2025-12-06', '01:30'))).toMatchObject({ status: 'akan_tutup', jam_tutup_berikutnya: '02:00' });
    expect(jadwalService.hitungStatus(jadwal, wib('2025-12-06', '03:00')).status).toBe('tidak_diketahui');
  });

  test('jadwal khusus mengalahkan jadwal mingguan; tanpa jadwal = tidak diketahui', () => {
    expect(jadwalService.hitungStatus(jadwal, wib('2025-12-08', '10:00'))).toMatchObject({ status: 'tutup', jadwal_khusus: 'Libur' });
    expect(jadwalService.hitungStatus({ mingguan: [], khusus: [], catatan: 'Tanya pengelola' }, new Date())).toMatchObject({
      status: 'tidak_diketahui',
      keterangan: 'Tanya pengelola',
    });
  });
});

describe('jam operasional lewat API admin → publik', () => {
  let tempatId: number;
  const minggu = [1, 2, 3, 4, 5, 6, 7].map((hari) =>
    hari === 7 ? { hari, tutup: true } : hari === 6 ? { hari, buka_24_jam: true } : { hari, jam_buka: '08:00', jam_tutup: '21:00' },
  );

  test('simpan jadwal mingguan + khusus; tampil di detail & list publik', async () => {
    const res = await request(app).post('/api/admin/tempat').set(as(admin)).send({
      nama_tempat: 'Kopi Jadwal',
      deskripsi: 'Kedai',
      kategori_id: kategoriId,
      latitude: PUSAT.lat,
      longitude: PUSAT.lng,
      jadwal_operasional: { mingguan: minggu, khusus: [{ tanggal: '2030-01-01', tutup: true, keterangan: 'Tahun baru' }] },
    });
    expect(res.status).toBe(201);
    tempatId = res.body.data.id;
    expect(res.body.data.jadwal_operasional.mingguan).toHaveLength(7);
    expect(res.body.data.jadwal_operasional.mingguan[0]).toMatchObject({ hari: 1, nama_hari: 'Senin', jam_buka: '08:00', jam_tutup: '21:00' });
    expect(res.body.data.status_operasional.status).toMatch(/^(buka|akan_tutup|tutup)$/);

    const detail = (await request(app).get(`/api/tempat/${tempatId}`)).body.data;
    expect(detail.jadwal_operasional.mingguan[6]).toMatchObject({ hari: 7, tutup: true });
    expect(detail.jadwal_operasional.khusus[0]).toMatchObject({ tanggal: '2030-01-01', tutup: true, keterangan: 'Tahun baru' });
    const list = (await request(app).get('/api/tempat')).body.data.find((t: Json) => t.id === tempatId);
    expect(list.status_operasional).toBeDefined();
  });

  test('validasi: jam kosong / hari ganda ditolak dengan pesan per field', async () => {
    const res = await request(app).put(`/api/admin/tempat/${tempatId}`).set(as(admin)).send({
      nama_tempat: 'Kopi Jadwal',
      deskripsi: 'Kedai',
      jadwal_operasional: { mingguan: [{ hari: 1, jam_buka: '08:00' }, { hari: 1, tutup: true }] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.fields['jadwal_operasional.mingguan.0.jam_tutup']).toBe('Jam tutup wajib diisi.');
  });

  test('edit tanpa jadwal → jadwal lama tetap; null → dihapus (fallback "belum tersedia")', async () => {
    const tanpa = await request(app).put(`/api/admin/tempat/${tempatId}`).set(as(admin)).send({ nama_tempat: 'Kopi Jadwal', deskripsi: 'Baru' });
    expect(tanpa.body.data.jadwal_operasional.mingguan).toHaveLength(7);
    const hapus = await request(app)
      .put(`/api/admin/tempat/${tempatId}`)
      .set(as(admin))
      .send({ nama_tempat: 'Kopi Jadwal', deskripsi: 'Baru', jam_operasional: 'Hubungi pengelola', jadwal_operasional: null });
    expect(hapus.body.data.jadwal_operasional).toMatchObject({ mingguan: [], khusus: [], catatan: 'Hubungi pengelola' });
    expect(hapus.body.data.status_operasional).toMatchObject({ status: 'tidak_diketahui', keterangan: 'Hubungi pengelola' });
  });

  test('tempat lama tanpa jadwal tetap terbaca', async () => {
    const r = await query<ResultSetHeader>("INSERT INTO tempat_wisata (nama_tempat, deskripsi, jam_operasional) VALUES ('Lama', 'x', '08.00-17.00')");
    const detail = (await request(app).get(`/api/tempat/${r.insertId}`)).body.data;
    expect(detail.status_operasional.status).toBe('tidak_diketahui');
    expect(detail.jadwal_operasional.catatan).toBe('08.00-17.00');
  });
});

describe('galeri foto tempat (multi upload, urutan, foto utama)', () => {
  let tempatId: number;
  let foto: { id: number; url_foto: string; is_utama: boolean }[];

  test('beberapa gambar dalam satu request; foto pertama otomatis utama', async () => {
    tempatId = (await request(app).post('/api/admin/tempat').set(as(admin)).send({ nama_tempat: 'Galeri', deskripsi: 'x' })).body.data.id;
    const res = await request(app)
      .post(`/api/admin/tempat/${tempatId}/foto`)
      .set(as(admin))
      .attach('foto', PNG, 'a.png')
      .attach('foto', PNG, 'b.png')
      .attach('foto', PNG, 'c.png');
    expect(res.status).toBe(201);
    expect(res.body.data.items).toHaveLength(3);
    foto = res.body.data.items;
    expect(foto.map((f: Json) => f.is_utama)).toEqual([true, false, false]);
    expect(foto.every((f) => fileAda(f.url_foto))).toBe(true);
  });

  test('satu file palsu dalam batch → seluruh batch ditolak, tidak ada yang tersimpan', async () => {
    const res = await request(app)
      .post(`/api/admin/tempat/${tempatId}/foto`)
      .set(as(admin))
      .attach('foto', PNG, 'ok.png')
      .attach('foto', Buffer.from('bukan gambar sama sekali'), 'jahat.png');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Foto ke-2/);
    expect((await request(app).get(`/api/admin/tempat/${tempatId}`).set(as(admin))).body.data.foto).toHaveLength(3);
  });

  test('urutan & foto utama diatur; galeri publik mengikuti', async () => {
    const [a, b, c] = foto.map((f: Json) => f.id);
    const res = await request(app)
      .put(`/api/admin/tempat/${tempatId}/foto/urutan`)
      .set(as(admin))
      .send({ foto_ids: [c, a, b], foto_utama_id: b });
    expect(res.status).toBe(200);
    const publik = (await request(app).get(`/api/tempat/${tempatId}`)).body.data;
    // Foto utama di depan, sisanya sesuai urutan.
    expect(publik.foto.map((f: Json) => f.id)).toEqual([b, c, a]);
    expect(publik.foto_utama).toBe(foto[1].url_foto);
    expect(publik.jumlah_foto).toBe(3);

    const salah = await request(app).put(`/api/admin/tempat/${tempatId}/foto/urutan`).set(as(admin)).send({ foto_ids: [a, b] });
    expect(salah.status).toBe(400);
  });

  test('hapus foto utama → foto berikutnya menjadi utama; file dihapus', async () => {
    expect((await request(app).delete(`/api/admin/foto/${foto[1].id}`).set(as(admin))).status).toBe(200);
    expect(fileAda(foto[1].url_foto)).toBe(false);
    const sisa = (await request(app).get(`/api/tempat/${tempatId}`)).body.data.foto;
    expect(sisa.map((f: Json) => f.id)).toEqual([foto[2].id, foto[0].id]);
    expect(sisa[0].is_utama).toBe(true);
  });
});

describe('ulasan dengan foto', () => {
  let tempatId: number;
  let ulasan: { id: number; foto: { id: number; url_foto: string }[] };

  beforeAll(async () => {
    tempatId = (await request(app).post('/api/admin/tempat').set(as(admin)).send({ nama_tempat: 'Ulasan Foto', deskripsi: 'x' })).body.data.id;
  });

  test('kirim rating + teks + 2 foto (multipart); muncul di daftar ulasan', async () => {
    const res = await request(app)
      .post('/api/ulasan')
      .set(as(visitor))
      .field('tempat_id', String(tempatId))
      .field('rating', '5')
      .field('komentar', 'Bagus sekali')
      .attach('foto', PNG, '1.png')
      .attach('foto', PNG, '2.png');
    expect(res.status).toBe(201);
    ulasan = res.body.data;
    expect(ulasan).toMatchObject({ rating: 5, komentar: 'Bagus sekali' });
    expect(ulasan.foto).toHaveLength(2);
    expect(ulasan.foto[0].url_foto).toMatch(/^\/uploads\/ulasan\//);
    const list = (await request(app).get(`/api/tempat/${tempatId}/ulasan`)).body.data;
    expect(list.items[0].foto).toHaveLength(2);
    expect(list.ringkasan).toEqual({ rating_rata: 5, jumlah_ulasan: 1 });
  });

  test('ulasan JSON tanpa foto tetap didukung', async () => {
    const res = await request(app).post('/api/ulasan').set(as(visitor2)).send({ tempat_id: tempatId, rating: 3, komentar: 'Lumayan' });
    expect(res.status).toBe(201);
    expect(res.body.data.foto).toEqual([]);
  });

  test('validasi foto: > 5 file atau file palsu ditolak dan ulasan TIDAK tersimpan', async () => {
    let req = request(app).post('/api/ulasan').set(as(visitor)).field('tempat_id', String(tempatId)).field('rating', '4');
    for (let i = 0; i < 6; i += 1) req = req.attach('foto', PNG, `${i}.png`);
    const terlalu = await req;
    expect(terlalu.status).toBe(400);
    const palsu = await request(app)
      .post('/api/ulasan')
      .set(as(visitor))
      .field('tempat_id', String(tempatId))
      .field('rating', '4')
      .attach('foto', Buffer.from('<?php echo 1; ?> bukan gambar'), 'x.jpg');
    expect(palsu.status).toBe(400);
    expect((await request(app).get(`/api/tempat/${tempatId}/ulasan`)).body.data.items).toHaveLength(2);
  });

  test('hanya pemilik yang boleh mengubah; pemilik bisa hapus 1 foto & tambah foto', async () => {
    const orangLain = await request(app).put(`/api/ulasan/${ulasan.id}`).set(as(visitor2)).send({ rating: 1 });
    expect(orangLain.status).toBe(403);
    const res = await request(app)
      .put(`/api/ulasan/${ulasan.id}`)
      .set(as(visitor))
      .field('rating', '4')
      .field('komentar', 'Diperbarui')
      .field('hapus_foto_ids', String(ulasan.foto[0].id))
      .attach('foto', PNG, '3.png');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ rating: 4, komentar: 'Diperbarui' });
    expect(res.body.data.foto).toHaveLength(2);
    expect(res.body.data.foto.map((f: Json) => f.id)).not.toContain(ulasan.foto[0].id);
    expect(fileAda(ulasan.foto[0].url_foto)).toBe(false);
    expect(res.body.data.updated_at).not.toBeNull();
  });

  test('hapus ulasan: orang lain 403, pemilik 200 (foto ikut terhapus)', async () => {
    expect((await request(app).delete(`/api/ulasan/${ulasan.id}`).set(as(visitor2))).status).toBe(403);
    const foto = (await request(app).get(`/api/tempat/${tempatId}/ulasan`)).body.data.items.find((u: Json) => u.id === ulasan.id).foto;
    expect((await request(app).delete(`/api/ulasan/${ulasan.id}`).set(as(visitor))).status).toBe(200);
    expect(foto.every((f: { url_foto: string }) => !fileAda(f.url_foto))).toBe(true);
    expect((await query('SELECT COUNT(*) AS n FROM foto_ulasan WHERE ulasan_id = ?', [ulasan.id]))[0].n).toBe(0);
  });
});

/** Server stub (AI Service / Geoapify) di port acak. */
type StubRequest = IncomingMessage & { body: unknown };

/** Body yang dikirim Backend Utama ke stub AI Service. */
type DiterimaAi = { kandidat: { id: number; jarak_meter: number }[] };

function stubServer(handler: (req: StubRequest, res: ServerResponse) => void): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const stubReq: StubRequest = Object.assign(req, { body: body ? JSON.parse(body) : null });
      handler(stubReq, res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

describe('tempat terdekat & rekomendasi AI', () => {
  const ids: Record<'dekat' | 'tutup' | 'sedang' | 'jauh', number> = { dekat: 0, tutup: 0, sedang: 0, jauh: 0 };
  const semua24 = [1, 2, 3, 4, 5, 6, 7].map((hari) => ({ hari, buka_24_jam: true }));
  const selaluTutup = [1, 2, 3, 4, 5, 6, 7].map((hari) => ({ hari, tutup: true }));

  beforeAll(async () => {
    const buat = async (nama: string, lat: number, lng: number, jadwal?: Json[]): Promise<number> =>
      (
        await request(app).post('/api/admin/tempat').set(as(admin)).send({
          nama_tempat: nama,
          deskripsi: `Deskripsi ${nama}`,
          kategori_id: kategoriId,
          latitude: lat,
          longitude: lng,
          jadwal_operasional: jadwal ? { mingguan: jadwal } : undefined,
        })
      ).body.data.id;
    ids.dekat = await buat('Dekat Buka', -7.9832, 112.6316, semua24); // ~25 m
    ids.tutup = await buat('Dekat Tutup', -7.9840, 112.6320, selaluTutup); // ~125 m
    ids.sedang = await buat('Sedang', -7.9870, 112.6340, semua24); // ~520 m
    ids.jauh = await buat('Jauh Sekali', -7.9500, 112.6100, semua24); // ~4,3 km
  });

  test('jarak dihitung server (Haversine), urut terdekat, radius membatasi', async () => {
    const res = await request(app).get(`/api/tempat/terdekat?lat=${PUSAT.lat}&lng=${PUSAT.lng}&radius=1000`).set(as(admin));
    expect(res.status).toBe(200);
    const nama = res.body.data.map((t: Json) => t.nama_tempat);
    expect(nama.slice(0, 3)).toEqual(['Dekat Buka', 'Dekat Tutup', 'Sedang']);
    expect(nama).not.toContain('Jauh Sekali');
    const dekat = res.body.data[0];
    expect(dekat.jarak_meter).toBe(Math.round(haversineMeter(PUSAT.lat, PUSAT.lng, -7.9832, 112.6316)));
    expect(dekat.status_operasional.status).toBe('buka');
    expect((await request(app).get('/api/tempat/terdekat?lng=112.6').set(as(admin))).status).toBe(400);
  });

  test('AI tidak tersedia → fallback berbasis data: yang buka diutamakan, alasan menyebut jarak', async () => {
    const res = await request(app).post('/api/ai/rekomendasi-terdekat').set(as(admin)).send({ latitude: PUSAT.lat, longitude: PUSAT.lng, radius: 1000 });
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.sumber).toBe('fallback');
    expect(data.rekomendasi.map((r: { tempat: Json }) => r.tempat.nama_tempat)).toEqual(['Dekat Buka', 'Sedang', 'Dekat Tutup']);
    expect(data.rekomendasi[0].alasan).toMatch(/Berjarak \d+ m dari lokasi Anda/);
    expect(data.rekomendasi[2].tempat.status_operasional.status).toBe('tutup');
    expect(data.rekomendasi[2].alasan).toMatch(/saat ini tutup/);
  });

  test('AI: ID karangan dibuang, klaim "sedang buka" untuk tempat tutup diganti, data tempat dari DB', async () => {
    let diterima: { body: DiterimaAi; key: unknown } = { body: { kandidat: [] }, key: undefined };
    const { server, url } = await stubServer((req, res) => {
      diterima = { body: req.body as DiterimaAi, key: req.headers['x-internal-key'] };
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          data: {
            rekomendasi: [
              { tempat_id: 99999, alasan: 'Tempat karangan AI' },
              { tempat_id: ids.tutup, alasan: 'Sedang buka sekarang, cocok untuk ngopi' },
              { tempat_id: ids.dekat, alasan: 'Paling dekat dan cocok untuk foto' },
            ],
          },
        }),
      );
    });
    const asli = { ...env.ai };
    Object.assign(env.ai, { serviceUrl: url, serviceKey: 'kunci-uji' });
    try {
      const res = await request(app)
        .post('/api/ai/rekomendasi-terdekat')
        .set(as(admin))
        .send({ latitude: PUSAT.lat, longitude: PUSAT.lng, radius: 1000, preferensi: 'kopi' });
      const data = res.body.data;
      expect(data.sumber).toBe('ai');
      // Hanya kandidat dalam radius yang dikirim ke AI, beserta jarak dari server.
      expect(diterima.key).toBe('kunci-uji');
      expect(diterima.body.kandidat.map((k: Json) => k.id)).toEqual([ids.dekat, ids.tutup, ids.sedang]);
      expect(diterima.body.kandidat[0].jarak_meter).toBeGreaterThan(0);
      expect(JSON.stringify(diterima.body)).not.toMatch(/-7\.983,|112\.6315/); // koordinat pengguna tidak dikirim
      expect(data.rekomendasi.map((r: { tempat: Json }) => r.tempat.id)).toEqual([ids.tutup, ids.dekat]);
      expect(data.rekomendasi[0].alasan).not.toMatch(/sedang buka/i);
      expect(data.rekomendasi[0].alasan_sumber).toBe('data');
      expect(data.rekomendasi[1]).toMatchObject({ alasan: 'Paling dekat dan cocok untuk foto', alasan_sumber: 'ai' });
      expect(data.rekomendasi[1].tempat.nama_tempat).toBe('Dekat Buka');
    } finally {
      Object.assign(env.ai, asli);
      server.close();
    }
  });

  test('tidak ada tempat dalam radius → jujur, sebut tempat terdekat di luar radius', async () => {
    const res = await request(app).post('/api/ai/rekomendasi-terdekat').set(as(admin)).send({ latitude: -7.90, longitude: 112.50, radius: 500 });
    expect(res.body.data.rekomendasi).toEqual([]);
    expect(res.body.data.pesan).toMatch(/Tidak ada tempat wisata dalam radius 500 m/);
    expect(res.body.data.tempat_terdekat_di_luar_radius).not.toBeNull();
  });

  test('validasi koordinat wajib', async () => {
    expect((await request(app).post('/api/ai/rekomendasi-terdekat').set(as(admin)).send({ latitude: -7.98 })).status).toBe(400);
  });
});

describe('pencarian tempat & lokasi eksternal', () => {
  test('q mencari nama tempat DAN nama kategori', async () => {
    const byKategori = (await request(app).get('/api/tempat?q=Kulin')).body.data;
    expect(byKategori.length).toBeGreaterThan(0);
    expect(byKategori.every((t: Json) => t.nama_kategori === 'Kuliner')).toBe(true);
    const byNama = (await request(app).get('/api/tempat?q=Dekat')).body.data.map((t: Json) => t.nama_tempat);
    expect(byNama).toEqual(expect.arrayContaining(['Dekat Buka', 'Dekat Tutup']));
  });

  test('tanpa API key → tersedia:false (bukan error)', async () => {
    const asli = env.routing.geoapifyKey;
    env.routing.geoapifyKey = '';
    try {
      const res = await request(app).get('/api/lokasi/cari?q=alun').set(as(admin));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ tersedia: false, items: [] });
    } finally {
      env.routing.geoapifyKey = asli;
    }
  });

  test('dengan key: hasil eksternal ditandai sumber "eksternal", key tidak bocor', async () => {
    let urlDiminta;
    const { server, url } = await stubServer((req, res) => {
      urlDiminta = req.url;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ results: [{ name: 'Alun-Alun Malang', address_line2: 'Kiduldalem, Malang', lat: -7.9826, lon: 112.6308 }] }));
    });
    const asli = { key: env.routing.geoapifyKey, url: env.geocoding.url };
    env.routing.geoapifyKey = 'kunci-geo-uji';
    env.geocoding.url = url;
    geocodingService._clearCache();
    try {
      const res = await request(app).get('/api/lokasi/cari?q=alun').set(as(admin));
      expect(res.body.data.items).toEqual([
        { nama: 'Alun-Alun Malang', alamat: 'Kiduldalem, Malang', latitude: -7.9826, longitude: 112.6308, sumber: 'eksternal' },
      ]);
      expect(urlDiminta).toMatch(/filter=rect/);
      expect(JSON.stringify(res.body)).not.toContain('kunci-geo-uji');
      expect((await request(app).get('/api/lokasi/cari?q=a').set(as(admin))).status).toBe(400);
    } finally {
      env.routing.geoapifyKey = asli.key;
      env.geocoding.url = asli.url;
      server.close();
    }
  });
});
