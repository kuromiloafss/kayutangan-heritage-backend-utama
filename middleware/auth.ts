// Autentikasi JWT + otorisasi berbasis role.
// Identitas pengguna SELALU diambil dari token, bukan dari body/URL.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import AppError from '../utils/AppError';
import { verifyAccessToken } from '../services/tokenService';
import * as userModel from '../models/userModel';
import type { AuthUser, Role } from '../models/userModel';

function readBearerToken(req: Request): string | null {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  return scheme && scheme.toLowerCase() === 'bearer' && token ? token.trim() : null;
}

async function resolveUser(token: string): Promise<AuthUser> {
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (_) {
    throw AppError.unauthorized();
  }
  const userId = Number.parseInt(payload.sub ?? '', 10);
  if (!Number.isInteger(userId)) throw AppError.unauthorized();

  // Role & status dibaca ulang dari DB agar penonaktifan akun / perubahan
  // role langsung berlaku tanpa menunggu token kedaluwarsa.
  const user = await userModel.findAuthById(userId);
  if (!user) throw AppError.unauthorized();
  if (user.status_akun === 'Nonaktif') {
    throw AppError.forbidden('Akun Anda dinonaktifkan. Hubungi pengelola.');
  }
  return user;
}

/** Wajib login. */
async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = readBearerToken(req);
  if (!token) throw AppError.unauthorized('Silakan login terlebih dahulu.');
  req.user = await resolveUser(token);
  next();
}

/** Login opsional: req.user terisi bila token valid, tanpa menolak request. */
async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = readBearerToken(req);
  if (token) {
    try {
      req.user = await resolveUser(token);
    } catch (_) {
      req.user = undefined;
    }
  }
  next();
}

/** Wajib memiliki salah satu role. Dipasang setelah `authenticate`. */
function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw AppError.unauthorized();
    if (!roles.includes(req.user.role)) throw AppError.forbidden();
    next();
  };
}

/** Pengguna login pada route yang sudah melewati `authenticate`. */
function currentUser(req: Request): AuthUser {
  if (!req.user) throw AppError.unauthorized();
  return req.user;
}

export { authenticate, optionalAuth, requireRole, currentUser };
