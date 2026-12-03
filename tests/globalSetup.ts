// Membuat ulang database test terpisah (kayutangan_heritage_test) dari
// baseline schema + seluruh migrasi. Database utama tidak disentuh.
// setupEnv di-import PERTAMA agar nilai test berlaku sebelum config/env dimuat.
import './setupEnv';
import mysql from 'mysql2/promise';
import { env } from '../config/env';
import { baseConnectionOptions } from '../config/dbOptions';
import { runMigrations } from '../scripts/migrate';

export default async (): Promise<void> => {
  if (!/_test$/.test(env.db.database)) {
    throw new Error(`Menolak menjalankan test pada database non-test: ${env.db.database}`);
  }
  const connection = await mysql.createConnection(baseConnectionOptions());
  await connection.query(`DROP DATABASE IF EXISTS \`${env.db.database}\``);
  await connection.end();
  await runMigrations({ database: env.db.database, baseline: true, createIfMissing: true, log: () => {} });
};
