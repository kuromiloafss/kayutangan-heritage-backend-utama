// Menjalankan migrasi SQL di database/migrations secara berurutan.
// Migrasi yang sudah dijalankan dicatat di tabel `schema_migrations`.
//
//   npm run migrate                 -> database dari .env (DB_NAME)
//   npm run migrate -- --status
//   npm run migrate -- --baseline   (database baru/kosong: buat tabel awal dulu)
import fs from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import { env } from '../config/env';
import { PROJECT_ROOT } from '../utils/paths';

export interface MigrateOptions {
  database?: string;
  baseline?: boolean;
  createIfMissing?: boolean;
  log?: (message: string) => void;
}

const MIGRATIONS_DIR = path.join(PROJECT_ROOT, 'database', 'migrations');
const BASELINE_FILE = path.join(PROJECT_ROOT, 'database', 'schema.sql');

async function connect(database: string, { createIfMissing = false }: { createIfMissing?: boolean } = {}): Promise<Connection> {
  const base = {
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    multipleStatements: true,
  };
  if (createIfMissing) {
    const admin = await mysql.createConnection(base);
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${database.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`,
    );
    await admin.end();
  }
  return mysql.createConnection({ ...base, database });
}

async function listMigrationFiles(): Promise<string[]> {
  const files = await fs.readdir(MIGRATIONS_DIR);
  return files.filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
}

async function runMigrations({
  database = env.db.database,
  baseline = false,
  createIfMissing = false,
  log = console.log,
}: MigrateOptions = {}): Promise<string[]> {
  const connection = await connect(database, { createIfMissing });
  try {
    if (baseline) {
      await connection.query(await fs.readFile(BASELINE_FILE, 'utf8'));
      log('Baseline schema diterapkan.');
    }
    await connection.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         nama VARCHAR(255) NOT NULL PRIMARY KEY,
         dijalankan_pada TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    );
    const [rows] = await connection.query<RowDataPacket[]>('SELECT nama FROM schema_migrations');
    const applied = new Set<string>(rows.map((row) => String(row.nama)));
    const files = await listMigrationFiles();
    const pending = files.filter((file) => !applied.has(file));
    for (const file of pending) {
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      log(`Menjalankan ${file} ...`);
      // DDL MySQL/MariaDB tidak transactional; file ditulis idempoten (IF NOT EXISTS).
      await connection.query(sql);
      await connection.query('INSERT INTO schema_migrations (nama) VALUES (?)', [file]);
    }
    log(pending.length ? `${pending.length} migrasi selesai.` : 'Tidak ada migrasi baru.');
    return pending;
  } finally {
    await connection.end();
  }
}

async function status(): Promise<void> {
  const connection = await connect(env.db.database);
  try {
    const [exists] = await connection.query<RowDataPacket[]>("SHOW TABLES LIKE 'schema_migrations'");
    const applied = new Set<string>();
    if (exists.length) {
      const [rows] = await connection.query<RowDataPacket[]>('SELECT nama FROM schema_migrations');
      rows.forEach((row) => applied.add(String(row.nama)));
    }
    for (const file of await listMigrationFiles()) {
      console.log(`${applied.has(file) ? '[x]' : '[ ]'} ${file}`);
    }
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const task = args.includes('--status') ? status() : runMigrations({ baseline: args.includes('--baseline') });
  task.catch((error: unknown) => {
    const code = error !== null && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    console.error(`Migrasi gagal: ${code} ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}

export { runMigrations };
