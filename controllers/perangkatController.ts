import type { RequestHandler } from 'express';
import { ok } from '../utils/response';
import * as perangkatModel from '../models/perangkatModel';
import { input } from '../middleware/validate';
import { currentUser } from '../middleware/auth';
import * as schemas from '../validators/schemas';

// POST /api/devices  body: { token, platform }
export const register: RequestHandler = async (req, res) => {
  const { token, platform } = input(req, 'body', schemas.perangkatBody);
  await perangkatModel.upsert(currentUser(req).id, token, platform);
  return ok(res, null, { message: 'Perangkat terdaftar untuk notifikasi.' });
};

// DELETE /api/devices/:token  (dipanggil saat logout)
export const unregister: RequestHandler = async (req, res) => {
  await perangkatModel.removeForUser(currentUser(req).id, input(req, 'params', schemas.perangkatParam).token);
  return ok(res, null, { message: 'Perangkat dihapus dari notifikasi.' });
};
