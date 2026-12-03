// Gateway alternatif DOKU (PAYMENT_PROVIDER=doku): alur yang sama dengan
// Midtrans — transaksi Checkout bertanda tangan, webhook Signature, idempotensi.
import { resetDatabase, createUser, login, newApp, request, query, pool } from './helpers';
import type { Json } from './helpers';
import * as waktu from '../utils/waktu';
import { terakhir, startFakeDoku, kirimNotifikasi, notifikasi, as } from './ticketing';

const app = newApp();
let budi: string;
let doku: Awaited<ReturnType<typeof startFakeDoku>>;

beforeAll(async () => {
  await resetDatabase();
  await createUser({ email: 'budi@example.com', nama: 'Budi Santoso', telepon: '+60123456789' }); // TURIS
  budi = await login(app, 'budi@example.com');
  doku = await startFakeDoku();
  waktu.setNow(new Date('2026-12-01T10:00:00+07:00'));
});
afterAll(async () => {
  waktu.setNow(null);
  await doku.close();
  await pool.end();
});

test('DOKU: metode & transaksi Checkout bertanda tangan; webhook valid -> tiket sekali', async () => {
  const harga = await request(app).get('/api/tiket/harga');
  expect(harga.body.data).toMatchObject({ penyedia_pembayaran: 'DOKU', pembayaran_tersedia: true });
  expect(harga.body.data.metode_pembayaran.map((m: Json) => m.kode)).toContain('QRIS');

  const order = await request(app)
    .post('/api/tiket/beli')
    .set(as(budi))
    .send({ nama_pengunjung: 'Budi Santoso', tanggal_kunjungan: '2026-12-01', waktu_kunjungan: '09:30', kategori_pengunjung: 'Turis' });
  const kode = order.body.data.kode_pesanan;
  const bayar = await request(app).post(`/api/pesanan/${kode}/bayar`).set(as(budi)).send({ metode: 'QRIS' });
  expect(bayar.status).toBe(200);
  expect(bayar.body.data.pembayaran).toMatchObject({ provider: 'DOKU', metode_label: 'QRIS' });
  expect(bayar.body.data.pembayaran.payment_url).toMatch(/^https:\/\/sandbox\.doku\.com\//);
  const sent = terakhir(doku.state.requests).body;
  expect(sent.order).toMatchObject({ amount: 15000, invoice_number: `${kode}-P1` });
  expect(sent.payment.payment_method_types).toEqual(['QRIS']);
  expect(doku.state.signatureSalah).toBe(0);

  const invoice = bayar.body.data.pembayaran.invoice_number;
  expect((await kirimNotifikasi(app, notifikasi(invoice, 15000), { salah: true })).status).toBe(401);
  expect((await kirimNotifikasi(app, notifikasi(invoice, 15000), { requestId: 'doku-1' })).body.message).toBe('TIKET_TERBIT');
  expect((await kirimNotifikasi(app, notifikasi(invoice, 15000), { requestId: 'doku-1' })).body.message).toBe('DUPLIKAT');
  const [{ n }] = await query('SELECT COUNT(*) n FROM tiket');
  expect(n).toBe(1);
  const status = await request(app).get(`/api/pesanan/${kode}/status`).set(as(budi));
  expect(status.body.data).toMatchObject({ status: 'DIBAYAR', tiket: { status_penggunaan: 'ACTIVE' } });
});
