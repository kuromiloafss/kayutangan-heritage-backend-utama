// Opsi koneksi MySQL/TiDB bersama untuk pool aplikasi (config/db.ts),
// script migrasi, dan setup test. Modul ini TIDAK membuat koneksi apa pun.
//
// TiDB Cloud (Serverless/Starter & Dedicated) mewajibkan TLS. Tanpa opsi `ssl`,
// server menolak koneksi dengan error 1105 ("Connections using insecure
// transport are prohibited ...") yang oleh mysql2 dilaporkan sebagai
// ER_UNKNOWN_ERROR.
import fs from 'node:fs';
import type { ConnectionOptions, SslOptions } from 'mysql2/promise';
import { env } from './env';

/** Opsi TLS sesuai env.db.ssl; undefined = koneksi tanpa TLS (MySQL lokal). */
export function buildSslOptions(): SslOptions | undefined {
  const { ssl } = env.db;
  if (!ssl.enabled) return undefined;
  const options: SslOptions = {
    // TiDB Cloud mensyaratkan TLS 1.2 ke atas; sertifikat server selalu diverifikasi.
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
  };
  if (ssl.ca) {
    // DB_SSL_CA boleh berisi PEM langsung atau path file CA
    // (TiDB Serverless memakai CA publik sehingga biasanya tidak perlu;
    // TiDB Dedicated memakai CA khusus cluster yang diunduh dari console).
    options.ca = ssl.ca.includes('-----BEGIN') ? ssl.ca.replace(/\\n/g, '\n') : fs.readFileSync(ssl.ca, 'utf8');
  }
  return options;
}

/** Opsi dasar koneksi (tanpa database) yang dipakai semua koneksi ke server DB. */
export function baseConnectionOptions(): ConnectionOptions {
  return {
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    ssl: buildSslOptions(),
    connectTimeout: env.db.connectTimeoutMs,
  };
}

const PETUNJUK: Record<string, string> = {
  ER_UNKNOWN_ERROR:
    'Untuk TiDB Cloud: pastikan TLS aktif (DB_SSL), DB_USER memakai prefix cluster (mis. "xxxx.root"), dan DB_HOST/DB_PORT sesuai console.',
  ER_ACCESS_DENIED_ERROR: 'Periksa DB_USER / DB_PASSWORD (TiDB Serverless: user harus berprefix, mis. "xxxx.root").',
  ER_BAD_DB_ERROR: 'Database DB_NAME belum ada di server. Buat database / jalankan migrasi terlebih dahulu.',
  ENOTFOUND: 'DB_HOST tidak dapat di-resolve. Periksa hostname.',
  ECONNREFUSED: 'Server DB menolak koneksi. Periksa DB_HOST & DB_PORT (TiDB Cloud memakai port 4000).',
  ETIMEDOUT: 'Koneksi DB timeout. Periksa DB_HOST/DB_PORT dan IP access list di TiDB Cloud.',
  HANDSHAKE_SSL_ERROR: 'Handshake TLS gagal. Periksa DB_SSL_CA.',
};

/**
 * Deskripsi error database yang aman untuk log: code, errno, SQL state, dan
 * pesan server. Tidak pernah berisi password atau connection string.
 */
export function describeDbError(error: unknown): string {
  if (error === null || typeof error !== 'object') return String(error);
  const e = error as { code?: unknown; errno?: unknown; sqlState?: unknown; sqlMessage?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : undefined;
  const parts = [
    code && `code=${code}`,
    e.errno !== undefined && `errno=${String(e.errno)}`,
    typeof e.sqlState === 'string' && `sqlState=${e.sqlState}`,
  ].filter(Boolean);
  let message = typeof e.sqlMessage === 'string' ? e.sqlMessage : typeof e.message === 'string' ? e.message : '';
  // Jaga-jaga: jangan pernah meneruskan password ke log.
  if (env.db.password) message = message.split(env.db.password).join('***');
  const hint = code ? PETUNJUK[code] : undefined;
  return `${parts.join(' ')}${message ? ` message="${message}"` : ''}${hint ? ` | petunjuk: ${hint}` : ''}`;
}
