// Pesanan (order), item, percobaan pembayaran (Midtrans / DOKU), dan log webhook.
import { query, queryWith, sqlErrorCode } from '../config/db';
import type { DbConnection, ResultSetHeader } from '../config/db';
import type { KategoriPengunjung } from './tiketModel';

export type StatusPesanan = 'MENUNGGU_PEMBAYARAN' | 'DIBAYAR' | 'GAGAL' | 'DIBATALKAN' | 'KEDALUWARSA';
export type StatusPembayaran = 'PENDING' | 'SUCCESS' | 'FAILED' | 'EXPIRED' | 'CANCELLED';

/** Baris pesanan lengkap (SELECT_PESANAN). */
export interface PesananRow {
  id: number;
  kode_pesanan: string;
  user_id: number | null;
  nama_pemesan: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  subtotal: number;
  biaya_tambahan: number;
  total: number;
  status: StatusPesanan;
  kunci_harian: string | null;
  batas_bayar: Date;
  dibayar_pada: Date | null;
  created_at: Date;
  email_pemesan: string | null;
  telepon_pemesan: string | null;
  kode_tiket: string | null;
}

/** Baris tabel pesanan apa adanya (SELECT * ... FOR UPDATE). */
export interface PesananTerkunci {
  id: number;
  kode_pesanan: string;
  user_id: number | null;
  nama_pemesan: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  subtotal: number;
  biaya_tambahan: number;
  total: number;
  status: StatusPesanan;
  kunci_harian: string | null;
  batas_bayar: Date;
  dibayar_pada: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface PesananBaru {
  kode_pesanan: string;
  user_id: number;
  nama_pemesan: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  subtotal: number;
  biaya_tambahan: number;
  total: number;
  batas_bayar: Date;
}

export interface ItemBaru {
  kategori_pengunjung: KategoriPengunjung;
  jumlah: number;
  harga_satuan: number;
  subtotal: number;
}

export interface ItemRow extends ItemBaru {
  pesanan_id: number;
}

export interface PembayaranRow {
  id: number;
  pesanan_id: number;
  provider: string;
  invoice_number: string;
  metode: string;
  request_id: string;
  token_id: string | null;
  payment_url: string | null;
  /** JSON instruksi pembayaran (teks). */
  instruksi: string | null;
  jumlah: number;
  status: StatusPembayaran;
  kanal: string | null;
  referensi: string | null;
  kedaluwarsa_pada: Date;
  dibayar_pada: Date | null;
  dicek_pada: Date | null;
  created_at: Date;
}

export interface PembayaranBaru {
  pesanan_id: number;
  provider: string;
  invoice_number: string;
  metode: string;
  request_id: string;
  token_id: string | null;
  payment_url?: string | null;
  instruksi?: unknown;
  jumlah: number;
  kedaluwarsa_pada: Date;
}

export interface PembayaranUpdate {
  status: StatusPembayaran;
  kanal?: string | null;
  referensi?: string | null;
  dibayarPada?: Date | null;
}

export interface WebhookInput {
  provider?: string;
  requestId: string | null;
  requestIdDiterima: string | null;
  invoice: string | null;
  status: string | null;
  signatureValid: boolean;
  hasil: string;
  payload: string | null;
}

export interface PesananAdminFilter {
  q?: string;
  status?: StatusPesanan;
  page: number;
  limit: number;
}

const SELECT_PESANAN = `
  SELECT p.id, p.kode_pesanan, p.user_id, p.nama_pemesan, p.tanggal_kunjungan, p.waktu_kunjungan,
         p.subtotal, p.biaya_tambahan, p.total, p.status, p.kunci_harian, p.batas_bayar, p.dibayar_pada, p.created_at,
         u.email AS email_pemesan, u.nomor_telepon AS telepon_pemesan,
         t.kode_tiket
    FROM pesanan p
    LEFT JOIN users u ON u.id = p.user_id
    LEFT JOIN tiket t ON t.pesanan_id = p.id`;

/** Kunci unik "1 pengguna = 1 tiket per tanggal kunjungan" (lihat migrasi 008). */
const kunciHarian = (userId: number | null, tanggal: string): string => `${userId}:${tanggal}`;

async function create(conn: DbConnection, data: PesananBaru, items: ItemBaru[]): Promise<number> {
  const result = await queryWith<ResultSetHeader>(
    conn,
    `INSERT INTO pesanan (kode_pesanan, user_id, nama_pemesan, tanggal_kunjungan, waktu_kunjungan,
                          subtotal, biaya_tambahan, total, status, kunci_harian, batas_bayar)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'MENUNGGU_PEMBAYARAN', ?, ?)`,
    [
      data.kode_pesanan,
      data.user_id,
      data.nama_pemesan,
      data.tanggal_kunjungan,
      data.waktu_kunjungan,
      data.subtotal,
      data.biaya_tambahan,
      data.total,
      kunciHarian(data.user_id, data.tanggal_kunjungan),
      data.batas_bayar,
    ],
  );
  for (const item of items) {
    await queryWith<ResultSetHeader>(
      conn,
      `INSERT INTO pesanan_item (pesanan_id, kategori_pengunjung, jumlah, harga_satuan, subtotal) VALUES (?, ?, ?, ?, ?)`,
      [result.insertId, item.kategori_pengunjung, item.jumlah, item.harga_satuan, item.subtotal],
    );
  }
  return result.insertId;
}

async function findByKode(kode: string): Promise<PesananRow | null> {
  const rows = await query<PesananRow[]>(`${SELECT_PESANAN} WHERE p.kode_pesanan = ?`, [kode]);
  return rows[0] || null;
}

async function findById(id: number, conn?: DbConnection): Promise<PesananRow | null> {
  const sql = `${SELECT_PESANAN} WHERE p.id = ?`;
  if (conn) {
    const rows = await queryWith<PesananRow[]>(conn, sql, [id]);
    return rows[0] || null;
  }
  const rows = await query<PesananRow[]>(sql, [id]);
  return rows[0] || null;
}

/** Pesanan aktif (menunggu bayar / gagal tapi masih bisa dibayar / dibayar) milik pengguna di tanggal tsb. */
async function findAktifByUserTanggal(userId: number, tanggal: string): Promise<PesananRow | null> {
  const rows = await query<PesananRow[]>(`${SELECT_PESANAN} WHERE p.kunci_harian = ?`, [kunciHarian(userId, tanggal)]);
  return rows[0] || null;
}

/** Pesanan tidak aktif (kedaluwarsa/dibatalkan) yang masih mungkin dibayar terlambat di gateway. */
async function listBaruTidakAktif(userId: number, tanggal: string, sejak: Date): Promise<PesananRow[]> {
  return query<PesananRow[]>(
    `${SELECT_PESANAN} WHERE p.user_id = ? AND p.tanggal_kunjungan = ?
        AND p.status IN ('KEDALUWARSA','DIBATALKAN') AND p.batas_bayar >= ?
        AND EXISTS (SELECT 1 FROM pembayaran b WHERE b.pesanan_id = p.id)
      ORDER BY p.id DESC LIMIT 3`,
    [userId, tanggal, sejak],
  );
}

/**
 * Pasang kembali kunci harian (pesanan kedaluwarsa yang ternyata dibayar).
 * Mengembalikan false bila tanggal itu sudah dipakai pesanan aktif lain.
 */
async function pasangKunciHarian(
  conn: DbConnection,
  pesanan: { id: number; user_id: number | null; tanggal_kunjungan: string },
): Promise<boolean> {
  try {
    await queryWith<ResultSetHeader>(conn, 'UPDATE pesanan SET kunci_harian = ? WHERE id = ?', [
      kunciHarian(pesanan.user_id, tanggalStr(pesanan.tanggal_kunjungan)),
      pesanan.id,
    ]);
    return true;
  } catch (error) {
    if (sqlErrorCode(error) === 'ER_DUP_ENTRY') return false;
    throw error;
  }
}

const tanggalStr = (v: string): string => (typeof v === 'string' ? v.slice(0, 10) : v);

async function items(pesananIds: number[]): Promise<ItemRow[]> {
  if (pesananIds.length === 0) return [];
  return query<ItemRow[]>(
    `SELECT pesanan_id, kategori_pengunjung, jumlah, harga_satuan, subtotal
       FROM pesanan_item WHERE pesanan_id IN (${pesananIds.map(() => '?').join(',')}) ORDER BY id`,
    pesananIds,
  );
}

async function listByUser(userId: number): Promise<PesananRow[]> {
  return query<PesananRow[]>(`${SELECT_PESANAN} WHERE p.user_id = ? ORDER BY p.created_at DESC, p.id DESC LIMIT 200`, [userId]);
}

async function listAdmin({ q, status, page, limit }: PesananAdminFilter): Promise<{ items: PesananRow[]; total: number }> {
  const where: string[] = [];
  const params: string[] = [];
  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (q) {
    where.push('(p.kode_pesanan LIKE ? OR t.kode_tiket LIKE ? OR p.nama_pemesan LIKE ? OR u.email LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ total }] = await query<{ total: number }[]>(
    `SELECT COUNT(*) AS total FROM pesanan p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN tiket t ON t.pesanan_id = p.id ${clause}`,
    params,
  );
  const offset = (page - 1) * limit;
  const rows = await query<PesananRow[]>(`${SELECT_PESANAN} ${clause} ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit} OFFSET ${offset}`, params);
  return { items: rows, total };
}

/** Pesanan yang lewat batas bayar tanpa pembayaran sukses -> KEDALUWARSA. */
async function expireOverdue(sekarang: Date): Promise<void> {
  await query<ResultSetHeader>(
    `UPDATE pembayaran b JOIN pesanan p ON p.id = b.pesanan_id
        SET b.status = 'EXPIRED'
      WHERE b.status = 'PENDING' AND (b.kedaluwarsa_pada < ? OR (p.status IN ('MENUNGGU_PEMBAYARAN','GAGAL') AND p.batas_bayar < ?))`,
    [sekarang, sekarang],
  );
  await query<ResultSetHeader>(
    `UPDATE pesanan SET status = 'KEDALUWARSA', kunci_harian = NULL
      WHERE status IN ('MENUNGGU_PEMBAYARAN','GAGAL') AND batas_bayar < ?`,
    [sekarang],
  );
}

async function cancel(id: number, userId: number): Promise<boolean> {
  const result = await query<ResultSetHeader>(
    `UPDATE pesanan SET status = 'DIBATALKAN', kunci_harian = NULL
      WHERE id = ? AND user_id = ? AND status IN ('MENUNGGU_PEMBAYARAN','GAGAL')`,
    [id, userId],
  );
  if (result.affectedRows === 1) {
    await query<ResultSetHeader>(`UPDATE pembayaran SET status = 'CANCELLED' WHERE pesanan_id = ? AND status = 'PENDING'`, [id]);
  }
  return result.affectedRows === 1;
}

async function lockById(conn: DbConnection, id: number): Promise<PesananTerkunci | null> {
  const rows = await queryWith<PesananTerkunci[]>(conn, 'SELECT * FROM pesanan WHERE id = ? FOR UPDATE', [id]);
  return rows[0] || null;
}

async function setStatus(
  conn: DbConnection,
  id: number,
  status: StatusPesanan,
  { dibayarPada }: { dibayarPada?: Date | null } = {},
): Promise<void> {
  // Pesanan yang tidak aktif lagi melepas kunci harian (boleh pesan ulang).
  const lepas = ['KEDALUWARSA', 'DIBATALKAN'].includes(status);
  await queryWith<ResultSetHeader>(
    conn,
    `UPDATE pesanan SET status = ?, dibayar_pada = COALESCE(?, dibayar_pada)${lepas ? ', kunci_harian = NULL' : ''} WHERE id = ?`,
    [status, dibayarPada ?? null, id],
  );
}

// ---------------- Pembayaran ----------------

const SELECT_PEMBAYARAN = `SELECT id, pesanan_id, provider, invoice_number, metode, request_id, token_id, payment_url, instruksi,
         jumlah, status, kanal, referensi, kedaluwarsa_pada, dibayar_pada, dicek_pada, created_at
    FROM pembayaran`;

async function countPembayaran(pesananId: number): Promise<number> {
  const [{ n }] = await query<{ n: number }[]>('SELECT COUNT(*) AS n FROM pembayaran WHERE pesanan_id = ?', [pesananId]);
  return n;
}

async function createPembayaran(data: PembayaranBaru): Promise<number> {
  const result = await query<ResultSetHeader>(
    `INSERT INTO pembayaran (pesanan_id, provider, invoice_number, metode, request_id, token_id, payment_url, instruksi, jumlah, status, kedaluwarsa_pada)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
    [
      data.pesanan_id,
      data.provider,
      data.invoice_number,
      data.metode,
      data.request_id,
      data.token_id,
      data.payment_url ?? null,
      data.instruksi ? JSON.stringify(data.instruksi) : null,
      data.jumlah,
      data.kedaluwarsa_pada,
    ],
  );
  return result.insertId;
}

/** Percobaan pembayaran lain yang masih PENDING dibatalkan (diganti metode baru). */
async function cancelPendingPembayaran(pesananId: number, kecualiId: number): Promise<PembayaranRow[]> {
  const batal = await query<PembayaranRow[]>(`${SELECT_PEMBAYARAN} WHERE pesanan_id = ? AND status = 'PENDING' AND id <> ?`, [pesananId, kecualiId]);
  await query<ResultSetHeader>(`UPDATE pembayaran SET status = 'CANCELLED' WHERE pesanan_id = ? AND status = 'PENDING' AND id <> ?`, [
    pesananId,
    kecualiId,
  ]);
  return batal;
}

async function pembayaranTerakhir(pesananIds: number[]): Promise<PembayaranRow[]> {
  if (pesananIds.length === 0) return [];
  return query<PembayaranRow[]>(
    `${SELECT_PEMBAYARAN} WHERE id IN (
        SELECT MAX(id) FROM pembayaran WHERE pesanan_id IN (${pesananIds.map(() => '?').join(',')}) GROUP BY pesanan_id)`,
    pesananIds,
  );
}

/** Pembayaran yang menentukan tampilan: yang SUCCESS bila ada, selain itu yang terbaru. */
async function pembayaranUtama(pesananId: number): Promise<PembayaranRow | null> {
  const rows = await query<PembayaranRow[]>(
    `${SELECT_PEMBAYARAN} WHERE pesanan_id = ? ORDER BY (status = 'SUCCESS') DESC, id DESC LIMIT 1`,
    [pesananId],
  );
  return rows[0] || null;
}

async function pembayaranPending(pesananId: number): Promise<PembayaranRow[]> {
  return query<PembayaranRow[]>(`${SELECT_PEMBAYARAN} WHERE pesanan_id = ? AND status = 'PENDING' ORDER BY id DESC`, [pesananId]);
}

/**
 * Pembayaran yang perlu dicocokkan ke gateway: masih PENDING, atau sudah
 * dianggap kedaluwarsa/dibatalkan di sisi kita dalam 24 jam terakhir (bisa
 * saja tetap dibayar di gateway sesaat sebelum/sesudah batas waktu).
 */
async function pembayaranPerluDicek(pesananId: number, sejak: Date): Promise<PembayaranRow[]> {
  return query<PembayaranRow[]>(
    `${SELECT_PEMBAYARAN} WHERE pesanan_id = ?
        AND (status = 'PENDING' OR (status IN ('EXPIRED','CANCELLED') AND kedaluwarsa_pada >= ?))
      ORDER BY id DESC LIMIT 5`,
    [pesananId, sejak],
  );
}

async function findPembayaranByInvoice(invoice: string): Promise<PembayaranRow | null> {
  const rows = await query<PembayaranRow[]>(`${SELECT_PEMBAYARAN} WHERE invoice_number = ?`, [invoice]);
  return rows[0] || null;
}

async function lockPembayaran(conn: DbConnection, id: number): Promise<PembayaranRow | null> {
  const rows = await queryWith<PembayaranRow[]>(conn, `${SELECT_PEMBAYARAN} WHERE id = ? FOR UPDATE`, [id]);
  return rows[0] || null;
}

async function updatePembayaran(conn: DbConnection, id: number, { status, kanal, referensi, dibayarPada }: PembayaranUpdate): Promise<void> {
  await queryWith<ResultSetHeader>(
    conn,
    `UPDATE pembayaran SET status = ?, kanal = COALESCE(?, kanal), referensi = COALESCE(?, referensi),
                           dibayar_pada = COALESCE(?, dibayar_pada)
      WHERE id = ?`,
    [status, kanal ?? null, referensi ?? null, dibayarPada ?? null, id],
  );
}

async function tandaiDicek(id: number, waktu: Date): Promise<void> {
  await query<ResultSetHeader>('UPDATE pembayaran SET dicek_pada = ? WHERE id = ?', [waktu, id]);
}

// ---------------- Webhook ----------------

/** Id event, atau null bila Request-Id sudah pernah diproses. */
async function catatWebhook({
  provider = 'DOKU',
  requestId,
  requestIdDiterima,
  invoice,
  status,
  signatureValid,
  hasil,
  payload,
}: WebhookInput): Promise<number | null> {
  try {
    const result = await query<ResultSetHeader>(
      `INSERT INTO pembayaran_webhook (provider, request_id, request_id_diterima, invoice_number, status_transaksi, signature_valid, hasil, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [provider, requestId, requestIdDiterima, invoice, status, signatureValid ? 1 : 0, hasil, payload],
    );
    return result.insertId;
  } catch (error) {
    if (sqlErrorCode(error) === 'ER_DUP_ENTRY') return null;
    throw error;
  }
}

async function setHasilWebhook(id: number, hasil: string): Promise<void> {
  await query<ResultSetHeader>('UPDATE pembayaran_webhook SET hasil = ? WHERE id = ?', [hasil, id]);
}

export { kunciHarian, create, findAktifByUserTanggal, listBaruTidakAktif, pasangKunciHarian, findByKode, findById, items, listByUser, listAdmin, expireOverdue, cancel, lockById, setStatus, countPembayaran, createPembayaran, cancelPendingPembayaran, pembayaranTerakhir, pembayaranUtama, pembayaranPending, pembayaranPerluDicek, findPembayaranByInvoice, lockPembayaran, updatePembayaran, tandaiDicek, catatWebhook, setHasilWebhook };
