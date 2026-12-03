// Dashboard & laporan pendapatan admin.
import type { RequestHandler } from 'express';
import { ok } from '../utils/response';
import { input } from '../middleware/validate';
import * as schemas from '../validators/schemas';
import * as laporanModel from '../models/laporanModel';
import * as pesananService from '../services/pesananService';
import * as waktu from '../utils/waktu';
import { labelMetode } from '../services/paymentGateway';

const DEFAULT_PERIODE_HARI = 30;

function periode({ dari, sampai }: { dari?: string; sampai?: string } = {}): { dari: string; sampai: string } {
  const akhir = sampai || waktu.hariIniWib();
  if (dari) return { dari, sampai: akhir };
  const start = new Date(`${akhir}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (DEFAULT_PERIODE_HARI - 1));
  return { dari: start.toISOString().slice(0, 10), sampai: akhir };
}

// GET /api/admin/dashboard/ringkasan?dari=&sampai=
export const ringkasan: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const p = periode(input(req, 'query', schemas.periodeQuery));
  const [pendapatan, totals, pendapatanHarian, kunjunganHarian, aktivitas] = await Promise.all([
    laporanModel.ringkasanPendapatan(p.dari, p.sampai),
    laporanModel.totals(),
    laporanModel.pendapatanHarian(p.dari, p.sampai),
    laporanModel.kunjunganHarian(p.dari, p.sampai),
    laporanModel.aktivitasTerbaru(10),
  ]);
  return ok(res, {
    periode: p,
    ...totals,
    ...pendapatan,
    pendapatan_harian: pendapatanHarian,
    kunjungan_harian: kunjunganHarian,
    aktivitas_terbaru: aktivitas,
  });
};

// GET /api/admin/pendapatan?dari=&sampai=
export const pendapatan: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const p = periode(input(req, 'query', schemas.periodeQuery));
  const [ringkasan, harian, transaksi] = await Promise.all([
    laporanModel.ringkasanPendapatan(p.dari, p.sampai),
    laporanModel.pendapatanHarian(p.dari, p.sampai),
    laporanModel.transaksi(p.dari, p.sampai),
  ]);
  const rows = transaksi.map((t) => ({
    ...t,
    // Tiket sistem lama dibayar via QRIS statis.
    metode_pembayaran: t.metode_pembayaran ? labelMetode(t.metode_pembayaran) : t.kode_pesanan ? null : 'QRIS',
  }));
  return ok(res, { periode: p, ringkasan, harian, transaksi: rows });
};
