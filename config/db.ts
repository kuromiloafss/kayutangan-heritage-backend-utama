// Connection pool MySQL/MariaDB berbasis promise.
// Menggantikan koneksi tunggal berbasis callback sebelumnya (yang dibuat dua
// kali di server.js & config/db.js) agar query paralel aman dan bisa di-await.
import mysql from 'mysql2/promise';
import type { Pool, PoolConnection, ResultSetHeader } from 'mysql2/promise';
import { env } from './env';
import { baseConnectionOptions } from './dbOptions';

/** Nilai yang boleh dikirim sebagai parameter query (placeholder `?`). */
export type SqlValue = string | number | bigint | boolean | Date | Buffer | null;
export type SqlParams = readonly SqlValue[];

/** Baris hasil SELECT yang belum diberi tipe khusus. */
export type DbRow = Record<string, unknown>;

/** Bentuk hasil query: daftar baris (SELECT) atau header (INSERT/UPDATE/DELETE). */
export type QueryResult = readonly object[] | ResultSetHeader;

/** Koneksi di dalam transaksi (dipakai model yang butuh SELECT ... FOR UPDATE). */
export type DbConnection = PoolConnection;

export type { ResultSetHeader };

const pool: Pool = mysql.createPool({
  // host/port/user/password + TLS (wajib untuk TiDB Cloud) + connectTimeout.
  ...baseConnectionOptions(),
  database: env.db.database,
  connectionLimit: env.db.connectionLimit,
  waitForConnections: true,
  // Koneksi idle ditutup sebelum diputus sepihak oleh server/proxy
  // (TiDB Cloud memutus koneksi idle), keepalive TCP mencegah koneksi basi.
  maxIdle: env.db.connectionLimit,
  idleTimeout: 60000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  // DATE dikirim apa adanya (YYYY-MM-DD) agar tidak bergeser zona waktu.
  dateStrings: ['DATE'],
  // DECIMAL (total_harga, koordinat) dikirim sebagai number, bukan string.
  decimalNumbers: true,
});

/**
 * Menjalankan query dan mengembalikan baris hasil.
 * Tipe baris ditentukan pemanggil, mis. `query<UserRow[]>(...)` atau
 * `query<ResultSetHeader>('INSERT ...')`.
 */
async function query<T extends QueryResult = DbRow[]>(sql: string, params: SqlParams = []): Promise<T> {
  const [rows] = await pool.execute(sql, params as SqlValue[]);
  return rows as unknown as T;
}

/**
 * Query lewat koneksi transaksi (bentuk sama dengan `query`).
 * Hasil `[rows]` dari `connection.execute` diberi tipe oleh pemanggil.
 */
async function queryWith<T extends QueryResult = DbRow[]>(
  connection: DbConnection,
  sql: string,
  params: SqlParams = [],
): Promise<T> {
  const [rows] = await connection.execute(sql, params as SqlValue[]);
  return rows as unknown as T;
}

/** Menjalankan fungsi di dalam transaksi. */
async function withTransaction<T>(work: (connection: DbConnection) => Promise<T>): Promise<T> {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export { pool, query, queryWith, withTransaction };

/** Kode error MySQL (mis. 'ER_DUP_ENTRY') dari error yang tipenya tidak diketahui. */
export function sqlErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}
