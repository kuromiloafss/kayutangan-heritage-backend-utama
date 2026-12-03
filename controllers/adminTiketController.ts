// Kelola tiket di dashboard web: daftar tiket, transaksi, detail, scanner QR,
// dan riwayat pemindaian. Tidak ada lagi verifikasi pembayaran manual —
// tiket terbit otomatis setelah pembayaran DOKU diverifikasi backend.
import type { RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok } from '../utils/response';
import * as tiketModel from '../models/tiketModel';
import * as pesananModel from '../models/pesananModel';
import * as tiketService from '../services/tiketService';
import * as pesananService from '../services/pesananService';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

const paging = (filters: { page: number; limit: number }, total: number) => ({
  page: filters.page,
  limit: filters.limit,
  total,
  total_pages: Math.ceil(total / filters.limit),
});

// GET /api/admin/tiket?q=&status_penggunaan=&dari=&sampai=&page=&limit=
export const list: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const filters = input(req, 'query', schemas.adminTiketQuery);
  const { items, total } = await tiketModel.listAdmin(filters);
  return ok(res, {
    items: await Promise.all(items.map((item) => tiketService.toDto(item, { includePemesan: true }))),
    pagination: paging(filters, total),
  });
};

// GET /api/admin/tiket/:kode_tiket — detail + seluruh riwayat scan.
export const detail: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const tiket = await tiketModel.findByKode(input(req, 'params', schemas.kodeTiketParam).kode_tiket);
  if (!tiket) throw AppError.notFound('Tiket tidak ditemukan.');
  const riwayat = await tiketModel.riwayatScan(tiket.id);
  return ok(res, {
    ...(await tiketService.toDto(tiket, { includePemesan: true })),
    riwayat_scan: riwayat.map(tiketService.scanDto),
  });
};

// GET /api/admin/pesanan?q=&status=&page=&limit= — transaksi & status pembayaran.
export const listPesanan: RequestHandler = async (req, res) => {
  await pesananService.perbaruiStatusOtomatis();
  const filters = input(req, 'query', schemas.adminPesananQuery);
  const { items, total } = await pesananModel.listAdmin(filters);
  const dto = await pesananService.toDtoList(items);
  return ok(res, {
    items: dto.map((d, i) => ({ ...d, email_pemesan: items[i]?.email_pemesan ?? null })),
    pagination: paging(filters, total),
  });
};

// POST /api/admin/tiket/scan/validasi  body: { qr } — pindai, tampilkan status (tanpa check-in).
export const validasiScan: RequestHandler = async (req, res) => {
  const data = await tiketService.validasiQr(input(req, 'body', schemas.scanQr).qr, currentUser(req));
  return ok(res, data, { message: data.label });
};

// POST /api/admin/tiket/scan/konfirmasi  body: { qr } — check-in pertama / re-entry.
export const konfirmasiScan: RequestHandler = async (req, res) => {
  const data = await tiketService.konfirmasiScan(input(req, 'body', schemas.scanQr).qr, currentUser(req));
  return ok(res, data, { message: data.label });
};
