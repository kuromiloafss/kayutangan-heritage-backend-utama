import bcrypt from 'bcrypt';
import type { RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok } from '../utils/response';
import * as userModel from '../models/userModel';
import { BCRYPT_ROUNDS } from './authController';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

// GET /api/users/me
export const getMe: RequestHandler = async (req, res) => {
  const profil = await userModel.findPublicById(currentUser(req).id);
  if (!profil) throw AppError.notFound('Pengguna tidak ditemukan.');
  return ok(res, profil);
};

// PUT /api/users/me  (role & status tidak bisa diubah sendiri)
export const updateMe: RequestHandler = async (req, res) => {
  const data = input(req, 'body', schemas.updateProfil);
  const user = currentUser(req);
  if (data.email && (await userModel.emailExists(data.email, user.id))) {
    throw AppError.conflict('Email sudah dipakai akun lain.');
  }
  await userModel.update(user.id, {
    nama_lengkap: data.nama_lengkap,
    email: data.email,
    nomor_telepon: data.nomor_telepon,
    tanggal_lahir: data.tanggal_lahir,
    domisili: data.domisili,
  });
  return ok(res, await userModel.findPublicById(user.id), { message: 'Profil berhasil diperbarui.' });
};

// PUT /api/users/me/kata-sandi
export const changePassword: RequestHandler = async (req, res) => {
  const { kata_sandi_lama, kata_sandi_baru } = input(req, 'body', schemas.gantiKataSandi);
  const user = currentUser(req);
  const hash = await userModel.findPasswordHash(user.id);
  if (!hash || !(await bcrypt.compare(kata_sandi_lama, hash))) {
    throw AppError.badRequest('Kata sandi lama salah.', { kata_sandi_lama: 'Kata sandi lama salah.' });
  }
  await userModel.updatePassword(user.id, await bcrypt.hash(kata_sandi_baru, BCRYPT_ROUNDS));
  return ok(res, null, { message: 'Kata sandi berhasil diubah.' });
};
