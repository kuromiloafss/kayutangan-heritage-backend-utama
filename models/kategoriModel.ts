import { query } from '../config/db';
import type { ResultSetHeader } from '../config/db';

export interface KategoriRow {
  id: number;
  nama_kategori: string;
  icon_kategori: string | null;
  deskripsi: string | null;
}

export interface KategoriListRow extends KategoriRow {
  jumlah_tempat: number;
}

export interface KategoriInput {
  nama_kategori: string;
  icon_kategori?: string | null;
  deskripsi?: string | null;
}

async function list({ includeNonaktif = false }: { includeNonaktif?: boolean } = {}): Promise<KategoriListRow[]> {
  const statusFilter = includeNonaktif ? '' : "AND t.status = 'Aktif'";
  return query<KategoriListRow[]>(
    `SELECT k.id, k.nama_kategori, k.icon_kategori, k.deskripsi,
            COUNT(t.id) AS jumlah_tempat
       FROM kategori_tempat k
       LEFT JOIN tempat_wisata t ON t.kategori_id = k.id ${statusFilter}
      GROUP BY k.id
      ORDER BY k.nama_kategori ASC`,
  );
}

async function findById(id: number): Promise<KategoriRow | null> {
  const rows = await query<KategoriRow[]>(
    'SELECT id, nama_kategori, icon_kategori, deskripsi FROM kategori_tempat WHERE id = ?',
    [id],
  );
  return rows[0] || null;
}

async function nameExists(nama: string, exceptId = 0): Promise<boolean> {
  const rows = await query<{ id: number }[]>(
    'SELECT id FROM kategori_tempat WHERE LOWER(nama_kategori) = LOWER(?) AND id <> ? LIMIT 1',
    [nama, exceptId],
  );
  return rows.length > 0;
}

async function create({ nama_kategori, icon_kategori = null, deskripsi = null }: KategoriInput): Promise<number> {
  const result = await query<ResultSetHeader>(
    'INSERT INTO kategori_tempat (nama_kategori, icon_kategori, deskripsi) VALUES (?, ?, ?)',
    [nama_kategori, icon_kategori ?? null, deskripsi ?? null],
  );
  return result.insertId;
}

async function update(id: number, { nama_kategori, icon_kategori = null, deskripsi = null }: KategoriInput): Promise<void> {
  await query<ResultSetHeader>('UPDATE kategori_tempat SET nama_kategori = ?, icon_kategori = ?, deskripsi = ? WHERE id = ?', [
    nama_kategori,
    icon_kategori ?? null,
    deskripsi ?? null,
    id,
  ]);
}

async function countUsage(id: number): Promise<{ tempat: number; rute: number }> {
  const [row] = await query<{ tempat: number; rute: number }[]>(
    `SELECT (SELECT COUNT(*) FROM tempat_wisata WHERE kategori_id = ?) AS tempat,
            (SELECT COUNT(*) FROM rute WHERE kategori_id = ?) AS rute`,
    [id, id],
  );
  return row;
}

async function remove(id: number): Promise<void> {
  await query<ResultSetHeader>('DELETE FROM kategori_tempat WHERE id = ?', [id]);
}

export { list, findById, nameExists, create, update, countUsage, remove };
