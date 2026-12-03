import { query, queryWith } from '../config/db';
import type { DbConnection, QueryResult, ResultSetHeader, SqlParams } from '../config/db';

export type StatusAktif = 'Aktif' | 'Nonaktif';

export interface TempatRow {
  id: number;
  kategori_id: number | null;
  nama_kategori: string | null;
  icon_kategori: string | null;
  nama_tempat: string;
  deskripsi: string;
  jam_operasional: string | null;
  latitude: number | null;
  longitude: number | null;
  status: StatusAktif;
  created_at: Date;
  foto_utama: string | null;
  jumlah_foto: number;
  rating_rata: number | null;
  jumlah_ulasan: number;
}

/** Tempat yang pasti berkoordinat (hasil `listBerkoordinat`). */
export interface TempatBerkoordinat extends TempatRow {
  latitude: number;
  longitude: number;
}

export interface FotoTempatRow {
  id: number;
  url_foto: string;
  urutan: number;
  is_utama: number;
}

export interface FotoTempat extends Omit<FotoTempatRow, 'is_utama'> {
  is_utama: boolean;
}

export interface TempatInput {
  kategori_id?: number | null;
  nama_tempat: string;
  deskripsi: string;
  jam_operasional?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  status?: StatusAktif | null;
}

export interface TempatFilter {
  kategori_id?: number | null;
  q?: string | null;
  includeNonaktif?: boolean;
}

// Foto utama: yang ditandai admin; bila belum ada, foto dengan urutan pertama.
const SELECT_TEMPAT = `
  SELECT t.id, t.kategori_id, k.nama_kategori, k.icon_kategori, t.nama_tempat, t.deskripsi,
         t.jam_operasional, t.latitude, t.longitude, t.status, t.created_at,
         (SELECT f.url_foto FROM foto_tempat f WHERE f.tempat_id = t.id
           ORDER BY f.is_utama DESC, f.urutan ASC, f.id ASC LIMIT 1) AS foto_utama,
         (SELECT COUNT(*) FROM foto_tempat f WHERE f.tempat_id = t.id) AS jumlah_foto,
         (SELECT ROUND(AVG(u.rating), 1) FROM ulasan u WHERE u.tempat_id = t.id) AS rating_rata,
         (SELECT COUNT(*) FROM ulasan u WHERE u.tempat_id = t.id) AS jumlah_ulasan
    FROM tempat_wisata t
    LEFT JOIN kategori_tempat k ON k.id = t.kategori_id`;

/** Exec dengan pool (default) atau koneksi transaksi. */
async function exec<T extends QueryResult>(connection: DbConnection | undefined, sql: string, params: SqlParams): Promise<T> {
  if (!connection) return query<T>(sql, params);
  return queryWith<T>(connection, sql, params);
}

async function list({ kategori_id, q, includeNonaktif = false }: TempatFilter = {}): Promise<TempatRow[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!includeNonaktif) where.push("t.status = 'Aktif'");
  if (kategori_id) {
    where.push('t.kategori_id = ?');
    params.push(kategori_id);
  }
  if (q) {
    // Pencarian berdasarkan nama tempat ATAU nama kategori.
    where.push('(t.nama_tempat LIKE ? OR k.nama_kategori LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // Hasil yang namanya diawali kata kunci tampil lebih dulu.
  const order = q ? 'ORDER BY (t.nama_tempat LIKE ?) DESC, t.nama_tempat ASC' : 'ORDER BY t.nama_tempat ASC';
  if (q) params.push(`${q}%`);
  return query<TempatRow[]>(`${SELECT_TEMPAT} ${clause} ${order}`, params);
}

/** Tempat aktif berkoordinat (kandidat pencarian terdekat). */
async function listBerkoordinat({ kategori_id }: { kategori_id?: number | null } = {}): Promise<TempatBerkoordinat[]> {
  const params: number[] = [];
  let clause = "WHERE t.status = 'Aktif' AND t.latitude IS NOT NULL AND t.longitude IS NOT NULL";
  if (kategori_id) {
    clause += ' AND t.kategori_id = ?';
    params.push(kategori_id);
  }
  return query<TempatBerkoordinat[]>(`${SELECT_TEMPAT} ${clause}`, params);
}

async function findById(id: number, { includeNonaktif = false }: { includeNonaktif?: boolean } = {}): Promise<TempatRow | null> {
  const statusFilter = includeNonaktif ? '' : "AND t.status = 'Aktif'";
  const rows = await query<TempatRow[]>(`${SELECT_TEMPAT} WHERE t.id = ? ${statusFilter}`, [id]);
  return rows[0] || null;
}

async function listFoto(tempatId: number): Promise<FotoTempat[]> {
  const rows = await query<FotoTempatRow[]>(
    `SELECT id, url_foto, urutan, is_utama FROM foto_tempat
      WHERE tempat_id = ? ORDER BY is_utama DESC, urutan ASC, id ASC`,
    [tempatId],
  );
  return rows.map((row) => ({ ...row, is_utama: Boolean(row.is_utama) }));
}

async function listNamaAktif(limit = 15): Promise<string[]> {
  const rows = await query<{ nama_tempat: string }[]>(
    `SELECT nama_tempat FROM tempat_wisata WHERE status = 'Aktif' ORDER BY id ASC LIMIT ${Number(limit)}`,
  );
  return rows.map((row) => row.nama_tempat);
}

async function create(data: TempatInput, connection?: DbConnection): Promise<number> {
  const result = await exec<ResultSetHeader>(
    connection,
    `INSERT INTO tempat_wisata (kategori_id, nama_tempat, deskripsi, jam_operasional, latitude, longitude, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      data.kategori_id ?? null,
      data.nama_tempat,
      data.deskripsi,
      data.jam_operasional ?? null,
      data.latitude ?? null,
      data.longitude ?? null,
      data.status || 'Aktif',
    ],
  );
  return result.insertId;
}

async function update(id: number, data: TempatInput, connection?: DbConnection): Promise<void> {
  await exec<ResultSetHeader>(
    connection,
    `UPDATE tempat_wisata
        SET kategori_id = ?, nama_tempat = ?, deskripsi = ?, jam_operasional = ?,
            latitude = ?, longitude = ?, status = ?
      WHERE id = ?`,
    [
      data.kategori_id ?? null,
      data.nama_tempat,
      data.deskripsi,
      data.jam_operasional ?? null,
      data.latitude ?? null,
      data.longitude ?? null,
      data.status || 'Aktif',
      id,
    ],
  );
}

async function remove(id: number): Promise<void> {
  await query<ResultSetHeader>('DELETE FROM tempat_wisata WHERE id = ?', [id]);
}

/** Menambah foto di akhir galeri; foto pertama otomatis menjadi foto utama. */
async function addFoto(tempatId: number, url: string): Promise<number> {
  const [row] = await query<{ terakhir: number; jumlah: number }[]>(
    'SELECT COALESCE(MAX(urutan), 0) AS terakhir, COUNT(*) AS jumlah FROM foto_tempat WHERE tempat_id = ?',
    [tempatId],
  );
  const result = await query<ResultSetHeader>(
    'INSERT INTO foto_tempat (tempat_id, url_foto, urutan, is_utama) VALUES (?, ?, ?, ?)',
    [tempatId, url, row.terakhir + 1, row.jumlah === 0 ? 1 : 0],
  );
  return result.insertId;
}

async function countFoto(tempatId: number): Promise<number> {
  const [row] = await query<{ total: number }[]>('SELECT COUNT(*) AS total FROM foto_tempat WHERE tempat_id = ?', [tempatId]);
  return row.total;
}

async function findFoto(id: number): Promise<(FotoTempatRow & { tempat_id: number | null }) | null> {
  const rows = await query<(FotoTempatRow & { tempat_id: number | null })[]>('SELECT id, tempat_id, url_foto, urutan, is_utama FROM foto_tempat WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Menghapus foto; bila foto utama yang dihapus, foto berikutnya menjadi utama. */
async function removeFoto(id: number): Promise<void> {
  const foto = await findFoto(id);
  if (!foto) return;
  await query<ResultSetHeader>('DELETE FROM foto_tempat WHERE id = ?', [id]);
  if (foto.is_utama) {
    await query<ResultSetHeader>(
      `UPDATE foto_tempat SET is_utama = 1 WHERE tempat_id = ?
        ORDER BY urutan ASC, id ASC LIMIT 1`,
      [foto.tempat_id],
    );
  }
}

/** Mengatur ulang urutan galeri (+ foto utama) dalam satu transaksi. */
async function aturUrutanFoto(
  connection: DbConnection,
  tempatId: number,
  fotoIds: number[],
  fotoUtamaId?: number | null,
): Promise<void> {
  for (const [index, fotoId] of fotoIds.entries()) {
    await queryWith<ResultSetHeader>(connection, 'UPDATE foto_tempat SET urutan = ? WHERE id = ? AND tempat_id = ?', [index + 1, fotoId, tempatId]);
  }
  const utama = fotoUtamaId ?? fotoIds[0];
  await queryWith<ResultSetHeader>(connection, 'UPDATE foto_tempat SET is_utama = (id = ?) WHERE tempat_id = ?', [utama ?? null, tempatId]);
}

async function countUlasan(id: number): Promise<number> {
  const [row] = await query<{ total: number }[]>('SELECT COUNT(*) AS total FROM ulasan WHERE tempat_id = ?', [id]);
  return row.total;
}

export { list, listBerkoordinat, findById, listFoto, listNamaAktif, create, update, remove, addFoto, countFoto, findFoto, removeFoto, aturUrutanFoto, countUlasan };
