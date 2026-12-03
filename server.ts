// Entry point backend utama Kayutangan Heritage.
// Seluruh route, controller, dan konfigurasi ada di app.ts / routes / controllers.
import { env, validateEnv } from './config/env';

validateEnv();

import { createApp } from './app';
import { pool } from './config/db';
import { describeDbError } from './config/dbOptions';
import * as tiketService from './services/tiketService';
import * as aiClient from './services/aiClient';
import * as logger from './utils/logger';

const MAINTENANCE_INTERVAL_MS = 60 * 1000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Cek koneksi DB saat start, dengan retry + backoff untuk gangguan sesaat. */
async function connectDatabase(): Promise<void> {
  const { host, port, database, ssl, startupRetries } = env.db;
  // Hanya informasi non-rahasia (tanpa user/password).
  logger.info(`Menghubungkan ke database ${database} di ${host}:${port} (TLS ${ssl.enabled ? 'aktif' : 'nonaktif'})...`);
  if (env.isProduction && ['localhost', '127.0.0.1', '::1'].includes(host)) {
    logger.warn('DB_HOST mengarah ke localhost di production. Pastikan DB_HOST sudah diisi.');
  }
  const attempts = Math.max(1, startupRetries);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      logger.info(`Database ${database} terhubung.`);
      return;
    } catch (error) {
      logger.error(`Gagal terhubung ke database ${database} (percobaan ${attempt}/${attempts}): ${describeDbError(error)}`);
      if (attempt >= attempts) throw error;
      await sleep(Math.min(2000 * 2 ** (attempt - 1), 15000));
    }
  }
}

async function start(): Promise<void> {
  try {
    await connectDatabase();
  } catch {
    process.exit(1);
  }

  if (!aiClient.isConfigured()) {
    logger.warn('AI_SERVICE_URL / AI_SERVICE_KEY belum diisi: saran rute memakai fallback statis.');
  }

  const app = createApp();
  const server = app.listen(env.port, env.host, () => {
    logger.info(`Backend berjalan di http://${env.host}:${env.port} (${env.nodeEnv})`);
  });

  // Batalkan pesanan yang melewati batas bayar & tandai tiket kadaluarsa.
  const timer = setInterval(() => {
    tiketService
      .perbaruiStatusOtomatis()
      .catch((error: unknown) => logger.error('Pemeliharaan tiket gagal', error instanceof Error ? error.message : error));
  }, MAINTENANCE_INTERVAL_MS);
  timer.unref();

  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info(`${signal} diterima, menutup server...`);
    clearInterval(timer);
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void start();
