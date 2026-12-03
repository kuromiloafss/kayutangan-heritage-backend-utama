// Ticketing: jam pembelian (WIB), pesanan, Midtrans (pembayaran, webhook,
// idempotensi), tiket otomatis, QR, scan + re-entry, kedaluwarsa.
import { resetDatabase, createUser, login, newApp, request, query, pool, lepasKunciHarian } from './helpers';
import * as waktu from '../utils/waktu';
import { env } from '../config/env';
import * as midtransClient from '../services/midtransClient';
import type { Json } from './helpers';
import { terakhir, startFakeMidtrans, kirimNotifikasi, notifikasi, pesanLunas, jamBukaHariIni, as, MIDTRANS_KEY, bodyMidtrans } from './ticketing';

const app = newApp();
let budi: string;
let ani: string;
let admin: string;
let budiId: number;
let lina: string; // pengunjung LOKAL (+62) untuk skenario harga Lokal
let gateway: Awaited<ReturnType<typeof startFakeMidtrans>>;

const SELASA = '2026-12-01';
const SABTU = '2026-12-05';
const MINGGU = '2026-12-06';
const pada = (tanggal: string, jam: string): void => waktu.setNow(new Date(`${tanggal}T${jam}+07:00`));

const pesanan = (overrides: Json = {}): Json => ({
  nama_pengunjung: 'Budi Santoso',
  tanggal_kunjungan: SELASA,
  waktu_kunjungan: '09:30',
  kategori_pengunjung: 'Turis',
  ...overrides,
});

const beli = (token: string, overrides?: Json) => request(app).post('/api/tiket/beli').set(as(token)).send(pesanan(overrides));
const bayar = (token: string, kode: string, metode = 'other_qris') => request(app).post(`/api/pesanan/${kode}/bayar`).set(as(token)).send({ metode });
const status = (token: string, kode: string) => request(app).get(`/api/pesanan/${kode}/status`).set(as(token));
const validasi = (qr: string, token: string = admin) => request(app).post('/api/admin/tiket/scan/validasi').set(as(token)).send({ qr });
const konfirmasi = (qr: string, token: string = admin) => request(app).post('/api/admin/tiket/scan/konfirmasi').set(as(token)).send({ qr });

async function pesanBaru(overrides?: Json, token: string = budi): Promise<string> {
  const res = await beli(token, overrides);
  expect(res.status).toBe(201);
  return res.body.data.kode_pesanan;
}

beforeAll(async () => {
  await resetDatabase();
  // Budi = TURIS (nomor Malaysia); kategori tiket ditentukan server dari nomor.
  budiId = await createUser({ email: 'budi@example.com', nama: 'Budi Santoso', telepon: '+60123456789' });
  await createUser({ email: 'lina@example.com', nama: 'Lina', telepon: '+628123450001' });
  await createUser({ email: 'ani@example.com', nama: 'Ani' });
  await createUser({ email: 'admin@example.com', role: 'admin' });
  budi = await login(app, 'budi@example.com');
  ani = await login(app, 'ani@example.com');
  admin = await login(app, 'admin@example.com');
  lina = await login(app, 'lina@example.com');
  gateway = await startFakeMidtrans();
});
afterAll(async () => {
  waktu.setNow(null);
  await gateway.close();
  await pool.end();
});
beforeEach(async () => {
  pada(SELASA, '10:00:00');
  await lepasKunciHarian();
});

describe('harga & jadwal pembelian (waktu server WIB)', () => {
  test('GET /api/tiket/harga: harga, jadwal, tanggal default, metode Midtrans', async () => {
    const res = await request(app).get('/api/tiket/harga');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      harga: { Lokal: 5000, Turis: 15000 },
      batas_bayar_menit: 10,
      pembayaran_tersedia: true,
      jadwal_pembelian: { buka: true, zona_waktu: 'Asia/Jakarta', tanggal_hari_ini: SELASA, tanggal_default: SELASA, jam_tutup: '19:30' },
    });
    expect(res.body.data.metode_pembayaran).toEqual(expect.arrayContaining([expect.objectContaining({ kode: 'other_qris', nama: 'QRIS' })]));
    expect(res.body.data.penyedia_pembayaran).toBe('Midtrans');
    expect(JSON.stringify(res.body)).not.toContain(MIDTRANS_KEY);
  });

  // Pembelian tersedia 24 jam (jam server WIB), untuk tanggal kunjungan mana pun.
  test.each([
    ['01.00 WIB (tengah malam)', '01:00:00'],
    ['06.59 WIB (sebelum jam kunjungan)', '06:59:59'],
    ['12.00 WIB', '12:00:00'],
    ['19.31 WIB (setelah jam kunjungan weekday)', '19:31:00'],
    ['23.00 WIB', '23:00:00'],
  ])('pembelian 24 jam: membeli pukul %s tetap bisa', async (_n, jam) => {
    pada(SELASA, jam);
    const res = await beli(budi, { tanggal_kunjungan: SABTU, waktu_kunjungan: '20:00' });
    expect(res.status).toBe(201);
    expect(res.body.data.jam_kunjungan).toMatchObject({ hari: 'Sabtu', jenis: 'weekend', buka: '07:00', tutup: '22:00' });
  });

  // Jam kunjungan mengikuti HARI pada tanggal kunjungan (bukan tanggal beli).
  test.each([
    ['weekday 07.00 tepat', SELASA, '07:00', 201],
    ['weekday 06.59', SELASA, '06:59', 400],
    ['weekday 19.30 tepat', SELASA, '19:30', 201],
    ['weekday 19.31', SELASA, '19:31', 400],
    ['weekday 21.00', SELASA, '21:00', 400],
    ['Sabtu 21.59', SABTU, '21:59', 201],
    ['Sabtu 22.00 tepat', SABTU, '22:00', 201],
    ['Sabtu 22.01', SABTU, '22:01', 400],
    ['Minggu 07.00 tepat', MINGGU, '07:00', 201],
    ['Minggu 21.30', MINGGU, '21:30', 201],
    ['Minggu 06.30', MINGGU, '06:30', 400],
  ])('jam kunjungan: %s', async (_n, tanggal, jamKunjungan, expected) => {
    pada(SELASA, '03:00:00'); // dibeli dini hari: jam pembelian tidak berpengaruh
    const res = await beli(budi, { tanggal_kunjungan: tanggal, waktu_kunjungan: jamKunjungan });
    expect(res.status).toBe(expected);
    if (expected === 400) {
      expect(res.body.error.fields).toHaveProperty('waktu_kunjungan');
      expect(res.body.message).toMatch(/07\.00–(19\.30|22\.00) WIB/);
    }
  });

  test('jadwal kunjungan berubah mengikuti tanggal (weekday -> weekend) & dikembalikan API', async () => {
    pada(SELASA, '10:00:00');
    const rabu = await beli(budi, { tanggal_kunjungan: '2026-12-02', waktu_kunjungan: '19:00' });
    expect(rabu.body.data.jam_kunjungan).toMatchObject({ hari: 'Rabu', jenis: 'weekday', tutup: '19:30', teks: '07.00–19.30 WIB' });
    const minggu = await beli(budi, { tanggal_kunjungan: MINGGU, waktu_kunjungan: '21:00' });
    expect(minggu.body.data.jam_kunjungan).toMatchObject({ hari: 'Minggu', jenis: 'weekend', tutup: '22:00', teks: '07.00–22.00 WIB' });
    const harga = await request(app).get('/api/tiket/harga');
    expect(harga.body.data.jadwal_kunjungan).toEqual({
      zona_waktu: 'Asia/Jakarta',
      senin_jumat: { buka: '07:00', tutup: '19:30' },
      sabtu_minggu: { buka: '07:00', tutup: '22:00' },
    });
  });

  test('setelah jam kunjungan hari ini berakhir: pembelian TETAP dibuka, default tanggal besok, tiket hari ini ditolak', async () => {
    pada(SELASA, '20:00:00');
    const harga = await request(app).get('/api/tiket/harga');
    expect(harga.body.data.jadwal_pembelian).toMatchObject({ buka: true, tanggal_default: '2026-12-02', kunjungan_hari_ini_berakhir: true });
    expect(harga.body.data.jadwal_pembelian.pesan).toMatch(/24 jam/);
    expect((await beli(budi, { tanggal_kunjungan: '2026-12-02' })).status).toBe(201);
    const hariIni = await beli(budi, { tanggal_kunjungan: SELASA });
    expect(hariIni.status).toBe(422);
    expect(hariIni.body.error.code).toBe('JAM_KUNJUNGAN_BERAKHIR');
    // Weekend: kunjungan hari ini masih bisa sampai 22.00.
    pada(SABTU, '21:00:00');
    expect((await beli(budi, { tanggal_kunjungan: SABTU, waktu_kunjungan: '21:30' })).status).toBe(201);
  });

  test('jam/tanggal dari client diabaikan; hanya jam server yang dipakai', async () => {
    pada(SELASA, '19:45:00'); // jam kunjungan hari ini sudah berakhir (server)
    const res = await request(app)
      .post('/api/tiket/beli')
      .set(as(budi))
      .set('Date', 'Tue, 01 Dec 2026 03:00:00 GMT')
      .send({ ...pesanan(), waktu_server: '2026-12-01T10:00:00+07:00', jam_perangkat: '10:00' });
    expect(res.status).toBe(422);
  });

  test.each([
    ['tanggal lampau', { tanggal_kunjungan: '2026-11-30' }, 'tanggal_kunjungan'],
    ['terlalu jauh', { tanggal_kunjungan: '2027-04-01' }, 'tanggal_kunjungan'],
    ['jumlah 0', { jumlah_tiket: 0 }, 'jumlah_tiket'],
    ['jumlah lebih dari 1 (1 akun = 1 tiket per tanggal)', { jumlah_tiket: 2 }, 'jumlah_tiket'],
    ['kategori tidak dikenal', { kategori_pengunjung: 'Mancanegara' }, 'kategori_pengunjung'],
    ['waktu salah', { waktu_kunjungan: '25:00' }, 'waktu_kunjungan'],
  ])('validasi pesanan: %s', async (_name, overrides, field) => {
    const res = await beli(budi, overrides);
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toHaveProperty(field);
  });
});

describe('pesanan & detail sebelum pembayaran', () => {
  test('beli wajib login', async () => {
    expect((await request(app).post('/api/tiket/beli').send(pesanan())).status).toBe(401);
  });

  test('pesanan: total dihitung server, user dari token, belum ada tiket', async () => {
    const res = await request(app).post('/api/tiket/beli').set(as(budi)).send({ ...pesanan(), user_id: 999, total: 1, status: 'DIBAYAR' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      nama_pemesan: 'Budi Santoso',
      tanggal_kunjungan: SELASA,
      jumlah_tiket: 1,
      harga_satuan: 15000,
      subtotal: 15000,
      biaya_tambahan: 0,
      total: 15000,
      status: 'MENUNGGU_PEMBAYARAN',
      kode_tiket: null,
      pembayaran: null,
    });
    expect(res.body.data.kode_pesanan).toMatch(/^KHO-\d{6}-[A-Z2-9]{8}$/);
    expect(new Date(res.body.data.batas_bayar).getTime() - waktu.now().getTime()).toBe(10 * 60 * 1000);
    const [row] = await query('SELECT user_id FROM pesanan WHERE kode_pesanan = ?', [res.body.data.kode_pesanan]);
    expect(row.user_id).toBe(budiId);
    expect((await query('SELECT COUNT(*) n FROM tiket'))[0].n).toBe(0);

    // Detail pesanan (halaman konfirmasi) — hanya pemilik.
    const detail = await request(app).get(`/api/pesanan/${res.body.data.kode_pesanan}`).set(as(budi));
    expect(detail.body.data).toMatchObject({ kode_pesanan: res.body.data.kode_pesanan, total: 15000, status: 'MENUNGGU_PEMBAYARAN' });
    expect((await request(app).get(`/api/pesanan/${res.body.data.kode_pesanan}`).set(as(ani))).status).toBe(404);
    expect((await bayar(ani, res.body.data.kode_pesanan)).status).toBe(404);
  });

  test('pengguna membatalkan pesanan yang belum dibayar', async () => {
    const kode = await pesanBaru();
    const res = await request(app).post(`/api/pesanan/${kode}/batal`).set(as(budi));
    expect(res.body.data.status).toBe('DIBATALKAN');
    expect((await bayar(budi, kode)).status).toBe(409);
  });
});

describe('Midtrans: pembayaran, webhook, idempotensi', () => {
  test('metode tidak tersedia -> 400; Midtrans belum dikonfigurasi -> 503', async () => {
    const kode = await pesanBaru();
    expect((await bayar(budi, kode, 'METODE_KARANGAN')).status).toBe(400);
    const simpan = env.midtrans.serverKey;
    env.midtrans.serverKey = '';
    try {
      const res = await bayar(budi, kode);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('PAYMENT_NOT_CONFIGURED');
    } finally {
      env.midtrans.serverKey = simpan;
    }
  });

  test('e-wallet lewat halaman Snap (server key, metode terpilih, nominal server, kedaluwarsa); idempoten', async () => {
    const kode = await pesanBaru();
    const sebelum = gateway.state.requests.length;
    const res = await bayar(budi, kode, 'gopay');
    expect(res.status).toBe(200);
    expect(res.body.data.pembayaran).toMatchObject({
      invoice_number: `${kode}-P1`,
      metode: 'gopay',
      metode_label: 'GoPay',
      provider: 'MIDTRANS',
      status: 'PENDING',
      instruksi: null,
    });
    expect(res.body.data.pembayaran.payment_url).toMatch(/^https:\/\/app\.sandbox\.midtrans\.com\/snap\//);
    const sent = terakhir(gateway.state.requests);
    expect(sent.body.transaction_details).toEqual({ order_id: `${kode}-P1`, gross_amount: 15000 });
    expect(sent.body.enabled_payments).toEqual(['gopay']);
    expect(sent.body.expiry).toEqual({ unit: 'minute', duration: 10 });
    expect(sent.body.item_details.reduce((n, i) => n + i.price * i.quantity, 0)).toBe(15000);
    expect(gateway.state.signatureSalah).toBe(0);
    // Klik ulang metode yang sama -> sesi yang sama, tidak membuat transaksi baru.
    const again = await bayar(budi, kode, 'gopay');
    expect(again.body.data.pembayaran.payment_url).toBe(res.body.data.pembayaran.payment_url);
    expect(gateway.state.requests.length).toBe(sebelum + 1);
  });

  test('QRIS lewat Core API: QR string & URL gambar QR tampil di aplikasi, nominal sama, simulator sandbox', async () => {
    const kode = await pesanBaru();
    const sebelum = gateway.state.charges.length;
    const res = await bayar(budi, kode, 'other_qris');
    expect(res.status).toBe(200);
    const p = res.body.data.pembayaran;
    expect(p).toMatchObject({ metode: 'other_qris', metode_label: 'QRIS', status: 'PENDING', payment_url: null, jumlah: 15000 });
    expect(p.instruksi).toMatchObject({
      jenis: 'QRIS',
      qr_string: expect.stringMatching(/^000201/),
      qr_image_url: expect.stringMatching(/^https:\/\/api\.sandbox\.midtrans\.com\/v2\/qris\/.+\/qr-code$/),
      simulator_url: 'https://simulator.sandbox.midtrans.com/v2/qris/index',
    });
    const sent = terakhir(gateway.state.charges).body;
    expect(sent).toMatchObject({
      payment_type: 'qris',
      transaction_details: { order_id: `${kode}-P1`, gross_amount: 15000 },
      custom_expiry: { expiry_duration: 10, unit: 'minute' },
    });
    expect(sent.item_details.reduce((n, i) => n + i.price * i.quantity, 0)).toBe(15000);
    // Idempoten: klik ulang QRIS tidak membuat transaksi baru.
    expect((await bayar(budi, kode, 'other_qris')).body.data.pembayaran.instruksi.qr_string).toBe(p.instruksi.qr_string);
    expect(gateway.state.charges.length).toBe(sebelum + 1);
    // Alias lama "qris" -> QRIS Core API juga.
    expect(midtransClient.lewatCoreApi('qris')).toBe(true);
    // Status pesanan tetap memuat instruksi selama masih bisa dibayar.
    expect((await status(budi, kode)).body.data.pembayaran.instruksi.jenis).toBe('QRIS');
  });

  test('ganti metode: transaksi lama dibatalkan di Midtrans; QRIS/VA lama tidak ditampilkan lagi', async () => {
    const kode = await pesanBaru();
    const qris = (await bayar(budi, kode, 'other_qris')).body.data.pembayaran;
    const va = await bayar(budi, kode, 'bni_va');
    expect(va.body.data.pembayaran).toMatchObject({ invoice_number: `${kode}-P2`, instruksi: { jenis: 'VA', bank: 'BNI', nomor: '12345678901' } });
    expect(gateway.state.dibatalkan).toContain(qris.invoice_number);
    // Pesanan dibatalkan pengguna -> transaksi VA dibatalkan juga di gateway.
    await request(app).post(`/api/pesanan/${kode}/batal`).set(as(budi));
    expect(gateway.state.dibatalkan).toContain(`${kode}-P2`);
    expect((await status(budi, kode)).body.data.pembayaran.instruksi).toBeNull();
  });

  test('Virtual Account mulai Rp5.000 (Core API): nominal aplikasi = Midtrans = database', async () => {
    const kode = await pesanBaru({}, lina); // pengunjung LOKAL: Rp5.000
    for (const [metode, bank] of [['bca_va', 'BCA'], ['bri_va', 'BRI'], ['permata_va', 'PERMATA']]) {
      const res = await bayar(lina, kode, metode);
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(5000);
      expect(res.body.data.pembayaran).toMatchObject({ jumlah: 5000, instruksi: { jenis: 'VA', bank } });
      expect(terakhir(gateway.state.charges).body.transaction_details.gross_amount).toBe(5000);
    }
    const mandiri = await bayar(lina, kode, 'echannel');
    expect(mandiri.body.data.pembayaran.instruksi).toMatchObject({ jenis: 'BILL', bank: 'MANDIRI', biller_code: '70012', nomor: '990123456789' });
    const [row] = await query('SELECT jumlah FROM pembayaran WHERE invoice_number = ?', [mandiri.body.data.pembayaran.invoice_number]);
    expect(Number(row.jumlah)).toBe(5000);
    const [ps] = await query('SELECT total FROM pesanan WHERE kode_pesanan = ?', [kode]);
    expect(Number(ps.total)).toBe(5000);
  });

  test('Midtrans mengembalikan nominal berbeda -> transaksi ditolak (502), tidak disimpan', async () => {
    const kode = await pesanBaru();
    gateway.state.nominalBeda = true;
    try {
      const res = await bayar(budi, kode, 'bca_va');
      expect(res.status).toBe(502);
    } finally {
      gateway.state.nominalBeda = false;
    }
    expect((await query('SELECT COUNT(*) n FROM pembayaran p JOIN pesanan s ON s.id = p.pesanan_id WHERE s.kode_pesanan = ?', [kode]))[0].n).toBe(0);
  });

  test('pembayaran pending: status menunggu, belum ada tiket/bukti', async () => {
    const kode = await pesanBaru();
    await bayar(budi, kode);
    const res = await status(budi, kode);
    expect(res.body.data).toMatchObject({ status: 'MENUNGGU_PEMBAYARAN', kode_tiket: null, tiket: null });
    expect(res.body.data.pembayaran.status).toBe('PENDING');
  });

  test('webhook signature tidak valid ditolak (401), tiket tidak terbit, dicatat', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    const res = await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, 15000), { salah: true });
    expect(res.status).toBe(401);
    expect((await status(budi, kode)).body.data.status).toBe('MENUNGGU_PEMBAYARAN');
    const [log] = await query("SELECT COUNT(*) n FROM pembayaran_webhook WHERE signature_valid = 0 AND hasil = 'SIGNATURE_TIDAK_VALID'");
    expect(log.n).toBeGreaterThan(0);
    // Tanpa header sama sekali juga ditolak.
    expect((await request(app).post('/api/pembayaran/midtrans/notifikasi').send({ order_id: b.pembayaran.invoice_number, transaction_status: 'settlement' })).status).toBe(401);
  });

  test('webhook sukses -> tiket otomatis terbit (tanpa admin); notifikasi berulang tidak menerbitkan tiket ganda', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    const body = notifikasi(b.pembayaran.invoice_number, 15000);
    const pertama = await kirimNotifikasi(app, body, { requestId: 'notif-001' });
    expect(pertama.status).toBe(200);
    expect(pertama.body.message).toBe('TIKET_TERBIT');
    // Notifikasi yang sama dikirim ulang (retry Midtrans).
    const ulang = await kirimNotifikasi(app, body, { requestId: 'notif-001' });
    expect(ulang.body.message).toBe('DUPLIKAT');
    // Request-Id berbeda untuk transaksi yang sama.
    const lain = await kirimNotifikasi(app, body, { requestId: 'notif-002' });
    expect(lain.body.message).toBe('SUDAH_DIPROSES');
    const [{ n }] = await query('SELECT COUNT(*) n FROM tiket t JOIN pesanan p ON p.id = t.pesanan_id WHERE p.kode_pesanan = ?', [kode]);
    expect(n).toBe(1);

    const res = await status(budi, kode);
    expect(res.body.data).toMatchObject({ status: 'DIBAYAR', pembayaran: { status: 'SUCCESS', metode_label: 'QRIS', payment_url: null } });
    expect(res.body.data.dibayar_pada).toEqual(expect.any(String));
    expect(res.body.data.tiket).toMatchObject({
      kode_pesanan: kode,
      status_pembayaran: 'Berhasil',
      status_penggunaan: 'ACTIVE',
      qr_tersedia: true,
      metode_pembayaran: 'QRIS',
      jumlah_tiket: 1,
      total_harga: 15000,
    });
  });

  test('webhook sukses bersamaan (5x) tetap hanya satu tiket', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    const body = notifikasi(b.pembayaran.invoice_number, 15000);
    const hasil = await Promise.all(Array.from({ length: 5 }, (_, i) => kirimNotifikasi(app, body, { requestId: `paralel-${kode}-${i}` })));
    expect(hasil.every((r) => r.status === 200)).toBe(true);
    expect(hasil.filter((r) => r.body.message === 'TIKET_TERBIT')).toHaveLength(1);
    const [{ n }] = await query('SELECT COUNT(*) n FROM tiket t JOIN pesanan p ON p.id = t.pesanan_id WHERE p.kode_pesanan = ?', [kode]);
    expect(n).toBe(1);
  });

  test('pembayaran gagal -> GAGAL, boleh coba metode lain', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, 15000, 'FAILED'));
    const res = await status(budi, kode);
    expect(res.body.data).toMatchObject({ status: 'GAGAL', tiket: null, pembayaran: { status: 'FAILED' } });
    const retry = await bayar(budi, kode, 'gopay');
    expect(retry.status).toBe(200);
    expect(retry.body.data.pembayaran).toMatchObject({ invoice_number: `${kode}-P2`, metode: 'gopay', status: 'PENDING' });
  });

  test('pembayaran kedaluwarsa (notifikasi Midtrans & batas waktu server)', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, 15000, 'EXPIRED'));
    expect((await status(budi, kode)).body.data.status).toBe('KEDALUWARSA');

    const kode2 = await pesanBaru();
    await bayar(budi, kode2);
    pada(SELASA, '10:11:00'); // lewat 10 menit
    const res = await status(budi, kode2);
    expect(res.body.data).toMatchObject({ status: 'KEDALUWARSA', pembayaran: { status: 'EXPIRED', payment_url: null } });
    expect((await bayar(budi, kode2)).status).toBe(409);
  });

  test('status diverifikasi server lewat Status API Midtrans (tanpa webhook)', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    expect((await status(budi, kode)).body.data.status).toBe('MENUNGGU_PEMBAYARAN');
    gateway.state.status[b.pembayaran.invoice_number] = { status: 'SUCCESS', amount: 15000 };
    pada(SELASA, '10:00:10'); // lewati jeda cek 5 detik
    const res = await status(budi, kode);
    expect(res.body.data.status).toBe('DIBAYAR');
    expect(res.body.data.tiket.status_penggunaan).toBe('ACTIVE');
  });

  test('nominal notifikasi tidak cocok -> tiket tidak terbit', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    const res = await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, 1000));
    expect(res.body.message).toBe('NOMINAL_TIDAK_COCOK');
    expect((await status(budi, kode)).body.data.status).toBe('MENUNGGU_PEMBAYARAN');
  });

  test('pembayaran bisa kapan saja; tiket HARI INI tidak bisa dibayar setelah jam kunjungan hari ini berakhir', async () => {
    pada(SELASA, '19:25:00');
    const kode = await pesanBaru();
    pada(SELASA, '19:31:00');
    const res = await bayar(budi, kode);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('JAM_KUNJUNGAN_BERAKHIR');
    // Tiket untuk besok tetap bisa dibayar malam hari.
    await lepasKunciHarian();
    pada(SELASA, '19:35:00');
    const besok = await pesanBaru({ tanggal_kunjungan: '2026-12-02' });
    pada(SELASA, '19:40:00');
    expect((await bayar(budi, besok)).status).toBe(200);
  });

  test('Midtrans menolak membuat transaksi -> 502, status tidak berubah', async () => {
    const kode = await pesanBaru();
    gateway.state.gagalBuat = true;
    try {
      expect((await bayar(budi, kode)).status).toBe(502);
    } finally {
      gateway.state.gagalBuat = false;
    }
    expect((await status(budi, kode)).body.data).toMatchObject({ status: 'MENUNGGU_PEMBAYARAN', pembayaran: null });
  });
});

describe('Midtrans: pemetaan status & signature', () => {
  const midtrans = midtransClient;

  test('status Midtrans -> status internal', () => {
    expect(midtrans.statusInternal('settlement')).toBe('SUCCESS');
    expect(midtrans.statusInternal('capture', 'accept')).toBe('SUCCESS');
    expect(midtrans.statusInternal('capture', 'challenge')).toBe('PENDING');
    expect(midtrans.statusInternal('pending')).toBe('PENDING');
    expect(midtrans.statusInternal('deny')).toBe('FAILED');
    expect(midtrans.statusInternal('cancel')).toBe('FAILED');
    expect(midtrans.statusInternal('expire')).toBe('EXPIRED');
    expect(midtrans.statusInternal('refund')).toBe('PENDING');
  });

  test('signature_key SHA-512 diverifikasi; nominal/status diubah -> tidak valid', () => {
    const body = bodyMidtrans({ invoice: 'KHO-X-P1', amount: 15000 });
    expect(midtrans.signatureValid(body)).toBe(true);
    expect(midtrans.signatureValid({ ...body, gross_amount: '1.00' })).toBe(false);
    expect(midtrans.signatureValid({ ...body, status_code: '201' })).toBe(false);
    expect(midtrans.signatureValid({ ...body, signature_key: undefined })).toBe(false);
  });

  test('alias "qris" -> "other_qris"; channel Snap dengan minimum nominal ditolak dengan pesan jelas', async () => {
    expect(midtrans.kodeSnap('qris')).toBe('other_qris');
    expect(midtrans.kodeSnap('gopay')).toBe('gopay');
    expect(midtrans.lewatCoreApi('bca_va')).toBe(true);
    const simpan = env.midtrans.metode;
    env.midtrans.metode = [...simpan, 'indomaret'];
    try {
      const kode = await pesanBaru({}, lina); // pengunjung LOKAL: Rp5.000
      const res = await bayar(lina, kode, 'indomaret');
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/minimal Rp10\.000/);
      expect((await bayar(lina, kode, 'gopay')).status).toBe(200);
    } finally {
      env.midtrans.metode = simpan;
    }
  });

  test('dibayar di gateway tepat setelah batas waktu kita lewat -> tetap direkonsiliasi & tiket terbit', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    pada(SELASA, '10:12:00'); // batas 10 menit lewat -> KEDALUWARSA di sisi kita
    expect((await status(budi, kode)).body.data.status).toBe('KEDALUWARSA');
    gateway.state.status[b.pembayaran.invoice_number] = { status: 'SUCCESS', amount: 15000 };
    pada(SELASA, '10:12:10');
    const res = await status(budi, kode);
    expect(res.body.data.status).toBe('DIBAYAR');
    expect(res.body.data.tiket.status_penggunaan).toBe('ACTIVE');
  });

  test('notifikasi pending tidak menerbitkan tiket; status challenge kartu tidak dianggap lunas', async () => {
    const kode = await pesanBaru();
    const b = (await bayar(budi, kode)).body.data;
    expect((await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, 15000, 'PENDING'))).body.message).toBe('MENUNGGU');
    expect((await status(budi, kode)).body.data).toMatchObject({ status: 'MENUNGGU_PEMBAYARAN', tiket: null });
  });
});

describe('tiket, QR & scan (check-in / re-entry / expired)', () => {
  let lunas: Awaited<ReturnType<typeof pesanLunas>>;
  beforeAll(async () => {
    pada(SELASA, '10:00:00');
    await lepasKunciHarian();
    lunas = await pesanLunas(app, budi, pesanan());
  });

  test('QR unik, acak, tanpa data pribadi; hanya untuk pemilik', async () => {
    const qr = lunas.tiket.qr;
    expect(qr).toMatch(/^KHT1\.[A-Za-z0-9_-]{43}$/);
    expect(qr).not.toContain(lunas.tiket.kode_tiket);
    expect(qr).not.toContain('Budi');
    const lain = await pesanLunas(app, budi, pesanan());
    expect(lain.tiket.qr).not.toBe(qr);
    const detail = await request(app).get(`/api/tiket/${lunas.tiket.kode_tiket}`).set(as(budi));
    expect(detail.body.data.qr).toBe(qr);
    expect((await request(app).get(`/api/tiket/${lunas.tiket.kode_tiket}`).set(as(ani))).status).toBe(404);
    const adminView = await request(app).get(`/api/tiket/${lunas.tiket.kode_tiket}`).set(as(admin));
    expect(adminView.body.data.qr).toBeNull();
  });

  test('scan hanya admin', async () => {
    expect((await validasi(lunas.tiket.qr, budi)).status).toBe(403);
    expect((await konfirmasi(lunas.tiket.qr, budi)).status).toBe(403);
  });

  test('scan pertama VALID -> konfirmasi check-in; scan ke-2 & ke-3 re-entry pada hari yang sama', async () => {
    const qr = lunas.tiket.qr;
    const jumlahTiketAwal = (await query('SELECT COUNT(*) n FROM tiket'))[0].n;
    const v1 = await validasi(qr);
    expect(v1.body.data).toMatchObject({ hasil: 'VALID', label: 'VALID', boleh_masuk: true });
    expect(v1.body.data.tiket).toMatchObject({
      kode_tiket: lunas.tiket.kode_tiket,
      kode_pesanan: lunas.kode,
      nama_pengunjung: 'Budi Santoso',
      jumlah_tiket: 1,
      metode_pembayaran: 'QRIS',
      status_pembayaran: 'Berhasil',
      status_penggunaan: 'ACTIVE',
      check_in_pertama: null,
    });
    // Validasi saja tidak mengubah status.
    expect((await validasi(qr)).body.data.hasil).toBe('VALID');

    pada(SELASA, '10:05:00');
    const k1 = await konfirmasi(qr);
    expect(k1.body.data).toMatchObject({ hasil: 'CHECK_IN', label: 'VALID', boleh_masuk: true });
    expect(k1.body.data.tiket.status_penggunaan).toBe('CHECKED_IN');
    const checkIn = k1.body.data.tiket.check_in_pertama;
    expect(new Date(checkIn).toISOString()).toBe(new Date('2026-12-01T10:05:00+07:00').toISOString());

    pada(SELASA, '13:00:00');
    const v2 = await validasi(qr);
    expect(v2.body.data).toMatchObject({ hasil: 'SUDAH_DIPINDAI_HARI_INI', label: 'SUDAH DIPINDAI HARI INI', boleh_masuk: true });
    expect(v2.body.data.tiket.check_in_pertama).toBe(checkIn);
    const k2 = await konfirmasi(qr);
    expect(k2.body.data).toMatchObject({ hasil: 'RE_ENTRY_DIIZINKAN', label: 'RE-ENTRY DIIZINKAN', boleh_masuk: true });

    pada(SELASA, '18:00:00');
    const k3 = await konfirmasi(qr);
    expect(k3.body.data.hasil).toBe('RE_ENTRY_DIIZINKAN');
    expect(k3.body.data.tiket.check_in_pertama).toBe(checkIn);
    expect(k3.body.data.riwayat_hari_ini.map((s: Json) => s.jenis)).toEqual(['RE_ENTRY', 'RE_ENTRY', 'CHECK_IN']);
    expect((await query('SELECT COUNT(*) n FROM tiket'))[0].n).toBe(jumlahTiketAwal); // scan tidak menerbitkan tiket baru

    // Tiket masih bisa ditampilkan pemilik untuk re-entry hari itu.
    const mine = await request(app).get(`/api/tiket/${lunas.tiket.kode_tiket}`).set(as(budi));
    expect(mine.body.data).toMatchObject({ status_penggunaan: 'CHECKED_IN', qr_tersedia: true });
  });

  test('tanggal berikutnya: EXPIRED, tidak bisa check-in/re-entry, QR tidak ditampilkan, riwayat tetap ada', async () => {
    pada('2026-12-02', '09:00:00');
    const v = await validasi(lunas.tiket.qr);
    expect(v.body.data).toMatchObject({ hasil: 'EXPIRED', label: 'EXPIRED', boleh_masuk: false });
    expect(v.body.data.pesan).toMatch(/melewati tanggal kunjungan/);
    const k = await konfirmasi(lunas.tiket.qr);
    expect(k.body.data).toMatchObject({ hasil: 'EXPIRED', boleh_masuk: false });
    const scans = await query("SELECT jenis, hasil FROM tiket_scan WHERE tanggal_scan = '2026-12-02'");
    expect(scans.every((s) => s.jenis === 'DITOLAK' && s.hasil === 'EXPIRED')).toBe(true);

    const saya = await request(app).get('/api/tiket/saya').set(as(budi));
    const dipakai = saya.body.data.find((t: Json) => t.kode_tiket === lunas.tiket.kode_tiket);
    expect(dipakai).toMatchObject({ status_penggunaan: 'CHECKED_IN', qr: null, qr_tersedia: false });
    const tidakDipakai = saya.body.data.find((t: Json) => t.kode_tiket !== lunas.tiket.kode_tiket);
    expect(tidakDipakai).toMatchObject({ status_penggunaan: 'EXPIRED', qr: null, qr_tersedia: false });
    // Bukti transaksi tetap bisa dilihat.
    const bukti = await request(app).get(`/api/pesanan/${lunas.kode}`).set(as(budi));
    expect(bukti.body.data).toMatchObject({ status: 'DIBAYAR', kode_tiket: lunas.tiket.kode_tiket });
    const riwayat = await request(app).get('/api/pesanan/saya').set(as(budi));
    expect(riwayat.body.data.some((p: Json) => p.kode_pesanan === lunas.kode)).toBe(true);
  });

  test('tiket belum dibayar, dibatalkan, belum berlaku, dan QR palsu ditolak', async () => {
    await query(
      `INSERT INTO tiket (user_id, kode_tiket, nama_pengunjung, tanggal_kunjungan, waktu_kunjungan, kategori_pengunjung,
                          jumlah_tiket, total_harga, status_pembayaran, status_tiket, qr_token)
       VALUES (?, 'KH-LAMA-UNPAID', 'Lama', ?, '09:00:00', 'Lokal', 1, 5000, 'Menunggu', 'Belum Aktif', ?)`,
      [budiId, SELASA, 'a'.repeat(43)],
    );
    expect((await validasi(`KHT1.${'a'.repeat(43)}`)).body.data).toMatchObject({ hasil: 'BELUM_DIBAYAR', label: 'BELUM DIBAYAR', boleh_masuk: false });

    const batal = await pesanLunas(app, budi, pesanan());
    await query("UPDATE tiket SET status_penggunaan = 'CANCELLED' WHERE kode_tiket = ?", [batal.tiket.kode_tiket]);
    expect((await validasi(batal.tiket.qr)).body.data).toMatchObject({ hasil: 'CANCELLED', label: 'CANCELLED' });
    expect((await konfirmasi(batal.tiket.qr)).body.data.hasil).toBe('CANCELLED');

    const besok = await pesanLunas(app, budi, pesanan({ tanggal_kunjungan: '2026-12-03' }));
    expect((await validasi(besok.tiket.qr)).body.data).toMatchObject({ hasil: 'BELUM_BERLAKU', boleh_masuk: false });

    for (const palsu of ['KHT1.bukan-token', `KHT1.${'Z'.repeat(43)}`, besok.tiket.kode_tiket, '<script>', '1']) {
      const res = await validasi(palsu);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ hasil: 'TIDAK_DITEMUKAN', label: 'TIKET TIDAK DITEMUKAN', tiket: null });
    }
    expect((await validasi('')).status).toBe(400);
  });

  test('scan bersamaan oleh beberapa petugas: tepat satu CHECK_IN, sisanya RE_ENTRY', async () => {
    const t = await pesanLunas(app, budi, pesanan());
    const hasil = await Promise.all(Array.from({ length: 6 }, () => konfirmasi(t.tiket.qr)));
    expect(hasil.filter((r) => r.body.data.hasil === 'CHECK_IN')).toHaveLength(1);
    expect(hasil.filter((r) => r.body.data.hasil === 'RE_ENTRY_DIIZINKAN')).toHaveLength(5);
    const rows = await query(
      `SELECT s.jenis, COUNT(*) n FROM tiket_scan s JOIN tiket t ON t.id = s.tiket_id WHERE t.kode_tiket = ? GROUP BY s.jenis`,
      [t.tiket.kode_tiket],
    );
    expect(Object.fromEntries(rows.map((r) => [r.jenis, r.n]))).toEqual({ CHECK_IN: 1, RE_ENTRY: 5 });
  });

  test('akses peta mengikuti tiket berlaku hari ini', async () => {
    const res = await request(app).get('/api/tiket/cek-akses').set(as(budi));
    expect(res.body).toMatchObject({ data: { akses: true }, akses: true });
    const legacy = await request(app).get(`/api/tiket/cek-akses/${budiId}`).set(as(budi));
    expect(legacy.body.akses).toBe(true);
    expect((await request(app).get(`/api/tiket/cek-akses/${budiId}`).set(as(ani))).status).toBe(403);
    expect((await request(app).get('/api/tiket/cek-akses').set(as(ani))).body.data.akses).toBe(false);
  });
});

describe('admin: daftar tiket, transaksi, detail & riwayat scan', () => {
  test('cari berdasarkan kode tiket / nomor transaksi; detail memuat riwayat scan', async () => {
    const t = await pesanLunas(app, budi, pesanan());
    await konfirmasi(t.tiket.qr);
    const byTrx = await request(app).get(`/api/admin/tiket?q=${t.kode}`).set(as(admin));
    expect(byTrx.body.data.items).toHaveLength(1);
    expect(byTrx.body.data.items[0]).toMatchObject({ kode_tiket: t.tiket.kode_tiket, status_penggunaan: 'CHECKED_IN', qr: null });
    expect(byTrx.body.data.items[0].pemesan).toHaveProperty('email', 'budi@example.com');
    const byKode = await request(app).get(`/api/admin/tiket?q=${t.tiket.kode_tiket}&status_penggunaan=CHECKED_IN`).set(as(admin));
    expect(byKode.body.data.items).toHaveLength(1);

    const detail = await request(app).get(`/api/admin/tiket/${t.tiket.kode_tiket}`).set(as(admin));
    expect(detail.body.data.riwayat_scan).toEqual([expect.objectContaining({ jenis: 'CHECK_IN', hasil: 'CHECK_IN' })]);

    const trx = await request(app).get(`/api/admin/pesanan?q=${t.kode}`).set(as(admin));
    expect(trx.body.data.items[0]).toMatchObject({ kode_pesanan: t.kode, status: 'DIBAYAR', pembayaran: { status: 'SUCCESS' } });
    const pending = await request(app).get('/api/admin/pesanan?status=MENUNGGU_PEMBAYARAN').set(as(admin));
    expect(pending.body.data.items.every((p: Json) => p.status === 'MENUNGGU_PEMBAYARAN')).toBe(true);
    expect((await request(app).get('/api/admin/tiket').set(as(budi))).status).toBe(403);
  });

  test('verifikasi manual & endpoint lama sudah dihapus', async () => {
    expect((await request(app).put('/api/admin/verifikasi-tiket/KH-1').set(as(admin))).status).toBe(404);
    expect((await request(app).put('/api/admin/tolak-tiket/KH-1').set(as(admin))).status).toBe(404);
    expect((await request(app).put('/api/tiket/scan/KH-1').set(as(admin))).status).toBe(404);
    expect((await request(app).post('/api/tiket/KH-1/konfirmasi-bayar').set(as(budi))).status).toBe(404);
  });
});

test('riwayat transaksi menyertakan pesanan sistem lama; data lama tidak dihapus', async () => {
  const res = await request(app).get('/api/pesanan/saya').set(as(budi));
  expect(res.body.data.some((p: Json) => p.sumber === 'lama' && p.kode_pesanan === 'KH-LAMA-UNPAID')).toBe(true);
  expect((await request(app).get('/api/pesanan/saya').set(as(ani))).body.data).toHaveLength(0);
});

test('kode tidak valid -> 400', async () => {
  expect((await request(app).get('/api/pesanan/abc;DROP').set(as(budi))).status).toBe(400);
  expect((await request(app).get('/api/tiket/abc;DROP').set(as(budi))).status).toBe(400);
});

test('helper jam buka hari ini dipakai test lain', () => {
  expect(jamBukaHariIni()).toBe(waktu.hariIniWib());
});

describe('1 akun = 1 tiket = 1 tanggal kunjungan (divalidasi server + UNIQUE database)', () => {
  let citra: string;
  let citraId: number;
  beforeAll(async () => {
    citraId = await createUser({ email: 'citra@example.com', nama: 'Citra' });
    citra = await login(app, 'citra@example.com');
  });
  const beliCitra = (overrides?: Json) =>
    request(app).post('/api/tiket/beli').set(as(citra)).send(pesanan({ nama_pengunjung: 'Citra Dewi', ...overrides }));
  const aktif = async (tanggal: string) =>
    (
      await query(
        "SELECT COUNT(*) n FROM pesanan WHERE user_id = ? AND tanggal_kunjungan = ? AND status IN ('MENUNGGU_PEMBAYARAN','GAGAL','DIBAYAR')",
        [citraId, tanggal],
      )
    )[0].n;

  test('pesanan kedua di tanggal yang sama ditolak (menunggu bayar & sudah dibayar); tanggal lain boleh', async () => {
    const tanggal = '2026-12-10';
    const pertama = await beliCitra({ tanggal_kunjungan: tanggal });
    expect(pertama.status).toBe(201);
    expect(pertama.body.data.jumlah_tiket).toBe(1);
    const kedua = await beliCitra({ tanggal_kunjungan: tanggal, kategori_pengunjung: 'Lokal' });
    expect(kedua.status).toBe(409);
    expect(kedua.body.error).toEqual({ code: 'PESANAN_MASIH_AKTIF', fields: { kode_pesanan: pertama.body.data.kode_pesanan } });

    // Setelah dibayar -> tetap tidak bisa membeli lagi untuk tanggal tsb.
    const kode = pertama.body.data.kode_pesanan;
    const b = (await bayar(citra, kode)).body.data;
    await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, b.total));
    const ketiga = await beliCitra({ tanggal_kunjungan: tanggal });
    expect(ketiga.status).toBe(409);
    expect(ketiga.body.error.code).toBe('TIKET_SUDAH_ADA');
    expect(await aktif(tanggal)).toBe(1);

    // Tanggal berbeda tetap bisa.
    expect((await beliCitra({ tanggal_kunjungan: '2026-12-11' })).status).toBe(201);
  });

  test('jumlah tiket selalu 1: field jumlah lebih dari 1 ditolak, total = harga 1 tiket', async () => {
    const res = await beliCitra({ tanggal_kunjungan: '2026-12-12', jumlah_tiket: 3 });
    expect(res.status).toBe(400);
    const ok = await beliCitra({ tanggal_kunjungan: '2026-12-12', kategori_pengunjung: 'Lokal' });
    expect(ok.body.data).toMatchObject({ jumlah_tiket: 1, total: 5000 });
  });

  test('10 request pembelian bersamaan untuk tanggal yang sama -> tepat satu pesanan', async () => {
    const tanggal = '2026-12-14';
    const hasil = await Promise.all(Array.from({ length: 10 }, () => beliCitra({ tanggal_kunjungan: tanggal })));
    expect(hasil.filter((r) => r.status === 201)).toHaveLength(1);
    expect(hasil.filter((r) => r.status === 409)).toHaveLength(9);
    expect(await aktif(tanggal)).toBe(1);
  });

  test('pembayaran gagal -> pesanan sama dibayar ulang (bukan pesanan kedua); kedaluwarsa / dibatalkan -> boleh pesan ulang', async () => {
    const tanggal = '2026-12-15';
    const kode = (await beliCitra({ tanggal_kunjungan: tanggal })).body.data.kode_pesanan;
    const b = (await bayar(citra, kode)).body.data;
    await kirimNotifikasi(app, notifikasi(b.pembayaran.invoice_number, b.total, 'FAILED'));
    expect((await status(citra, kode)).body.data.status).toBe('GAGAL');
    const ulang = await beliCitra({ tanggal_kunjungan: tanggal });
    expect(ulang.status).toBe(409);
    expect(ulang.body.error.fields.kode_pesanan).toBe(kode);
    expect((await bayar(citra, kode, 'bca_va')).status).toBe(200); // metode lain pada pesanan yang sama

    // Kedaluwarsa -> kunci dilepas, boleh pesan ulang.
    pada(SELASA, '10:11:00');
    expect((await status(citra, kode)).body.data.status).toBe('KEDALUWARSA');
    const baru = await beliCitra({ tanggal_kunjungan: tanggal });
    expect(baru.status).toBe(201);

    // Dibatalkan -> boleh pesan ulang.
    await request(app).post(`/api/pesanan/${baru.body.data.kode_pesanan}/batal`).set(as(citra));
    expect((await beliCitra({ tanggal_kunjungan: tanggal })).status).toBe(201);
    expect(await aktif(tanggal)).toBe(1);
  });

  test('pesanan kedaluwarsa yang dibayar terlambat dicocokkan ke gateway sebelum pesanan baru -> tidak ada tiket ganda', async () => {
    const tanggal = '2026-12-16';
    const kode = (await beliCitra({ tanggal_kunjungan: tanggal })).body.data.kode_pesanan;
    const b = (await bayar(citra, kode)).body.data;
    pada(SELASA, '10:11:00');
    expect((await status(citra, kode)).body.data.status).toBe('KEDALUWARSA');
    gateway.state.status[b.pembayaran.invoice_number] = { status: 'SUCCESS', amount: b.total };
    pada(SELASA, '10:11:30');
    const res = await beliCitra({ tanggal_kunjungan: tanggal });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TIKET_SUDAH_ADA');
    expect((await status(citra, kode)).body.data.status).toBe('DIBAYAR');
    const [{ n }] = await query('SELECT COUNT(*) n FROM tiket WHERE user_id = ? AND tanggal_kunjungan = ?', [citraId, tanggal]);
    expect(n).toBe(1);
  });
});

describe('akses Maps: hanya dengan tiket valid hari ini (diperiksa server)', () => {
  let dodi: string;
  let dodiId: number;
  const terdekat = (token?: string) => {
    const req = request(app).get('/api/tempat/terdekat?lat=-7.98&lng=112.63&radius=500');
    return token ? req.set(as(token)) : req;
  };
  const akses = async (token: string) => (await request(app).get('/api/tiket/cek-akses').set(as(token))).body.data;
  beforeAll(async () => {
    dodiId = await createUser({ email: 'dodi@example.com', nama: 'Dodi' });
    dodi = await login(app, 'dodi@example.com');
  });

  test('tanpa login 401; tanpa tiket 403 TIKET_DIPERLUKAN; belum dibayar / tanggal lain tetap ditolak', async () => {
    expect((await terdekat()).status).toBe(401);
    const tolak = await terdekat(dodi);
    expect(tolak.status).toBe(403);
    expect(tolak.body.error.code).toBe('TIKET_DIPERLUKAN');
    for (const [method, url] of [
      ['get', '/api/lokasi/cari?q=alun'],
      ['get', '/api/routing?titik=-7.97,112.63;-7.971,112.631'],
      ['post', '/api/ai/rekomendasi-terdekat'],
    ] as const) {
      expect((await request(app)[method](url).set(as(dodi))).status).toBe(403);
    }
    // Pesanan belum dibayar.
    await request(app).post('/api/tiket/beli').set(as(dodi)).send(pesanan({ nama_pengunjung: 'Dodi Pratama' }));
    expect((await terdekat(dodi)).status).toBe(403);
    // Tiket dibayar untuk tanggal lain (belum berlaku).
    await pesanLunas(app, dodi, pesanan({ nama_pengunjung: 'Dodi Pratama', tanggal_kunjungan: '2026-12-20' }));
    expect((await terdekat(dodi)).status).toBe(403);
    expect(await akses(dodi)).toMatchObject({ akses: false, tiket_berikutnya: { tanggal_kunjungan: '2026-12-20' } });
    // Katalog umum & riwayat tiket tidak dikunci.
    expect((await request(app).get('/api/tempat')).status).toBe(200);
    expect((await request(app).get('/api/tiket/saya').set(as(dodi))).status).toBe(200);
  });

  test('tiket dibayar hari ini -> boleh; tetap boleh setelah CHECKED_IN; besok EXPIRED -> ditolak; dibatalkan -> ditolak', async () => {
    const t = await pesanLunas(app, dodi, pesanan({ nama_pengunjung: 'Dodi Pratama' }));
    expect((await terdekat(dodi)).status).toBe(200);
    expect(await akses(dodi)).toMatchObject({ akses: true, kode_tiket: t.tiket.kode_tiket });

    await konfirmasi(t.tiket.qr); // check-in
    expect((await terdekat(dodi)).status).toBe(200);
    expect((await akses(dodi)).akses).toBe(true);

    pada('2026-12-02', '10:00:00'); // hari berikutnya -> EXPIRED
    expect((await terdekat(dodi)).status).toBe(403);
    expect((await akses(dodi)).akses).toBe(false);

    pada(SELASA, '10:00:00');
    await query("UPDATE tiket SET status_penggunaan = 'CANCELLED' WHERE user_id = ? AND tanggal_kunjungan = ?", [dodiId, SELASA]);
    expect((await terdekat(dodi)).status).toBe(403);
  });

  test('admin tidak dibatasi (pengelolaan katalog)', async () => {
    expect((await terdekat(admin)).status).toBe(200);
  });
});

describe('akses kunjungan (scan masuk) hanya di dalam jam kunjungan hari tersebut', () => {
  let eka: string;
  beforeAll(async () => {
    await createUser({ email: 'eka@example.com', nama: 'Eka' });
    eka = await login(app, 'eka@example.com');
  });

  test('weekday: sebelum 07.00 & setelah 19.30 ditolak (tercatat DITOLAK); 07.00–19.30 boleh; re-entry juga mengikuti jam', async () => {
    pada(SELASA, '10:00:00');
    const t = await pesanLunas(app, eka, pesanan({ nama_pengunjung: 'Eka Putri' }));
    pada(SELASA, '06:30:00');
    expect((await validasi(t.tiket.qr)).body.data).toMatchObject({ hasil: 'DI_LUAR_JAM_KUNJUNGAN', boleh_masuk: false });
    expect((await konfirmasi(t.tiket.qr)).body.data.hasil).toBe('DI_LUAR_JAM_KUNJUNGAN');
    pada(SELASA, '07:00:00');
    expect((await konfirmasi(t.tiket.qr)).body.data.hasil).toBe('CHECK_IN');
    pada(SELASA, '19:30:00');
    expect((await konfirmasi(t.tiket.qr)).body.data.hasil).toBe('RE_ENTRY_DIIZINKAN');
    pada(SELASA, '19:30:01');
    expect((await konfirmasi(t.tiket.qr)).body.data.hasil).toBe('DI_LUAR_JAM_KUNJUNGAN');
    const rows = await query(
      `SELECT s.jenis, s.hasil FROM tiket_scan s JOIN tiket t ON t.id = s.tiket_id WHERE t.kode_tiket = ? ORDER BY s.id`,
      [t.tiket.kode_tiket],
    );
    // Pemindaian yang ditolak tercatat (validasi & konfirmasi).
    expect(rows.map((r) => r.hasil)).toEqual(['DI_LUAR_JAM_KUNJUNGAN', 'DI_LUAR_JAM_KUNJUNGAN', 'CHECK_IN', 'RE_ENTRY_DIIZINKAN', 'DI_LUAR_JAM_KUNJUNGAN']);
  });

  test('weekend (Sabtu): masuk pukul 21.30 boleh, 22.00.01 ditolak', async () => {
    pada(SABTU, '08:00:00');
    const t = await pesanLunas(app, eka, pesanan({ nama_pengunjung: 'Eka Putri', tanggal_kunjungan: SABTU }));
    pada(SABTU, '21:30:00');
    expect((await konfirmasi(t.tiket.qr)).body.data.hasil).toBe('CHECK_IN');
    pada(SABTU, '22:00:01');
    expect((await validasi(t.tiket.qr)).body.data.hasil).toBe('DI_LUAR_JAM_KUNJUNGAN');
  });
});


describe('jenis pengguna LOKAL/TURIS dari kode negara nomor telepon (ditentukan server)', () => {
  test('kategori tiket mengikuti jenis pengguna; kategori yang dikirim aplikasi DIABAIKAN', async () => {
    pada(SELASA, '10:00:00');
    // Budi (+60, TURIS) mencoba mengirim kategori Lokal -> tetap harga Turis.
    const turis = await beli(budi, { tanggal_kunjungan: '2026-12-21', kategori_pengunjung: 'Lokal' });
    expect(turis.status).toBe(201);
    expect(turis.body.data).toMatchObject({ kategori_pengunjung: 'Turis', total: 15000 });
    // Lina (+62, LOKAL) mengirim Turis -> tetap Lokal.
    const lokal = await beli(lina, { tanggal_kunjungan: '2026-12-21', kategori_pengunjung: 'Turis' });
    expect(lokal.body.data).toMatchObject({ kategori_pengunjung: 'Lokal', total: 5000 });
    // Tanpa kategori sama sekali juga bisa (aplikasi baru tidak memilih).
    const { kategori_pengunjung: _abaikan, ...tanpa } = pesanan({ tanggal_kunjungan: '2026-12-22' });
    const res = await request(app).post('/api/tiket/beli').set(as(lina)).send(tanpa);
    expect(res.body.data.kategori_pengunjung).toBe('Lokal');
  });

  test('akun lama tanpa klasifikasi: nomor 08… -> LOKAL saat membeli; nomor tidak valid -> diminta melengkapi', async () => {
    pada(SELASA, '10:00:00');
    const lamaId = await createUser({ email: 'lama@example.com', nama: 'Akun Lama', telepon: '081299990000' });
    expect((await query('SELECT jenis_pengguna FROM users WHERE id = ?', [lamaId]))[0].jenis_pengguna).toBeNull();
    const lama = await login(app, 'lama@example.com');
    expect((await query('SELECT jenis_pengguna FROM users WHERE id = ?', [lamaId]))[0].jenis_pengguna).toBe('LOKAL');
    expect((await beli(lama, { tanggal_kunjungan: '2026-12-23' })).body.data.kategori_pengunjung).toBe('Lokal');

    await createUser({ email: 'rusak@example.com', nama: 'Nomor Rusak', telepon: '12345' });
    const rusak = await login(app, 'rusak@example.com');
    const res = await beli(rusak, { tanggal_kunjungan: '2026-12-23' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOMOR_TELEPON_DIPERLUKAN');
  });
});
