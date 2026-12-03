import bcrypt from 'bcrypt';
import type { RequestHandler } from 'express';
import AppError from '../utils/AppError';
import { ok, created } from '../utils/response';
import * as userModel from '../models/userModel';
import { signAccessToken, accessTokenTtlSeconds } from '../services/tokenService';
import type { AuthUser } from '../models/userModel';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

const BCRYPT_ROUNDS = 12;
// Dipakai saat user tidak ditemukan agar waktu respons setara (anti user enumeration).
const DUMMY_HASH = bcrypt.hashSync('kayutangan-dummy-password', BCRYPT_ROUNDS);
const LOGIN_FAILED = 'Email/nomor telepon atau kata sandi salah.';

function toUserDto(user: AuthUser) {
  return {
    id: user.id,
    nama_lengkap: user.nama_lengkap,
    email: user.email,
    nomor_telepon: user.nomor_telepon,
    role: user.role,
    // LOKAL / TURIS dari kode negara nomor telepon (bukan role akses).
    jenis_pengguna: user.jenis_pengguna ?? null,
  };
}

// POST /api/auth/register
export const register: RequestHandler = async (req, res) => {
  const { nama_lengkap, email, nomor_telepon, kata_sandi } = input(req, 'body', schemas.register);
  if (await userModel.emailExists(email)) {
    throw AppError.conflict('Email sudah terdaftar!');
  }
  const hash = await bcrypt.hash(kata_sandi, BCRYPT_ROUNDS);
  // Role selalu pengunjung untuk registrasi publik.
  const id = await userModel.create({ nama_lengkap, email, nomor_telepon, kata_sandi_hash: hash });
  const user = await userModel.findAuthById(id);
  if (!user) throw new Error('Akun yang baru dibuat tidak ditemukan.');
  return created(res, toUserDto(user), { message: 'Registrasi berhasil! Silakan login.' });
};

// POST /api/auth/login  body: { identifier | email, kata_sandi }
export const login: RequestHandler = async (req, res) => {
  const { identifier, kata_sandi } = input(req, 'body', schemas.login);
  const user = await userModel.findForLogin(identifier);
  const match = await bcrypt.compare(kata_sandi, user ? user.kata_sandi : DUMMY_HASH);
  if (!user || !match) throw AppError.unauthorized(LOGIN_FAILED);
  if (user.status_akun === 'Nonaktif') {
    throw AppError.forbidden('Akun Anda dinonaktifkan. Hubungi pengelola.');
  }
  // Akun lama yang belum terklasifikasi diklasifikasikan saat login.
  user.jenis_pengguna = await userModel.pastikanJenisPengguna(user);
  const token = signAccessToken(user);
  return ok(
    res,
    { token, token_type: 'Bearer', expires_in: accessTokenTtlSeconds(token), user: toUserDto(user) },
    { message: 'Login berhasil' },
  );
};

// GET /api/auth/me
export const me: RequestHandler = async (req, res) => ok(res, toUserDto(currentUser(req)));

export { toUserDto, BCRYPT_ROUNDS };
