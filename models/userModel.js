const { query } = require('../config/db');
const telepon = require('../utils/telepon');

// Kolom aman untuk dikirim ke client (tanpa kata_sandi).
const PUBLIC_COLUMNS =
  'id, nama_lengkap, email, nomor_telepon, role, jenis_pengguna, tanggal_lahir, domisili, foto_profil, status_akun, created_at';

async function findAuthById(id) {
  const rows = await query(
    'SELECT id, nama_lengkap, email, nomor_telepon, role, jenis_pengguna, status_akun FROM users WHERE id = ?',
    [id],
  );
  return rows[0] || null;
}

/** Untuk login: termasuk hash kata sandi. */
async function findForLogin(identifier) {
  const byEmail = identifier.includes('@');
  // Nomor: dicari dalam bentuk E.164 & bentuk lama "08…" (akun lama Indonesia).
  const values = byEmail ? [identifier.toLowerCase()] : telepon.kandidatLogin(identifier);
  const rows = await query(
    `SELECT id, nama_lengkap, email, nomor_telepon, role, jenis_pengguna, status_akun, kata_sandi
       FROM users WHERE ${byEmail ? 'LOWER(email) = ?' : `nomor_telepon IN (${values.map(() => '?').join(',')})`} LIMIT 2`,
    values,
  );
  // Nomor telepon tidak unik di schema: tolak login bila ambigu.
  return rows.length === 1 ? rows[0] : null;
}

async function findPasswordHash(id) {
  const rows = await query('SELECT kata_sandi FROM users WHERE id = ?', [id]);
  return rows[0] ? rows[0].kata_sandi : null;
}

async function findPublicById(id) {
  const rows = await query(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = ?`, [id]);
  return rows[0] || null;
}

async function emailExists(email, exceptId = 0) {
  const rows = await query('SELECT id FROM users WHERE LOWER(email) = ? AND id <> ? LIMIT 1', [
    email.toLowerCase(),
    exceptId,
  ]);
  return rows.length > 0;
}

async function create({ nama_lengkap, email, nomor_telepon, kata_sandi_hash, role = 'pengunjung' }) {
  // Jenis pengguna dihitung server dari kode negara nomor (bukan dari client).
  const result = await query(
    `INSERT INTO users (nama_lengkap, email, nomor_telepon, kata_sandi, role, jenis_pengguna)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [nama_lengkap, email, nomor_telepon, kata_sandi_hash, role, telepon.klasifikasiTersimpan(nomor_telepon)],
  );
  return result.insertId;
}

const UPDATABLE = ['nama_lengkap', 'email', 'nomor_telepon', 'tanggal_lahir', 'domisili', 'role', 'status_akun'];

async function update(id, fields) {
  const data = { ...fields };
  // Nomor berubah (sudah tervalidasi) -> klasifikasi ikut diperbarui server.
  if (data.nomor_telepon !== undefined) data.jenis_pengguna = telepon.klasifikasiTersimpan(data.nomor_telepon);
  const keys = Object.keys(data).filter((key) => [...UPDATABLE, 'jenis_pengguna'].includes(key) && data[key] !== undefined);
  if (keys.length === 0) return;
  const assignments = keys.map((key) => `${key} = ?`).join(', ');
  await query(`UPDATE users SET ${assignments} WHERE id = ?`, [...keys.map((key) => data[key]), id]);
}

/**
 * Pastikan jenis pengguna terisi (akun lama yang belum terklasifikasi).
 * @returns {Promise<'LOKAL'|'TURIS'|null>}
 */
async function pastikanJenisPengguna(user) {
  if (user.jenis_pengguna) return user.jenis_pengguna;
  const jenis = telepon.klasifikasiTersimpan(user.nomor_telepon);
  if (jenis) await query('UPDATE users SET jenis_pengguna = ? WHERE id = ? AND jenis_pengguna IS NULL', [jenis, user.id]);
  return jenis;
}

async function updatePassword(id, hash) {
  await query('UPDATE users SET kata_sandi = ? WHERE id = ?', [hash, id]);
}

async function list({ q, role, status_akun, page, limit }) {
  const where = [];
  const params = [];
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
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM users ${clause}`, params);
  const offset = (page - 1) * limit;
  const items = await query(
    `SELECT ${PUBLIC_COLUMNS} FROM users ${clause} ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  return { items, total };
}

/** Jumlah data terkait yang akan ikut terhapus (FK ON DELETE CASCADE). */
async function countRelations(id) {
  const [row] = await query(
    `SELECT (SELECT COUNT(*) FROM tiket WHERE user_id = ?) AS tiket,
            (SELECT COUNT(*) FROM ulasan WHERE user_id = ?) AS ulasan`,
    [id, id],
  );
  return row;
}

async function remove(id) {
  await query('DELETE FROM users WHERE id = ?', [id]);
}

async function countAdmins() {
  const [row] = await query("SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND status_akun = 'Aktif'");
  return row.total;
}

module.exports = {
  pastikanJenisPengguna,
  findAuthById,
  findForLogin,
  findPasswordHash,
  findPublicById,
  emailExists,
  create,
  update,
  updatePassword,
  list,
  countRelations,
  remove,
  countAdmins,
};
