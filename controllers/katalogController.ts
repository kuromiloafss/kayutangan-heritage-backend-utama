// Endpoint publik katalog: kategori, tempat wisata (jadwal, galeri, terdekat),
// ulasan (dengan foto), dan pencarian lokasi.
import type { Request, RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok, created } from '../utils/response';
import { withTransaction } from '../config/db';
import { env } from '../config/env';
import * as kategoriModel from '../models/kategoriModel';
import * as tempatModel from '../models/tempatModel';
import * as ulasanModel from '../models/ulasanModel';
import * as jadwalService from '../services/jadwalService';
import * as uploadService from '../services/uploadService';
import * as geocodingService from '../services/geocodingService';
import { haversineMeter, formatJarak } from '../utils/geo';
import type { Ulasan } from '../models/ulasanModel';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

// GET /api/kategori
export const listKategori: RequestHandler = async (_req, res) => ok(res, await kategoriModel.list());

// GET /api/kategori/:id/tempat
export const listTempatByKategori: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  if (!(await kategoriModel.findById(id))) throw AppError.notFound('Kategori tidak ditemukan.');
  return ok(res, await jadwalService.lampirkan(await tempatModel.list({ kategori_id: id })));
};

// GET /api/tempat?kategori_id=&q=   (q mencari nama tempat & nama kategori)
export const listTempat: RequestHandler = async (req, res) =>
  ok(res, await jadwalService.lampirkan(await tempatModel.list(input(req, 'query', schemas.tempatQuery))));

// GET /api/tempat/terdekat?lat=&lng=&radius=&limit=&kategori_id=
// Koordinat hanya dipakai untuk menghitung jarak; tidak disimpan.
export const listTempatTerdekat: RequestHandler = async (req, res) => {
  const { lat, lng, radius, limit, kategori_id } = input(req, 'query', schemas.terdekatQuery);
  const maks = radius || env.rekomendasi.radiusDefault;
  const rows = (await tempatModel.listBerkoordinat({ kategori_id }))
    .map((t) => ({ ...t, jarak_meter: Math.round(haversineMeter(lat, lng, t.latitude, t.longitude)) }))
    .filter((t) => t.jarak_meter <= maks)
    .sort((a, b) => a.jarak_meter - b.jarak_meter)
    .slice(0, limit)
    .map((t) => ({ ...t, jarak_teks: formatJarak(t.jarak_meter) }));
  return ok(res, await jadwalService.lampirkan(rows), { message: `Tempat dalam radius ${formatJarak(maks)}.` });
};

// GET /api/tempat/:id   (+ galeri foto & jadwal)
export const getTempat: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  const tempat = await tempatModel.findById(id);
  if (!tempat) throw AppError.notFound('Tempat tidak ditemukan.');
  const foto = await tempatModel.listFoto(id);
  return ok(res, await jadwalService.lampirkan(Object.assign(tempat, { foto })));
};

// GET /api/tempat/:id/ulasan
export const listUlasan: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  if (!(await tempatModel.findById(id))) throw AppError.notFound('Tempat tidak ditemukan.');
  const [items, ringkasan] = await Promise.all([ulasanModel.listByTempat(id), ulasanModel.ringkasan(id)]);
  return ok(res, { ringkasan, items });
};

// POST /api/ulasan   JSON, atau multipart dengan field "foto" (maks 5 file).
// File divalidasi semua dulu; bila penyimpanan DB gagal, file dihapus lagi.
export const createUlasan: RequestHandler = async (req, res) => {
  const { tempat_id, rating, komentar } = input(req, 'body', schemas.ulasanBody);
  const user = currentUser(req);
  if (!(await tempatModel.findById(tempat_id))) throw AppError.notFound('Tempat tidak ditemukan.');
  const urls = await uploadService.saveImages(req.files, 'ulasan');
  let id: number;
  try {
    id = await withTransaction(async (connection) => {
      const newId = await ulasanModel.create(connection, { tempat_id, user_id: user.id, rating, komentar });
      await ulasanModel.addFoto(connection, newId, urls);
      return newId;
    });
  } catch (error) {
    await Promise.all(urls.map(uploadService.removeImage));
    throw error;
  }
  return created(res, await ulasanModel.findById(id), { message: 'Ulasan berhasil ditambahkan' });
};

/** Hanya pemilik ulasan (atau admin untuk hapus) yang boleh mengubah. */
async function ulasanMilik(req: Request, { bolehAdmin = false }: { bolehAdmin?: boolean } = {}): Promise<Ulasan> {
  const ulasan = await ulasanModel.findById(input(req, 'params', schemas.id).id);
  if (!ulasan) throw AppError.notFound('Ulasan tidak ditemukan.');
  const user = currentUser(req);
  const pemilik = ulasan.user_id === user.id;
  if (!pemilik && !(bolehAdmin && user.role === 'admin')) {
    throw AppError.forbidden('Anda hanya dapat mengubah ulasan milik sendiri.');
  }
  return ulasan;
}

// PUT /api/ulasan/:id   JSON atau multipart: rating, komentar, hapus_foto_ids, foto[]
export const updateUlasan: RequestHandler = async (req, res) => {
  const ulasan = await ulasanMilik(req);
  const { rating, komentar, hapus_foto_ids: hapus } = input(req, 'body', schemas.ulasanUpdate);
  const milik = new Set(ulasan.foto.map((f) => f.id));
  if (hapus.some((fotoId) => !milik.has(fotoId))) {
    throw AppError.badRequest('Foto yang akan dihapus bukan bagian dari ulasan ini.', { hapus_foto_ids: 'Foto tidak valid.' });
  }
  const sisa = ulasan.foto.length - hapus.length + (Array.isArray(req.files) ? req.files : []).length;
  if (sisa > uploadService.MAX_FOTO_ULASAN) {
    throw AppError.badRequest(`Maksimal ${uploadService.MAX_FOTO_ULASAN} foto per ulasan.`, { foto: 'Jumlah foto melebihi batas.' });
  }
  const urls = await uploadService.saveImages(req.files, 'ulasan');
  try {
    await withTransaction(async (connection) => {
      await ulasanModel.update(connection, ulasan.id, { rating, komentar });
      await ulasanModel.removeFoto(connection, ulasan.id, hapus);
      await ulasanModel.addFoto(connection, ulasan.id, urls);
    });
  } catch (error) {
    await Promise.all(urls.map(uploadService.removeImage));
    throw error;
  }
  // File lama baru dihapus setelah DB berhasil diperbarui.
  await Promise.all(ulasan.foto.filter((f) => hapus.includes(f.id)).map((f) => uploadService.removeImage(f.url_foto)));
  return ok(res, await ulasanModel.findById(ulasan.id), { message: 'Ulasan berhasil diperbarui.' });
};

// DELETE /api/ulasan/:id   (pemilik atau admin)
export const deleteUlasan: RequestHandler = async (req, res) => {
  const ulasan = await ulasanMilik(req, { bolehAdmin: true });
  await ulasanModel.remove(ulasan.id);
  await Promise.all(ulasan.foto.map((f) => uploadService.removeImage(f.url_foto)));
  return ok(res, null, { message: 'Ulasan berhasil dihapus.' });
};

// GET /api/lokasi/cari?q=   — lokasi umum (eksternal), dibedakan dari tempat resmi.
export const cariLokasi: RequestHandler = async (req, res) => {
  const hasil = await geocodingService.cari(input(req, 'query', schemas.cariLokasiQuery).q);
  return ok(res, hasil, {
    message: hasil.tersedia ? 'OK' : 'Pencarian lokasi umum belum dikonfigurasi (GEOAPIFY_API_KEY).',
  });
};
