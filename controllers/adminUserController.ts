// Kelola Pengguna (dashboard web) = kelola akun ADMIN. Akun pengunjung
// (pengguna mobile) tidak ditampilkan/diubah dari sini dan tetap tersimpan;
// filter dilakukan di server, bukan di frontend.
import bcrypt from 'bcrypt';
import type { RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok, created } from '../utils/response';
import * as userModel from '../models/userModel';
import { BCRYPT_ROUNDS } from './authController';
import type { PublicUser, Role, StatusAkun } from '../models/userModel';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

const ROLE_DIKELOLA: Role = 'admin';

/** Hanya akun admin yang bisa dilihat/diubah di sini; selain itu 404. */
async function ambilAdmin(id: number): Promise<PublicUser> {
  const target = await userModel.findPublicById(id);
  if (!target || target.role !== ROLE_DIKELOLA) throw AppError.notFound('Akun admin tidak ditemukan.');
  return target;
}

// GET /api/admin/users?q=&status_akun=&page=&limit=  (selalu role admin)
export const list: RequestHandler = async (req, res) => {
  const filters = { ...input(req, 'query', schemas.adminUserQuery), role: ROLE_DIKELOLA };
  const { items, total } = await userModel.list(filters);
  return ok(res, {
    items,
    pagination: { page: filters.page, limit: filters.limit, total, total_pages: Math.ceil(total / filters.limit) },
  });
};

// POST /api/admin/users
export const create: RequestHandler = async (req, res) => {
  const data = input(req, 'body', schemas.adminUserCreate);
  if (await userModel.emailExists(data.email)) throw AppError.conflict('Email sudah terdaftar!');
  const id = await userModel.create({
    nama_lengkap: data.nama_lengkap,
    email: data.email,
    nomor_telepon: data.nomor_telepon,
    kata_sandi_hash: await bcrypt.hash(data.kata_sandi, BCRYPT_ROUNDS),
    role: ROLE_DIKELOLA,
  });
  return created(res, await userModel.findPublicById(id), { message: 'Akun admin berhasil ditambahkan.' });
};

async function pastikanBukanAdminTerakhir(
  target: PublicUser,
  perubahan: { role?: Role; status_akun?: StatusAkun; hapus?: boolean },
): Promise<void> {
  const kehilanganAdmin =
    target.role === 'admin' &&
    target.status_akun === 'Aktif' &&
    (perubahan.role === 'pengunjung' || perubahan.status_akun === 'Nonaktif' || perubahan.hapus);
  if (kehilanganAdmin && (await userModel.countAdmins()) <= 1) {
    throw AppError.conflict('Tidak bisa mengubah admin aktif terakhir.');
  }
}

// PUT /api/admin/users/:id
export const update: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  const data = input(req, 'body', schemas.adminUserUpdate);
  const target = await ambilAdmin(id);
  if (id === currentUser(req).id && data.status_akun) {
    throw AppError.conflict('Anda tidak bisa mengubah status akun sendiri.');
  }
  await pastikanBukanAdminTerakhir(target, data);
  await userModel.update(id, data);
  return ok(res, await userModel.findPublicById(id), { message: 'Akun admin berhasil diperbarui.' });
};

// DELETE /api/admin/users/:id
// Hapus permanen hanya untuk akun tanpa riwayat. FK tiket/ulasan bersifat
// ON DELETE CASCADE sehingga menghapus akun beriwayat akan menghapus data
// transaksi; untuk akun seperti itu gunakan status Nonaktif.
export const remove: RequestHandler = async (req, res) => {
  const { id } = input(req, 'params', schemas.id);
  if (id === currentUser(req).id) throw AppError.conflict('Anda tidak bisa menghapus akun sendiri.');
  const target = await ambilAdmin(id);
  await pastikanBukanAdminTerakhir(target, { hapus: true });
  const relasi = await userModel.countRelations(id);
  if (relasi.tiket > 0 || relasi.ulasan > 0) {
    throw AppError.conflict(
      `Akun memiliki ${relasi.tiket} tiket dan ${relasi.ulasan} ulasan. Nonaktifkan akun sebagai gantinya.`,
    );
  }
  await userModel.remove(id);
  return ok(res, null, { message: 'Akun admin berhasil dihapus.' });
};
