// Query agregat untuk dashboard & laporan pendapatan admin.
// Periode dihitung dari tanggal transaksi (DATE(created_at)).
import { query } from '../config/db';

export interface RingkasanPendapatanRow {
  total_pendapatan: number;
  pendapatan_lokal: number;
  pendapatan_turis: number;
  tiket_terjual: number;
  jumlah_transaksi: number;
}

export interface PendapatanHarianRow {
  tanggal: string;
  pendapatan: number;
  tiket: number;
}

export interface KunjunganHarianRow {
  tanggal: string;
  pengunjung: number;
}

export interface TotalsRow {
  total_tempat: number;
  total_kategori: number;
  total_pengguna: number;
  menunggu_pembayaran: number;
  check_in_hari_ini: number;
  pengunjung_hari_ini: number;
}

export interface AktivitasRow {
  waktu: Date;
  aktivitas: string;
  pengguna: string | null;
}

export interface TransaksiRow {
  id: number;
  kode_tiket: string;
  nama_pengunjung: string;
  nama_pemesan: string;
  kategori_pengunjung: 'Lokal' | 'Turis';
  jumlah_tiket: number;
  total_harga: number;
  status_pembayaran: string;
  created_at: Date;
  kode_pesanan: string | null;
  metode_pembayaran: string | null;
}

async function ringkasanPendapatan(dari: string, sampai: string): Promise<RingkasanPendapatanRow> {
  const [row] = await query<RingkasanPendapatanRow[]>(
    `SELECT COALESCE(SUM(total_harga), 0) AS total_pendapatan,
            COALESCE(SUM(CASE WHEN kategori_pengunjung = 'Lokal' THEN total_harga END), 0) AS pendapatan_lokal,
            COALESCE(SUM(CASE WHEN kategori_pengunjung = 'Turis' THEN total_harga END), 0) AS pendapatan_turis,
            COALESCE(SUM(jumlah_tiket), 0) AS tiket_terjual,
            COUNT(*) AS jumlah_transaksi
       FROM tiket
      WHERE status_pembayaran = 'Berhasil' AND DATE(created_at) BETWEEN ? AND ?`,
    [dari, sampai],
  );
  return row;
}

async function pendapatanHarian(dari: string, sampai: string): Promise<PendapatanHarianRow[]> {
  return query<PendapatanHarianRow[]>(
    `SELECT DATE_FORMAT(DATE(created_at), '%Y-%m-%d') AS tanggal,
            SUM(total_harga) AS pendapatan, SUM(jumlah_tiket) AS tiket
       FROM tiket
      WHERE status_pembayaran = 'Berhasil' AND DATE(created_at) BETWEEN ? AND ?
      -- Group lewat alias (ekspresi yang sama dengan SELECT) agar lolos ONLY_FULL_GROUP_BY (default TiDB/MySQL).
      GROUP BY tanggal
      ORDER BY tanggal ASC`,
    [dari, sampai],
  );
}

async function kunjunganHarian(dari: string, sampai: string): Promise<KunjunganHarianRow[]> {
  return query<KunjunganHarianRow[]>(
    `SELECT DATE_FORMAT(tanggal_kunjungan, '%Y-%m-%d') AS tanggal, SUM(jumlah_tiket) AS pengunjung
       FROM tiket
      WHERE status_pembayaran = 'Berhasil' AND tanggal_kunjungan BETWEEN ? AND ?
      GROUP BY tanggal_kunjungan
      ORDER BY tanggal ASC`,
    [dari, sampai],
  );
}

async function totals(): Promise<TotalsRow> {
  const [row] = await query<TotalsRow[]>(
    `SELECT (SELECT COUNT(*) FROM tempat_wisata) AS total_tempat,
            (SELECT COUNT(*) FROM kategori_tempat) AS total_kategori,
            (SELECT COUNT(*) FROM users WHERE role = 'pengunjung') AS total_pengguna,
            (SELECT COUNT(*) FROM pesanan WHERE status = 'MENUNGGU_PEMBAYARAN') AS menunggu_pembayaran,
            (SELECT COUNT(*) FROM tiket_scan WHERE tanggal_scan = CURDATE() AND jenis = 'CHECK_IN') AS check_in_hari_ini,
            (SELECT COALESCE(SUM(jumlah_tiket), 0) FROM tiket
              WHERE status_pembayaran = 'Berhasil' AND tanggal_kunjungan = CURDATE()) AS pengunjung_hari_ini`,
  );
  return row;
}

async function aktivitasTerbaru(limit = 10): Promise<AktivitasRow[]> {
  return query<AktivitasRow[]>(
    `SELECT * FROM (
        SELECT created_at AS waktu, 'Pengunjung baru mendaftar' AS aktivitas, nama_lengkap AS pengguna
          FROM users WHERE role = 'pengunjung'
        UNION ALL
        SELECT t.created_at AS waktu,
               CONCAT(IF(t.pesanan_id IS NULL, 'Pemesanan tiket ', 'Tiket terbit '), t.kode_tiket, ' (', t.status_pembayaran, ')') AS aktivitas,
               COALESCE(u.nama_lengkap, t.nama_pengunjung) AS pengguna
          FROM tiket t LEFT JOIN users u ON u.id = t.user_id
     ) aktivitas
     ORDER BY waktu DESC
     LIMIT ${Number(limit)}`,
  );
}

async function transaksi(dari: string, sampai: string, limit = 500): Promise<TransaksiRow[]> {
  return query<TransaksiRow[]>(
    `SELECT t.id, t.kode_tiket, t.nama_pengunjung, COALESCE(u.nama_lengkap, t.nama_pengunjung) AS nama_pemesan,
            t.kategori_pengunjung, t.jumlah_tiket, t.total_harga, t.status_pembayaran, t.created_at,
            p.kode_pesanan,
            (SELECT b.metode FROM pembayaran b WHERE b.pesanan_id = t.pesanan_id AND b.status = 'SUCCESS'
              ORDER BY b.id DESC LIMIT 1) AS metode_pembayaran
       FROM tiket t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN pesanan p ON p.id = t.pesanan_id
      WHERE DATE(t.created_at) BETWEEN ? AND ?
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ${Number(limit)}`,
    [dari, sampai],
  );
}

export { ringkasanPendapatan, pendapatanHarian, kunjunganHarian, totals, aktivitasTerbaru, transaksi };
