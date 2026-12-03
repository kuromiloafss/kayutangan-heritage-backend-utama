import { query } from '../config/db';
import type { ResultSetHeader, SqlValue } from '../config/db';
import * as telepon from '../utils/telepon';
import type { JenisPengguna } from '../utils/telepon';

export type Role = 'pengunjung' | 'admin';
export type StatusAkun = 'Aktif' | 'Nonaktif';

/** Data pengguna untuk autentikasi (tanpa kata sandi). Dipakai sebagai `req.user`. */
export interface AuthUser {
  id: number;
  nama_lengkap: string;
  email: string;
  nomor_telepon: string;
  role: Role;
  jenis_pengguna: JenisPengguna | null;
  status_akun: StatusAkun | null;
}

export interface LoginUser extends AuthUser {
  kata_sandi: string;
}

/** Kolom aman untuk dikirim ke client. */
export interface PublicUser {
  id: number;
  nama_lengkap: string;
  email: string;
  nomor_telepon: string;
  role: Role;
  jenis_pengguna: JenisPengguna | null;
  tanggal_lahir: string | null;
  domisili: string | null;
  foto_profil: string | null;
  status_akun: StatusAkun | null;
  created_at: Date;
}

export interface UserCreateInput {
  nama_lengkap: string;
  email: string;
  nomor_telepon: string;
  kata_sandi_hash: string;
  role?: Role;
}

/** Field yang boleh diubah lewat `update` (undefined = tidak diubah). */
export interface UserUpdateInput {
  nama_lengkap?: string;
  email?: string;
  nomor_telepon?: string;
  tanggal_lahir?: string | null;
  domisili?: string | null;
  role?: Role;
  status_akun?: StatusAkun;
}

export interface UserListFilter {
  q?: string;
  role?: Role;
  status_akun?: StatusAkun;
  page: number;
  limit: number;
}

// Kolom aman untuk dikirim ke client (tanpa kata_sandi).
const PUBLIC_COLUMNS =
  'id, nama_lengkap, email, nomor_telepon, role, jenis_pengguna, tanggal_lahir, domisili, foto_profil, status_akun, created_at';

async function findAuthById(id: number): Promise<AuthUser | null> {
  const rows = await query<AuthUser[]>(
    'SELECT id, nama_lengkap, email, nomor_telepon, role, jenis_pengguna, status_akun FROM users WHERE id = ?',
    [id],
  );
  return rows[0] || null;
}

/** Untuk login: termasuk hash kata sandi. */
async function findForLogin(identifier: string): Promise<LoginUser | null> {
  const byEmail = identifier.includes('@');
  // Nomor: dicari dalam bentuk E.164 & bentuk lama "08…" (akun lama Indonesia).
  const values = byEmail ? [identifier.toLowerCase()] : telepon.kandidatLogin(identifier);
  const rows = await query<LoginUser[]>(
    `SELECT id, nama_lengkap, email, nomor_telepon, role, jenis_pengguna, status_akun, kata_sandi
       FROM users WHERE ${byEmail ? 'LOWER(email) = ?' : `nomor_telepon IN (${values.map(() => '?').join(',')})`} LIMIT 2`,
    values,
  );
  // Nomor telepon tidak unik di schema: tolak login bila ambigu.
  return rows.length === 1 ? (rows[0] ?? null) : null;
}

async function findPasswordHash(id: number): Promise<string | null> {
  const rows = await query<{ kata_sandi: string }[]>('SELECT kata_sandi FROM users WHERE id = ?', [id]);
  return rows[0] ? rows[0].kata_sandi : null;
}

async function findPublicById(id: number): Promise<PublicUser | null> {
  const rows = await query<PublicUser[]>(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = ?`, [id]);
  return rows[0] || null;
}

async function emailExists(email: string, exceptId = 0): Promise<boolean> {
  const rows = await query<{ id: number }[]>('SELECT id FROM users WHERE LOWER(email) = ? AND id <> ? LIMIT 1', [
    email.toLowerCase(),
    exceptId,
  ]);
  return rows.length > 0;
}

async function create({ nama_lengkap, email, nomor_telepon, kata_sandi_hash, role = 'pengunjung' }: UserCreateInput): Promise<number> {
  // Jenis pengguna dihitung server dari kode negara nomor (bukan dari client).
  const result = await query<ResultSetHeader>(
    `INSERT INTO users (nama_lengkap, email, nomor_telepon, kata_sandi, role, jenis_pengguna)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [nama_lengkap, email, nomor_telepon, kata_sandi_hash, role, telepon.klasifikasiTersimpan(nomor_telepon)],
  );
  return result.insertId;
}

const UPDATABLE: readonly string[] = ['nama_lengkap', 'email', 'nomor_telepon', 'tanggal_lahir', 'domisili', 'role', 'status_akun'];

async function update(id: number, fields: UserUpdateInput): Promise<void> {
  const data: Record<string, SqlValue | undefined> = { ...fields };
  // Nomor berubah (sudah tervalidasi) -> klasifikasi ikut diperbarui server.
  if (data.nomor_telepon !== undefined) data.jenis_pengguna = telepon.klasifikasiTersimpan(data.nomor_telepon);
  const keys = Object.keys(data).filter((key) => [...UPDATABLE, 'jenis_pengguna'].includes(key) && data[key] !== undefined);
  if (keys.length === 0) return;
  const assignments = keys.map((key) => `${key} = ?`).join(', ');
  await query<ResultSetHeader>(`UPDATE users SET ${assignments} WHERE id = ?`, [...keys.map((key) => data[key] ?? null), id]);
}

/** Pastikan jenis pengguna terisi (akun lama yang belum terklasifikasi). */
async function pastikanJenisPengguna(
  user: Pick<AuthUser, 'id' | 'nomor_telepon' | 'jenis_pengguna'>,
): Promise<JenisPengguna | null> {
  if (user.jenis_pengguna) return user.jenis_pengguna;
  const jenis = telepon.klasifikasiTersimpan(user.nomor_telepon);
  if (jenis) await query<ResultSetHeader>('UPDATE users SET jenis_pengguna = ? WHERE id = ? AND jenis_pengguna IS NULL', [jenis, user.id]);
  return jenis;
}

async function updatePassword(id: number, hash: string): Promise<void> {
  await query<ResultSetHeader>('UPDATE users SET kata_sandi = ? WHERE id = ?', [hash, id]);
}

async function list({ q, role, status_akun, page, limit }: UserListFilter): Promise<{ items: PublicUser[]; total: number }> {
  const where: string[] = [];
  const params: string[] = [];
  if (q) {
    where.push('(nama_lengkap LIKE ? OR email LIKE ? OR nomor_telepon LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (role) {
    where.push('role = ?');
    params.push(role);
  }
  if (status_akun) {
    where.push('status_akun = ?');
    params.push(status_akun);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ total }] = await query<{ total: number }[]>(`SELECT COUNT(*) AS total FROM users ${clause}`, params);
  const offset = (page - 1) * limit;
  const items = await query<PublicUser[]>(
    `SELECT ${PUBLIC_COLUMNS} FROM users ${clause} ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  return { items, total };
}

/** Jumlah data terkait yang akan ikut terhapus (FK ON DELETE CASCADE). */
async function countRelations(id: number): Promise<{ tiket: number; ulasan: number }> {
  const [row] = await query<{ tiket: number; ulasan: number }[]>(
    `SELECT (SELECT COUNT(*) FROM tiket WHERE user_id = ?) AS tiket,
            (SELECT COUNT(*) FROM ulasan WHERE user_id = ?) AS ulasan`,
    [id, id],
  );
  return row;
}

async function remove(id: number): Promise<void> {
  await query<ResultSetHeader>('DELETE FROM users WHERE id = ?', [id]);
}

async function countAdmins(): Promise<number> {
  const [row] = await query<{ total: number }[]>("SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND status_akun = 'Aktif'");
  return row.total;
}

export { pastikanJenisPengguna, findAuthById, findForLogin, findPasswordHash, findPublicById, emailExists, create, update, updatePassword, list, countRelations, remove, countAdmins };
