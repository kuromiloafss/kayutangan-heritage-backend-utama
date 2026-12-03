// Endpoint pembelian & tiket untuk pengunjung (Flutter).
// Alur: pesanan -> pembayaran (Midtrans / DOKU) -> tiket terbit otomatis
// setelah pembayaran diverifikasi server (webhook / Check Status API gateway).
import type { RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok, created } from '../utils/response';
import { env } from '../config/env';
import * as waktu from '../utils/waktu';
import * as tiketModel from '../models/tiketModel';
import * as pesananModel from '../models/pesananModel';
import * as tiketService from '../services/tiketService';
import * as pesananService from '../services/pesananService';
import * as jadwalKunjungan from '../services/jadwalKunjunganService';
import * as paymentGateway from '../services/paymentGateway';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

// GET /api/tiket/harga — harga, jam kunjungan (WIB, jam server), metode bayar. Pembelian 24 jam.
export const harga: RequestHandler = async (_req, res) =>
  ok(res, {
    harga: tiketService.daftarHarga(),
    biaya_tambahan: env.tiket.biayaLayanan,
    batas_bayar_menit: env.tiket.batasBayarMenit,
    maks_tiket_per_pesanan: 1, // 1 pengguna = 1 tiket per tanggal kunjungan
    maks_hari_pemesanan: env.tiket.maksHariPemesanan,
    // Kompatibel dengan aplikasi lama (buka selalu true: pembelian 24 jam).
    jadwal_pembelian: jadwalKunjungan.info(),
    jadwal_kunjungan: {
      zona_waktu: 'Asia/Jakarta',
      senin_jumat: { ...jadwalKunjungan.JADWAL.weekday },
      sabtu_minggu: { ...jadwalKunjungan.JADWAL.weekend },
    },
    penyedia_pembayaran: paymentGateway.aktif().NAMA,
    pembayaran_tersedia: paymentGateway.aktif().isConfigured(),
    metode_pembayaran: paymentGateway.aktif().daftarMetode(),
  });

// POST /api/tiket/beli — membuat PESANAN (belum tiket). user_id dari token.
export const beliTiket: RequestHandler = async (req, res) => {
  const pesanan = await pesananService.buatPesanan(currentUser(req), input(req, 'body', schemas.beliTiket));
  return created(res, await pesananService.toDto(pesanan), {
    message: `Pesanan dibuat. Selesaikan pembayaran dalam ${env.tiket.batasBayarMenit} menit.`,
  });
};

// GET /api/pesanan/saya — riwayat transaksi (termasuk pesanan sistem lama).
export const pesananSaya: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const user = currentUser(req);
  const [rows, legacy] = await Promise.all([
    pesananModel.listByUser(user.id),
    tiketModel.listLegacyUnpaidByUser(user.id),
  ]);
  const dto = await pesananService.toDtoList(rows);
  const semua = [...dto, ...legacy.map(pesananService.legacyDto)].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  return ok(res, semua);
};

// GET /api/pesanan/:kode_pesanan — detail (konfirmasi sebelum bayar / bukti).
export const detailPesanan: RequestHandler = async (req, res) => {
  const pesanan = await pesananService.ambilPesananMilik(input(req, 'params', schemas.kodePesananParam).kode_pesanan, currentUser(req));
  return ok(res, await pesananService.toDto(pesanan));
};

// POST /api/pesanan/:kode_pesanan/bayar  body: { metode }
export const bayar: RequestHandler = async (req, res) => {
  const pesanan = await pesananService.mulaiBayar(
    input(req, 'params', schemas.kodePesananParam).kode_pesanan,
    currentUser(req),
    input(req, 'body', schemas.bayarPesanan).metode,
  );
  return ok(res, pesanan, { message: 'Lanjutkan pembayaran di halaman payment gateway.' });
};

// GET /api/pesanan/:kode_pesanan/status — status terverifikasi server.
export const statusPesanan: RequestHandler = async (req, res) => {
  const pesanan = await pesananService.sinkronStatus(input(req, 'params', schemas.kodePesananParam).kode_pesanan, currentUser(req));
  const dto = await pesananService.toDto(pesanan);
  let tiket: tiketService.TiketDto | null = null;
  if (pesanan.kode_tiket) {
    tiket = await tiketService.toDto(await tiketModel.findByKode(pesanan.kode_tiket), { includeQr: true });
  }
  return ok(res, { ...dto, tiket }, { message: dto.pesan_status });
};

// POST /api/pesanan/:kode_pesanan/batal
export const batal: RequestHandler = async (req, res) => {
  const pesanan = await pesananService.batalkan(input(req, 'params', schemas.kodePesananParam).kode_pesanan, currentUser(req));
  return ok(res, await pesananService.toDto(pesanan), { message: 'Pesanan dibatalkan.' });
};

// GET /api/tiket/saya — tiket terbit (aktif, digunakan, kedaluwarsa). QR hanya untuk tiket yang masih berlaku.
export const tiketSaya: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const items = await tiketModel.listByUser(currentUser(req).id);
  return ok(res, await Promise.all(items.map((item) => tiketService.toDto(item, { includeQr: true }))));
};

// GET /api/tiket/:kode_tiket
export const detail: RequestHandler = async (req, res) => {
  const user = currentUser(req);
  const tiket = await tiketService.ambilTiketMilik(input(req, 'params', schemas.kodeTiketParam).kode_tiket, user);
  // QR hanya untuk pemilik tiket; admin memvalidasi lewat scanner.
  const milik = tiket.user_id === user.id;
  return ok(res, await tiketService.toDto(tiket, { includePemesan: user.role === 'admin', includeQr: milik }));
};

// GET /api/tiket/cek-akses  dan  GET /api/tiket/cek-akses/:user_id (lama)
export const cekAksesPeta: RequestHandler = async (req, res) => {
  const user = currentUser(req);
  const requested = req.validated && req.validated.params ? input(req, 'params', schemas.userIdParam).user_id : user.id;
  if (requested !== user.id && user.role !== 'admin') {
    throw AppError.forbidden();
  }
  await tiketService.perbaruiStatusOtomatis();
  const hariIni = waktu.hariIniWib();
  const kode = await tiketModel.hasAccessToday(requested, hariIni);
  const akses = Boolean(kode);
  // Info tambahan untuk halaman "tiket diperlukan": tiket terdekat yang belum berlaku.
  const berikutnya = akses ? null : await tiketModel.nextValidTicket(requested, hariIni);
  let message = 'Akses peta tersedia.';
  if (!akses) {
    message = berikutnya
      ? `Tiketmu berlaku pada ${berikutnya.tanggal_kunjungan}. Maps dapat dibuka pada tanggal kunjungan.`
      : 'Anda belum memiliki tiket aktif untuk hari ini.';
  }
  return ok(
    res,
    { akses, kode_tiket: kode, tanggal_hari_ini: hariIni, tiket_berikutnya: berikutnya },
    { message, legacy: { akses } },
  );
};
