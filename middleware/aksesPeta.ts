// Fitur Maps (pencarian lokasi, tempat terdekat, rute, rekomendasi terdekat)
// hanya untuk pengguna dengan tiket valid HARI INI (WIB): sudah dibayar,
// status ACTIVE atau CHECKED_IN (re-entry tetap boleh). Dipasang setelah
// `authenticate`; status tiket dibaca dari database, bukan dari client.
import type { NextFunction, Request, Response } from 'express';
import AppError from '../utils/AppError';
import * as waktu from '../utils/waktu';
import * as tiketModel from '../models/tiketModel';

async function requireAksesPeta(req: Request, _res: Response, next: NextFunction): Promise<void> {
  if (!req.user) throw AppError.unauthorized();
  if (req.user.role === 'admin') return next();
  const kode = await tiketModel.hasAccessToday(req.user.id, waktu.hariIniWib());
  if (!kode) {
    throw new AppError(403, 'TIKET_DIPERLUKAN', 'Fitur Maps memerlukan tiket yang sudah dibayar untuk hari ini. Beli tiket terlebih dahulu.');
  }
  return next();
}

export { requireAksesPeta };
