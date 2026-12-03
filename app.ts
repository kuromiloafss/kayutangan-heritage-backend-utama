// Membuat instance Express tanpa listen agar bisa diuji dengan supertest.
import path from 'node:path';
import express from 'express';
import type { ErrorRequestHandler, Express, NextFunction, Request, Response } from 'express';
import type { CorsOptions } from 'cors';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env';
import { createLimiters } from './middleware/rateLimit';
import type { LimitConfig, LimiterName } from './middleware/rateLimit';
import { notFound, errorHandler } from './middleware/errorHandler';
import { UPLOAD_ROOT } from './services/uploadService';
import apiRoutes from './routes/apiRoutes';
import * as logger from './utils/logger';
import { fail } from './utils/response';

function corsOptions(): CorsOptions {
  return {
    origin(origin, callback) {
      // Tanpa Origin = aplikasi mobile / server-to-server (mis. route handler Next.js).
      if (!origin) return callback(null, true);
      if (env.corsOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  };
}

function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  // Path lengkap dicatat di awal (req.path berubah relatif saat masuk router).
  const fullPath = req.originalUrl.split('?')[0];
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    // Hanya method, path (tanpa query string), status, durasi.
    logger.info(`${req.method} ${fullPath} ${res.statusCode} ${ms.toFixed(0)}ms`);
  });
  next();
}

export interface CreateAppOptions {
  /** Override batas rate limit (dipakai di test). */
  rateLimits?: Partial<Record<LimiterName, LimitConfig>>;
}

function createApp({ rateLimits }: CreateAppOptions = {}): Express {
  const app = express();
  const limiters = createLimiters(rateLimits);

  app.disable('x-powered-by');
  if (env.trustProxy) app.set('trust proxy', 1);

  // Gambar upload dipakai lintas origin (web admin & aplikasi mobile).
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors(corsOptions()));
  app.use(requestLogger);
  app.use(
    express.json({
      limit: '100kb',
      // Body mentah dibutuhkan untuk memverifikasi Signature (Digest) webhook DOKU.
      verify: (req: Request, _res, buf) => {
        if (req.originalUrl.startsWith('/api/pembayaran/doku/')) req.rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(limiters.global);

  app.use(
    '/uploads',
    express.static(path.resolve(UPLOAD_ROOT), { dotfiles: 'deny', index: false, fallthrough: false, maxAge: '7d' }),
  );

  app.get('/health', (_req, res) => {
    res.json({ success: true, message: 'OK', data: { status: 'up' } });
  });
  app.use('/api', apiRoutes(limiters));

  app.use(notFound);
  // express.static melempar 404 (file tidak ada) / 403 (path traversal, dotfile).
  // Keduanya dibalas 404 agar struktur folder tidak bocor.
  const uploadNotFound: ErrorRequestHandler = (err: unknown, req, res, next) => {
    const status = err !== null && typeof err === 'object' && 'status' in err ? Number(err.status) : Number.NaN;
    if (status >= 400 && status < 500 && req.path.startsWith('/uploads')) {
      fail(res, 404, 'NOT_FOUND', 'File tidak ditemukan.');
      return;
    }
    next(err);
  };
  app.use(uploadNotFound);
  app.use(errorHandler);
  return app;
}

export { createApp };
