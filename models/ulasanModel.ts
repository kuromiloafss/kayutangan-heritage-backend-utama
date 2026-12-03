import { query, queryWith } from '../config/db';
import type { DbConnection, ResultSetHeader } from '../config/db';

export interface FotoUlasan {
  id: number;
  url_foto: string;
}

export interface UlasanRow {
  id: number;
  tempat_id: number | null;
  user_id: number | null;
  nama_pengguna: string | null;
  rating: number | null;
  komentar: string | null;
  created_at: Date;
  updated_at: Date | null;
}

export interface Ulasan extends UlasanRow {
  foto: FotoUlasan[];
}

export interface UlasanRingkasan {
  rating_rata: number | null;
  jumlah_ulasan: number;
}

const SELECT_ULASAN = `
  SELECT u.id, u.tempat_id, u.user_id, us.nama_lengkap AS nama_pengguna,
         u.rating, u.komentar, u.created_at, u.updated_at
    FROM ulasan u
    LEFT JOIN users us ON us.id = u.user_id`;

/** Menempelkan array `foto` ke setiap ulasan (satu query untuk semua). */
async function lampirkanFoto(rows: UlasanRow[]): Promise<Ulasan[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const foto = await query<(FotoUlasan & { ulasan_id: number })[]>(
    `SELECT id, ulasan_id, url_foto FROM foto_ulasan
      WHERE ulasan_id IN (${ids.map(() => '?').join(',')}) ORDER BY urutan ASC, id ASC`,
    ids,
  );
  return rows.map((row) =>
    Object.assign(row, {
      foto: foto.filter((f) => f.ulasan_id === row.id).map(({ id, url_foto }) => ({ id, url_foto })),
    }),
  );
}

async function listByTempat(tempatId: number, { limit = 50 }: { limit?: number } = {}): Promise<Ulasan[]> {
  const rows = await query<UlasanRow[]>(
    `${SELECT_ULASAN} WHERE u.tempat_id = ? ORDER BY u.created_at DESC, u.id DESC LIMIT ${Number(limit)}`,
    [tempatId],
  );
  return lampirkanFoto(rows);
}

async function ringkasan(tempatId: number): Promise<UlasanRingkasan> {
  const [row] = await query<UlasanRingkasan[]>(
    'SELECT ROUND(AVG(rating), 1) AS rating_rata, COUNT(*) AS jumlah_ulasan FROM ulasan WHERE tempat_id = ?',
    [tempatId],
  );
  return { rating_rata: row.rating_rata ?? null, jumlah_ulasan: row.jumlah_ulasan };
}

export interface UlasanInput {
  tempat_id: number;
  user_id: number;
  rating: number;
  komentar?: string | null;
}

async function create(connection: DbConnection, { tempat_id, user_id, rating, komentar }: UlasanInput): Promise<number> {
  const result = await queryWith<ResultSetHeader>(
    connection,
    'INSERT INTO ulasan (tempat_id, user_id, rating, komentar) VALUES (?, ?, ?, ?)',
    [tempat_id, user_id, rating, komentar ?? null],
  );
  return result.insertId;
}

async function update(
  connection: DbConnection,
  id: number,
  { rating, komentar }: { rating: number; komentar?: string | null },
): Promise<void> {
  await queryWith<ResultSetHeader>(connection, 'UPDATE ulasan SET rating = ?, komentar = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
    rating,
    komentar ?? null,
    id,
  ]);
}

async function remove(id: number): Promise<void> {
  await query<ResultSetHeader>('DELETE FROM ulasan WHERE id = ?', [id]);
}

async function addFoto(connection: DbConnection, ulasanId: number, urls: string[]): Promise<void> {
  const [row] = await queryWith<{ terakhir: number }[]>(
    connection,
    'SELECT COALESCE(MAX(urutan), 0) AS terakhir FROM foto_ulasan WHERE ulasan_id = ?',
    [ulasanId],
  );
  for (const [index, url] of urls.entries()) {
    await queryWith<ResultSetHeader>(connection, 'INSERT INTO foto_ulasan (ulasan_id, url_foto, urutan) VALUES (?, ?, ?)', [
      ulasanId,
      url,
      row.terakhir + index + 1,
    ]);
  }
}

async function listFoto(ulasanId: number): Promise<FotoUlasan[]> {
  return query<FotoUlasan[]>('SELECT id, url_foto FROM foto_ulasan WHERE ulasan_id = ? ORDER BY urutan ASC, id ASC', [ulasanId]);
}

async function removeFoto(connection: DbConnection, ulasanId: number, fotoIds: number[]): Promise<void> {
  if (fotoIds.length === 0) return;
  await queryWith<ResultSetHeader>(
    connection,
    `DELETE FROM foto_ulasan WHERE ulasan_id = ? AND id IN (${fotoIds.map(() => '?').join(',')})`,
    [ulasanId, ...fotoIds],
  );
}

async function findById(id: number): Promise<Ulasan | null> {
  const rows = await query<UlasanRow[]>(`${SELECT_ULASAN} WHERE u.id = ?`, [id]);
  if (!rows[0]) return null;
  return (await lampirkanFoto(rows))[0] ?? null;
}

export { listByTempat, ringkasan, create, update, remove, addFoto, listFoto, removeFoto, findById };
