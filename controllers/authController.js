const bcrypt = require('bcrypt');
const AppError = require('../utils/AppError');
const { ok, created } = require('../utils/response');
const userModel = require('../models/userModel');
const { signAccessToken, accessTokenTtlSeconds } = require('../services/tokenService');

const BCRYPT_ROUNDS = 12;
// Dipakai saat user tidak ditemukan agar waktu respons setara (anti user enumeration).
const DUMMY_HASH = bcrypt.hashSync('kayutangan-dummy-password', BCRYPT_ROUNDS);
const LOGIN_FAILED = 'Email/nomor telepon atau kata sandi salah.';

function toUserDto(user) {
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
exports.register = async (req, res) => {
  const { nama_lengkap, email, nomor_telepon, kata_sandi } = req.validated.body;
  if (await userModel.emailExists(email)) {
    throw AppError.conflict('Email sudah terdaftar!');
  }
  const hash = await bcrypt.hash(kata_sandi, BCRYPT_ROUNDS);
  // Role selalu pengunjung untuk registrasi publik.
  const id = await userModel.create({ nama_lengkap, email, nomor_telepon, kata_sandi_hash: hash });
  const user = await userModel.findAuthById(id);
  return created(res, toUserDto(user), { message: 'Registrasi berhasil! Silakan login.' });
};

// POST /api/auth/login  body: { identifier | email, kata_sandi }
exports.login = async (req, res) => {
  const { identifier, kata_sandi } = req.validated.body;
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
exports.me = async (req, res) => ok(res, toUserDto(req.user));

exports.toUserDto = toUserDto;
exports.BCRYPT_ROUNDS = BCRYPT_ROUNDS;
