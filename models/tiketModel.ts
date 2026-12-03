// Tiket yang sudah diterbitkan + riwayat scan.
// Tiket baru hanya dibuat oleh sistem setelah pembayaran DOKU terverifikasi
// (lihat pesananService.terapkanStatusPembayaran). Baris lama (sebelum
// migrasi 007) tetap ada sebagai riwayat; pesanan_id-nya NULL.
import { query, queryWith } from '../config/db';
import type { DbConnection, ResultSetHeader } from '../config/db';

export type KategoriPengunjung = 'Lokal' | 'Turis';
export type StatusPembayaranTiket = 'Menunggu' | 'Menunggu Verifikasi Admin' | 'Berhasil' | 'Batal';
export type StatusTiket = 'Belum Aktif' | 'Aktif' | 'Sudah Dipakai' | 'Kadaluarsa';
export type StatusPenggunaan = 'ACTIVE' | 'CHECKED_IN' | 'EXPIRED' | 'CANCELLED';
export type JenisScan = 'CHECK_IN' | 'RE_ENTRY' | 'DITOLAK';

/** Baris tiket lengkap (SELECT_TIKET). */
export interface TiketRow {
  id: number;
  user_id: number | null;
  pesanan_id: number | null;
  kode_tiket: string;
  nama_pengunjung: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  kategori_pengunjung: KategoriPengunjung;
  jumlah_tiket: number;
  total_harga: number;
  status_pembayaran: StatusPembayaranTiket | null;
  status_tiket: StatusTiket | null;
  status_penggunaan: StatusPenggunaan | null;
  check_in_pertama: Date | null;
  qr_token: string | null;
  created_at: Date;
  dipakai_pada: Date | null;
  catatan_admin: string | null;
  nama_pemesan: string | null;
  email_pemesan: string | null;
  kode_pesanan: string | null;
  dibayar_pada: Date | null;
  total_pesanan: number | null;
  metode_pembayaran: string | null;
  kanal_pembayaran: string | null;
}

export interface TiketBaru {
  user_id: number | null;
  pesanan_id: number;
  kode_tiket: string;
  nama_pengunjung: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  kategori_pengunjung: KategoriPengunjung;
  jumlah_tiket: number;
  total_harga: number;
  qr_token: string;
}

export interface TiketTerkunci {
  id: number;
  status_pembayaran: StatusPembayaranTiket | null;
  status_penggunaan: StatusPenggunaan | null;
  tanggal_kunjungan: string;
  check_in_pertama: Date | null;
}

export interface ScanInput {
  tiketId?: number | null;
  adminId?: number | null;
  jenis: JenisScan;
  hasil: string;
  tanggal: string;
  waktu: Date;
}

export interface ScanRow {
  id: number;
  jenis: JenisScan;
  hasil: string;
  tanggal_scan: string;
  dipindai_pada: Date;
  petugas: string | null;
}

export interface TiketAdminFilter {
  q?: string;
  status_penggunaan?: StatusPenggunaan;
  dari?: string;
  sampai?: string;
  page: number;
  limit: number;
}

const SELECT_TIKET = `
  SELECT t.id, t.user_id, t.pesanan_id, t.kode_tiket, t.nama_pengunjung, t.tanggal_kunjungan, t.waktu_kunjungan,
         t.kategori_pengunjung, t.jumlah_tiket, t.total_harga, t.status_pembayaran, t.status_tiket,
         t.status_penggunaan, t.check_in_pertama, t.qr_token, t.created_at, t.dipakai_pada, t.catatan_admin,
         u.nama_lengkap AS nama_pemesan, u.email AS email_pemesan,
         p.kode_pesanan, p.dibayar_pada, p.total AS total_pesanan,
         b.metode AS metode_pembayaran, b.kanal AS kanal_pembayaran
    FROM tiket t
    LEFT JOIN users u ON u.id = t.user_id
    LEFT JOIN pesanan p ON p.id = t.pesanan_id
    LEFT JOIN (
      -- Pembayaran SUCCESS terakhir per pesanan. Derived table, bukan subquery di ON
      -- (TiDB: "ON condition doesn't support subqueries yet").
      SELECT b2.pesanan_id, MAX(b2.id) AS id FROM pembayaran b2 WHERE b2.status = 'SUCCESS' GROUP BY b2.pesanan_id
    ) bt ON bt.pesanan_id = t.pesanan_id
    LEFT JOIN pembayaran b ON b.id = bt.id`;

/** Menerbitkan tiket untuk pesanan (dalam transaksi). UNIQUE(pesanan_id) mencegah tiket ganda. */
async function issue(conn: DbConnection, data: TiketBaru): Promise<number> {
  const result = await queryWith<ResultSetHeader>(
    conn,
    `INSERT INTO tiket (user_id, pesanan_id, kode_tiket, nama_pengunjung, tanggal_kunjungan, waktu_kunjungan,
                        kategori_pengunjung, jumlah_tiket, total_harga, status_pembayaran, status_tiket,
                        status_penggunaan, qr_token)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Berhasil', 'Aktif', 'ACTIVE', ?)`,
    [
      data.user_id,
      data.pesanan_id,
      data.kode_tiket,
      data.nama_pengunjung,
      data.tanggal_kunjungan,
      data.waktu_kunjungan,
      data.kategori_pengunjung,
      data.jumlah_tiket,
      data.total_harga,
      data.qr_token,
    ],
  );
  return result.insertId;
}

/**
 * Tiket milik pesanan, dibaca dengan locking read (FOR UPDATE) agar selalu
 * melihat data commit terbaru. Di TiDB snapshot transaksi diambil sejak awal,
 * sehingga SELECT biasa tidak melihat tiket yang baru diterbitkan webhook paralel.
 */
async function findByPesananId(conn: DbConnection, pesananId: number): Promise<{ id: number; kode_tiket: string } | null> {
  const rows = await queryWith<{ id: number; kode_tiket: string }[]>(conn, 'SELECT id, kode_tiket FROM tiket WHERE pesanan_id = ? FOR UPDATE', [
    pesananId,
  ]);
  return rows[0] || null;
}

async function findByKode(kode: string): Promise<TiketRow | null> {
  const rows = await query<TiketRow[]>(`${SELECT_TIKET} WHERE t.kode_tiket = ?`, [kode]);
  return rows[0] || null;
}

async function findByToken(token: string): Promise<TiketRow | null> {
  const rows = await query<TiketRow[]>(`${SELECT_TIKET} WHERE t.qr_token = ?`, [token]);
  return rows[0] || null;
}

async function listByUser(userId: number): Promise<TiketRow[]> {
  return query<TiketRow[]>(
    `${SELECT_TIKET} WHERE t.user_id = ? AND t.status_pembayaran = 'Berhasil'
      ORDER BY t.tanggal_kunjungan DESC, t.id DESC LIMIT 200`,
    [userId],
  );
}

/** Pesanan sistem lama yang belum pernah dibayar (riwayat transaksi lama). */
async function listLegacyUnpaidByUser(userId: number): Promise<TiketRow[]> {
  return query<TiketRow[]>(
    `${SELECT_TIKET} WHERE t.user_id = ? AND t.pesanan_id IS NULL AND t.status_pembayaran <> 'Berhasil'
      ORDER BY t.created_at DESC LIMIT 100`,
    [userId],
  );
}

/** Tiket lama yang dibayar tetapi belum punya QR token -> diberi token acak. */
async function setQrTokenIfMissing(id: number, token: string): Promise<boolean> {
  const result = await query<ResultSetHeader>('UPDATE tiket SET qr_token = ? WHERE id = ? AND qr_token IS NULL', [token, id]);
  return result.affectedRows === 1;
}

/**
 * Pemeliharaan status: tiket ACTIVE yang tanggal kunjungannya sudah lewat
 * (kalender WIB) -> EXPIRED; pesanan lama "Menunggu" yang lewat batas bayar -> Batal.
 */
async function expireOverdue(hariIni: string, batasBayarMenit: number): Promise<void> {
  await query<ResultSetHeader>(
    `UPDATE tiket SET status_penggunaan = 'EXPIRED', status_tiket = 'Kadaluarsa'
      WHERE status_penggunaan = 'ACTIVE' AND tanggal_kunjungan < ?`,
    [hariIni],
  );
  await query<ResultSetHeader>(
    `UPDATE tiket SET status_pembayaran = 'Batal'
      WHERE pesanan_id IS NULL AND status_pembayaran = 'Menunggu' AND created_at < (NOW() - INTERVAL ? MINUTE)`,
    [batasBayarMenit],
  );
}

/** Tiket sistem lama (tanpa pesanan) yang sudah dibayar & masih berlaku di tanggal tsb. */
async function hasPaidTicketOn(userId: number, tanggal: string): Promise<boolean> {
  const rows = await query<{ id: number }[]>(
    `SELECT id FROM tiket
      WHERE user_id = ? AND pesanan_id IS NULL AND status_pembayaran = 'Berhasil'
        AND COALESCE(status_penggunaan, 'ACTIVE') IN ('ACTIVE', 'CHECKED_IN') AND tanggal_kunjungan = ?
      LIMIT 1`,
    [userId, tanggal],
  );
  return rows.length > 0;
}

/** Tiket dibayar terdekat setelah hari ini (untuk info akses peta). */
async function nextValidTicket(
  userId: number,
  hariIni: string,
): Promise<{ kode_tiket: string; tanggal_kunjungan: string } | null> {
  const rows = await query<{ kode_tiket: string; tanggal_kunjungan: string }[]>(
    `SELECT kode_tiket, DATE_FORMAT(tanggal_kunjungan, '%Y-%m-%d') AS tanggal_kunjungan FROM tiket
      WHERE user_id = ? AND status_pembayaran = 'Berhasil'
        AND status_penggunaan = 'ACTIVE' AND tanggal_kunjungan > ?
      ORDER BY tanggal_kunjungan ASC LIMIT 1`,
    [userId, hariIni],
  );
  return rows[0] || null;
}

async function hasAccessToday(userId: number, hariIni: string): Promise<string | null> {
  const rows = await query<{ kode_tiket: string }[]>(
    `SELECT kode_tiket FROM tiket
      WHERE user_id = ? AND status_pembayaran = 'Berhasil'
        AND status_penggunaan IN ('ACTIVE', 'CHECKED_IN') AND tanggal_kunjungan = ?
      LIMIT 1`,
    [userId, hariIni],
  );
  return rows[0] ? rows[0].kode_tiket : null;
}

async function listAdmin({
  q,
  status_penggunaan,
  dari,
  sampai,
  page,
  limit,
}: TiketAdminFilter): Promise<{ items: TiketRow[]; total: number }> {
  const where: string[] = [];
  const params: string[] = [];
  if (status_penggunaan) {
    where.push('t.status_penggunaan = ?');
    params.push(status_penggunaan);
  }
  if (q) {
    where.push('(t.kode_tiket LIKE ? OR p.kode_pesanan LIKE ? OR t.nama_pengunjung LIKE ? OR u.nama_lengkap LIKE ? OR u.email LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (dari) {
    where.push('t.tanggal_kunjungan >= ?');
    params.push(dari);
  }
  if (sampai) {
    where.push('t.tanggal_kunjungan <= ?');
    params.push(sampai);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ total }] = await query<{ total: number }[]>(
    `SELECT COUNT(*) AS total FROM tiket t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN pesanan p ON p.id = t.pesanan_id ${clause}`,
    params,
  );
  const offset = (page - 1) * limit;
  const items = await query<TiketRow[]>(
    `${SELECT_TIKET} ${clause} ORDER BY t.created_at DESC, t.id DESC LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  return { items, total };
}

// ---------------- Scan ----------------

async function lockById(conn: DbConnection, id: number): Promise<TiketTerkunci | null> {
  const rows = await queryWith<TiketTerkunci[]>(
    conn,
    'SELECT id, status_pembayaran, status_penggunaan, tanggal_kunjungan, check_in_pertama FROM tiket WHERE id = ? FOR UPDATE',
    [id],
  );
  return rows[0] || null;
}

async function checkIn(conn: DbConnection, id: number, waktu: Date): Promise<void> {
  await queryWith<ResultSetHeader>(
    conn,
    `UPDATE tiket SET status_penggunaan = 'CHECKED_IN', status_tiket = 'Sudah Dipakai',
                      check_in_pertama = ?, dipakai_pada = ?
      WHERE id = ? AND status_penggunaan = 'ACTIVE'`,
    [waktu, waktu, id],
  );
}

async function catatScan(
  conn: DbConnection | null | undefined,
  { tiketId, adminId, jenis, hasil, tanggal, waktu }: ScanInput,
): Promise<void> {
  const sql = `INSERT INTO tiket_scan (tiket_id, admin_id, jenis, hasil, tanggal_scan, dipindai_pada) VALUES (?, ?, ?, ?, ?, ?)`;
  const params = [tiketId ?? null, adminId ?? null, jenis, hasil, tanggal, waktu];
  if (conn) await queryWith<ResultSetHeader>(conn, sql, params);
  else await query<ResultSetHeader>(sql, params);
}

async function riwayatScan(tiketId: number, { tanggal }: { tanggal?: string } = {}): Promise<ScanRow[]> {
  const params: (number | string)[] = [tiketId];
  let extra = '';
  if (tanggal) {
    extra = ' AND s.tanggal_scan = ?';
    params.push(tanggal);
  }
  return query<ScanRow[]>(
    `SELECT s.id, s.jenis, s.hasil, s.tanggal_scan, s.dipindai_pada, u.nama_lengkap AS petugas
       FROM tiket_scan s LEFT JOIN users u ON u.id = s.admin_id
      WHERE s.tiket_id = ?${extra}
      ORDER BY s.dipindai_pada DESC, s.id DESC LIMIT 100`,
    params,
  );
}

export { issue, findByPesananId, findByKode, findByToken, listByUser, listLegacyUnpaidByUser, setQrTokenIfMissing, expireOverdue, hasAccessToday, hasPaidTicketOn, nextValidTicket, listAdmin, lockById, checkIn, catatScan, riwayatScan };
