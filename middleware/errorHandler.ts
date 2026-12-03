import type { ErrorRequestHandler, Request, Response } from 'express';
import multer from 'multer';
import AppError from '../utils/AppError';
import { fail } from '../utils/response';
import * as logger from '../utils/logger';
import { env } from '../config/env';

function notFound(_req: Request, res: Response): void {
  fail(res, 404, 'NOT_FOUND', 'Endpoint tidak ditemukan.');
}

/** Ambil properti string dari error yang tipenya tidak diketahui. */
const prop = (err: unknown, key: 'type' | 'code'): string | undefined => {
  if (err === null || typeof err !== 'object' || !(key in err)) return undefined;
  const value: unknown = (err as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
};

const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  if (err instanceof AppError) {
    fail(res, err.status, err.code, err.message, err.fields);
    return;
  }

  if (err instanceof multer.MulterError) {
    const maxMb = Math.round(env.upload.maxBytes / (1024 * 1024));
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `Ukuran file melebihi batas ${maxMb} MB.`
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
          ? 'Jumlah foto melebihi batas.'
          : 'File yang diunggah tidak valid.';
    fail(res, 400, 'VALIDATION_ERROR', message, err.field ? { [err.field]: message } : undefined);
    return;
  }

  // Body JSON rusak / terlalu besar (dari express.json()).
  const type = prop(err, 'type');
  if (type === 'entity.parse.failed') {
    fail(res, 400, 'VALIDATION_ERROR', 'Format JSON tidak valid.');
    return;
  }
  if (type === 'entity.too.large') {
    fail(res, 413, 'VALIDATION_ERROR', 'Ukuran data terlalu besar.');
    return;
  }

  const code = prop(err, 'code');
  if (code === 'ER_DUP_ENTRY') {
    fail(res, 409, 'CONFLICT', 'Data sudah ada.');
    return;
  }
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW') {
    fail(res, 400, 'VALIDATION_ERROR', 'Data referensi tidak ditemukan.');
    return;
  }

  // Detail error hanya ke log server, tidak pernah ke client.
  logger.error(`${req.method} ${req.path} gagal`, err instanceof Error && err.stack ? err.stack : err);
  fail(res, 500, 'INTERNAL_ERROR', 'Terjadi kesalahan pada server.');
};

export { notFound, errorHandler };
