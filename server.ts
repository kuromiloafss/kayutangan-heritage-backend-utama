// Entry point backend utama Kayutangan Heritage.
// Seluruh route, controller, dan konfigurasi ada di app.ts / routes / controllers.
import { env, validateEnv } from './config/env';

validateEnv();

import { createApp } from './app';
import { pool, sqlErrorCode } from './config/db';
import * as tiketService from './services/tiketService';
import * as aiClient from './services/aiClient';
import * as logger from './utils/logger';

const MAINTENANCE_INTERVAL_MS = 60 * 1000;

async function start(): Promise<void> {
  try {
    await pool.query('SELECT 1');
    logger.info(`Database ${env.db.database} terhubung.`);
  } catch (error) {
    logger.error(`Gagal terhubung ke database ${env.db.database}: ${sqlErrorCode(error) || (error instanceof Error ? error.message : String(error))}`);
    process.exit(1);
  }

  if (!aiClient.isConfigured()) {
    logger.warn('AI_SERVICE_URL / AI_SERVICE_KEY belum diisi: saran rute memakai fallback statis.');
  }

  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info(`Backend berjalan di http://localhost:${env.port} (${env.nodeEnv})`);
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
