// CRUD admin untuk kategori dan tempat wisata (jadwal operasional + galeri foto).
import type { RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok, created } from '../utils/response';
import { withTransaction } from '../config/db';
import * as kategoriModel from '../models/kategoriModel';
import * as tempatModel from '../models/tempatModel';
import * as uploadService from '../services/uploadService';
import * as jadwalService from '../services/jadwalService';
import { input } from '../middleware/validate';
import * as schemas from '../validators/schemas';

async function pastikanKategori(kategoriId: number | null | undefined): Promise<void> {
  if (kategoriId && !(await kategoriModel.findById(kategoriId))) {
    throw AppError.badRequest('Kategori tidak ditemukan.', { kategori_id: 'Kategori tidak ditemukan.' });
  }
}

// ---------------- Kategori ----------------

export const listKategori: RequestHandler = async (_req, res) => ok(res, await kategoriModel.list({ includeNonaktif: true }));

export const createKategori: RequestHandler = async (req, res) => {
  const data = input(req, 'body', schemas.kategoriBody);
  if (await kategoriModel.nameExists(data.nama_kategori)) throw AppError.conflict('Nama kategori sudah ada.');
  const id = await kategoriModel.create(data);
  return created(res, await kategoriModel.findById(id), { message: 'Kategori berhasil ditambahkan.' });
};

export const updateKategori: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  const data = input(req, 'body', schemas.kategoriBody);
  if (!(await kategoriModel.findById(id))) throw AppError.notFound('Kategori tidak ditemukan.');
  if (await kategoriModel.nameExists(data.nama_kategori, id)) throw AppError.conflict('Nama kategori sudah ada.');
  await kategoriModel.update(id, data);
  return ok(res, await kategoriModel.findById(id), { message: 'Kategori berhasil diperbarui.' });
};

export const deleteKategori: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  if (!(await kategoriModel.findById(id))) throw AppError.notFound('Kategori tidak ditemukan.');
  const usage = await kategoriModel.countUsage(id);
  if (usage.tempat > 0) {
    throw AppError.conflict(`Kategori masih dipakai ${usage.tempat} tempat. Pindahkan dulu sebelum menghapus.`);
  }
  await kategoriModel.remove(id);
  return ok(res, null, { message: 'Kategori berhasil dihapus.' });
};

// ---------------- Tempat wisata ----------------

async function tempatLengkap(id: number) {
  const tempat = await tempatModel.findById(id, { includeNonaktif: true });
  if (!tempat) return null;
  const foto = await tempatModel.listFoto(id);
  return jadwalService.lampirkan(Object.assign(tempat, { foto }));
}

export const listTempat: RequestHandler = async (req, res) =>
  ok(res, await jadwalService.lampirkan(await tempatModel.list({ ...input(req, 'query', schemas.tempatQuery), includeNonaktif: true })));

export const getTempat: RequestHandler = async (req, res) => {
  const tempat = await tempatLengkap(input(req, 'params', schemas.id).id);
  if (!tempat) throw AppError.notFound('Tempat tidak ditemukan.');
  return ok(res, tempat);
};

export const createTempat: RequestHandler = async (req, res) => {
  const data = input(req, 'body', schemas.tempatBody);
  await pastikanKategori(data.kategori_id);
  const id = await withTransaction(async (connection) => {
    const newId = await tempatModel.create(data, connection);
    if (data.jadwal_operasional !== undefined) await jadwalService.simpan(connection, newId, data.jadwal_operasional);
    return newId;
  });
  return created(res, await tempatLengkap(id), { message: 'Tempat berhasil ditambahkan.' });
};

export const updateTempat: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  const data = input(req, 'body', schemas.tempatBody);
  if (!(await tempatModel.findById(id, { includeNonaktif: true }))) throw AppError.notFound('Tempat tidak ditemukan.');
  await pastikanKategori(data.kategori_id);
  await withTransaction(async (connection) => {
    await tempatModel.update(id, data, connection);
    // jadwal_operasional tidak dikirim = jadwal lama dipertahankan.
    if (data.jadwal_operasional !== undefined) await jadwalService.simpan(connection, id, data.jadwal_operasional);
  });
  return ok(res, await tempatLengkap(id), { message: 'Tempat berhasil diperbarui.' });
};

export const deleteTempat: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  if (!(await tempatModel.findById(id, { includeNonaktif: true }))) throw AppError.notFound('Tempat tidak ditemukan.');
  // FK ulasan ON DELETE CASCADE: jangan hapus diam-diam ulasan pengunjung.
  const jumlahUlasan = await tempatModel.countUlasan(id);
  if (jumlahUlasan > 0) {
    throw AppError.conflict(`Tempat memiliki ${jumlahUlasan} ulasan. Ubah status menjadi Nonaktif sebagai gantinya.`);
  }
  const foto = await tempatModel.listFoto(id);
  await tempatModel.remove(id);
  await Promise.all(foto.map((item) => uploadService.removeImage(item.url_foto)));
  return ok(res, null, { message: 'Tempat berhasil dihapus.' });
};

// POST /api/admin/tempat/:id/foto  (multipart, field "foto": satu atau beberapa file)
// Web mengunggah per file agar progress & error tiap file terlihat; aplikasi
// kamera admin (Flutter) mengirim satu file. Respons: foto pertama yang
// tersimpan + daftar lengkap di `data.items`.
export const uploadFotoTempat: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  if (!(await tempatModel.findById(id, { includeNonaktif: true }))) throw AppError.notFound('Tempat tidak ditemukan.');
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length === 0) throw AppError.badRequest('File gambar wajib diunggah.', { foto: 'File gambar wajib diunggah.' });
  if ((await tempatModel.countFoto(id)) + files.length > uploadService.MAX_FOTO_TEMPAT) {
    throw AppError.badRequest(`Maksimal ${uploadService.MAX_FOTO_TEMPAT} foto per tempat.`, { foto: 'Jumlah foto melebihi batas.' });
  }
  const urls = await uploadService.saveImages(files, 'tempat');
  const items: NonNullable<Awaited<ReturnType<typeof tempatModel.findFoto>>>[] = [];
  for (const url of urls) {
    const fotoId = await tempatModel.addFoto(id, url);
    const foto = await tempatModel.findFoto(fotoId);
    if (!foto) throw new Error('Foto yang baru disimpan tidak ditemukan.');
    items.push(foto);
  }
  const normal = items.map((f) => ({ id: f.id, tempat_id: f.tempat_id, url_foto: f.url_foto, urutan: f.urutan, is_utama: Boolean(f.is_utama) }));
  return created(res, { ...normal[0], items: normal }, {
    message: normal.length > 1 ? `${normal.length} foto berhasil diunggah.` : 'Foto berhasil diunggah.',
  });
};

// PUT /api/admin/tempat/:id/foto/urutan  { foto_ids: [...], foto_utama_id? }
export const aturUrutanFoto: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  const { foto_ids: fotoIds, foto_utama_id: fotoUtamaId } = input(req, 'body', schemas.urutanFotoBody);
  if (!(await tempatModel.findById(id, { includeNonaktif: true }))) throw AppError.notFound('Tempat tidak ditemukan.');
  const milik = new Set((await tempatModel.listFoto(id)).map((f) => f.id));
  if (fotoIds.length !== milik.size || fotoIds.some((fotoId) => !milik.has(fotoId))) {
    throw AppError.badRequest('Daftar foto harus berisi seluruh foto milik tempat ini.', { foto_ids: 'Daftar foto tidak sesuai.' });
  }
  await withTransaction((connection) => tempatModel.aturUrutanFoto(connection, id, fotoIds, fotoUtamaId));
  return ok(res, await tempatModel.listFoto(id), { message: 'Urutan foto disimpan.' });
};

// DELETE /api/admin/foto/:id
export const deleteFoto: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  const foto = await tempatModel.findFoto(id);
  if (!foto) throw AppError.notFound('Foto tidak ditemukan.');
  await tempatModel.removeFoto(id);
  await uploadService.removeImage(foto.url_foto);
  return ok(res, null, { message: 'Foto berhasil dihapus.' });
};
