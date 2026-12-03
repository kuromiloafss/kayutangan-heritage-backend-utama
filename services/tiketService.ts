// Aturan bisnis tiket: harga, kode, QR token, status penggunaan, dan scan.
// Status pembayaran (pesanan/pembayaran DOKU) terpisah dari status
// penggunaan tiket (ACTIVE / CHECKED_IN / EXPIRED / CANCELLED).
import crypto from 'node:crypto';
import { env } from '../config/env';
import { withTransaction, sqlErrorCode } from '../config/db';
import AppError from '../utils/AppError';
import * as waktu from '../utils/waktu';
import * as jadwalKunjungan from './jadwalKunjunganService';
import * as tiketModel from '../models/tiketModel';
import type { KategoriPengunjung, ScanRow, StatusPenggunaan, TiketRow } from '../models/tiketModel';
import type { AuthUser } from '../models/userModel';
import type { JamKunjungan } from './jadwalKunjunganService';
import * as paymentGateway from './paymentGateway';

const KODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // tanpa 0/O/1/I agar mudah dibaca
/** Awalan isi QR agar scanner bisa mengenali QR tiket Kayutangan. */
const QR_PREFIX = 'KHT1.';

function daftarHarga(): Record<KategoriPengunjung, number> {
  return { Lokal: env.tiket.hargaLokal, Turis: env.tiket.hargaTuris };
}

function hargaSatuan(kategori: string): number {
  const harga: number | undefined = (daftarHarga() as Record<string, number>)[kategori];
  if (harga === undefined) throw AppError.badRequest('Kategori pengunjung tidak valid.');
  return harga;
}

function acak(n: number): string {
  let s = '';
  for (let i = 0; i < n; i += 1) s += KODE_ALPHABET[crypto.randomInt(KODE_ALPHABET.length)];
  return s;
}

const ymd = (): string => waktu.hariIniWib().slice(2).replace(/-/g, '');

/** Kode tiket acak, mis. KH-261129-7KQ3XZ (bukan nomor urut). */
const generateKodeTiket = (): string => `KH-${ymd()}-${acak(6)}`;
/** Nomor transaksi/pesanan, mis. KHO-261129-7KQ3XZ2M. */
const generateKodePesanan = (): string => `KHO-${ymd()}-${acak(8)}`;
/** Token QR: 256 bit acak (base64url), tidak berisi data pribadi. */
const generateQrToken = (): string => crypto.randomBytes(32).toString('base64url');

/** Ambil token dari isi QR (dengan/tanpa awalan). null bila format salah. */
function parseQr(isi: unknown): string | null {
  const raw = String(isi || '').trim();
  const token = raw.startsWith(QR_PREFIX) ? raw.slice(QR_PREFIX.length) : raw;
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

async function perbaruiStatusOtomatis(): Promise<void> {
  await tiketModel.expireOverdue(waktu.hariIniWib(), env.tiket.batasBayarMenit);
}

/**
 * Status penggunaan yang berlaku saat ini (kalender WIB):
 * - belum dibayar -> null
 * - tanggal kunjungan lewat -> EXPIRED (tiket yang sudah check-in tetap CHECKED_IN sebagai riwayat)
 */
type TiketStatusInput = Pick<TiketRow, 'status_pembayaran' | 'status_penggunaan' | 'tanggal_kunjungan'>;

function statusEfektif(tiket: TiketStatusInput, hariIni: string = waktu.hariIniWib()): StatusPenggunaan | null {
  if (tiket.status_pembayaran !== 'Berhasil') return tiket.status_pembayaran === 'Batal' ? 'CANCELLED' : null;
  const status = tiket.status_penggunaan || 'ACTIVE';
  if (status === 'CANCELLED') return 'CANCELLED';
  if (tiket.tanggal_kunjungan < hariIni) return status === 'CHECKED_IN' ? 'CHECKED_IN' : 'EXPIRED';
  return status;
}

/** QR hanya diberikan untuk tiket yang masih bisa dipakai (hari ini / mendatang). */
function qrBolehTampil(tiket: TiketStatusInput, hariIni: string = waktu.hariIniWib()): boolean {
  const status = statusEfektif(tiket, hariIni);
  return (status === 'ACTIVE' || status === 'CHECKED_IN') && tiket.tanggal_kunjungan >= hariIni;
}

/** Tiket lama tanpa token diberi token acak saat pertama dibutuhkan. */
async function pastikanQrToken(tiket: TiketRow): Promise<TiketRow | null> {
  if (tiket.qr_token) return tiket;
  for (let i = 0; i < 3; i += 1) {
    const token = generateQrToken();
    try {
      if (await tiketModel.setQrTokenIfMissing(tiket.id, token)) return { ...tiket, qr_token: token };
      return tiketModel.findByKode(tiket.kode_tiket);
    } catch (error) {
      if (sqlErrorCode(error) !== 'ER_DUP_ENTRY') throw error;
    }
  }
  throw new Error('Gagal membuat QR token unik.');
}

/** Ambil tiket & pastikan pemiliknya (atau admin) yang mengakses. */
async function ambilTiketMilik(kode: string, user: Pick<AuthUser, 'id' | 'role'>): Promise<TiketRow> {
  await perbaruiStatusOtomatis();
  const tiket = await tiketModel.findByKode(kode);
  // 404 juga untuk tiket milik orang lain agar keberadaannya tidak bocor.
  if (!tiket || (user.role !== 'admin' && tiket.user_id !== user.id)) {
    throw AppError.notFound('Tiket tidak ditemukan.');
  }
  return tiket;
}

const waktuKunjungan = (v: string): string => (typeof v === 'string' ? v.slice(0, 5) : v);

/** Bentuk respons tiket yang konsisten untuk Flutter & Web. */
export interface TiketDto {
  id: number;
  kode_tiket: string;
  kode_pesanan: string | null;
  nama_pengunjung: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  jam_kunjungan: JamKunjungan;
  kategori_pengunjung: KategoriPengunjung;
  jumlah_tiket: number;
  harga_satuan: number;
  total_harga: number;
  status_pembayaran: TiketRow['status_pembayaran'];
  status_penggunaan: StatusPenggunaan | null;
  berlaku_hari_ini: boolean;
  qr_tersedia: boolean;
  qr: string | null;
  check_in_pertama: Date | null;
  metode_pembayaran: string | null;
  dibayar_pada: Date | null;
  created_at: Date;
  pemesan?: { id: number | null; nama_lengkap: string | null; email: string | null };
}

async function toDto(
  tiket: TiketRow | null,
  { includePemesan = false, includeQr = false }: { includePemesan?: boolean; includeQr?: boolean } = {},
): Promise<TiketDto | null> {
  if (!tiket) return null;
  const hariIni = waktu.hariIniWib();
  const status = statusEfektif(tiket, hariIni);
  const bolehQr = qrBolehTampil(tiket, hariIni);
  let qr: string | null = null;
  if (includeQr && bolehQr) {
    const withToken = await pastikanQrToken(tiket);
    if (!withToken) throw new Error('Tiket tidak ditemukan saat membuat QR token.');
    qr = `${QR_PREFIX}${withToken.qr_token}`;
  }
  const dto: TiketDto = {
    id: tiket.id,
    kode_tiket: tiket.kode_tiket,
    kode_pesanan: tiket.kode_pesanan ?? null,
    nama_pengunjung: tiket.nama_pengunjung,
    tanggal_kunjungan: tiket.tanggal_kunjungan,
    waktu_kunjungan: waktuKunjungan(tiket.waktu_kunjungan),
    jam_kunjungan: jadwalKunjungan.jamKunjungan(tiket.tanggal_kunjungan),
    kategori_pengunjung: tiket.kategori_pengunjung,
    jumlah_tiket: tiket.jumlah_tiket,
    harga_satuan: tiket.jumlah_tiket > 0 ? Math.round(tiket.total_harga / tiket.jumlah_tiket) : tiket.total_harga,
    total_harga: tiket.total_harga,
    status_pembayaran: tiket.status_pembayaran,
    status_penggunaan: status,
    berlaku_hari_ini: tiket.tanggal_kunjungan === hariIni,
    qr_tersedia: bolehQr,
    qr,
    check_in_pertama: tiket.check_in_pertama ?? tiket.dipakai_pada ?? null,
    metode_pembayaran: tiket.metode_pembayaran ? paymentGateway.labelMetode(tiket.metode_pembayaran) : tiket.pesanan_id ? null : 'QRIS (sistem lama)',
    dibayar_pada: tiket.dibayar_pada ?? null,
    created_at: tiket.created_at,
  };
  if (includePemesan) {
    dto.pemesan = { id: tiket.user_id, nama_lengkap: tiket.nama_pemesan, email: tiket.email_pemesan };
  }
  return dto;
}

// ---------------- Scan QR (petugas/admin) ----------------

interface InfoHasil {
  label: string;
  pesan: string;
  bolehMasuk: boolean;
}

const HASIL = {
  VALID: { label: 'VALID', pesan: 'Tiket valid dan belum pernah dipindai. Konfirmasi untuk mencatat masuk.', bolehMasuk: true },
  CHECK_IN: { label: 'VALID', pesan: 'Masuk pertama berhasil dicatat. Selamat datang!', bolehMasuk: true },
  SUDAH_DIPINDAI_HARI_INI: {
    label: 'SUDAH DIPINDAI HARI INI',
    pesan: 'Tiket sudah dipindai hari ini. Masuk kembali diizinkan.',
    bolehMasuk: true,
  },
  RE_ENTRY_DIIZINKAN: { label: 'RE-ENTRY DIIZINKAN', pesan: 'Masuk kembali dicatat. Pengunjung boleh masuk.', bolehMasuk: true },
  EXPIRED: { label: 'EXPIRED', pesan: 'Tiket sudah melewati tanggal kunjungan dan tidak dapat digunakan.', bolehMasuk: false },
  BELUM_BERLAKU: { label: 'BELUM BERLAKU', pesan: 'Tiket hanya berlaku pada tanggal kunjungannya.', bolehMasuk: false },
  DI_LUAR_JAM_KUNJUNGAN: {
    label: 'DI LUAR JAM KUNJUNGAN',
    pesan: 'Tiket berlaku hari ini, tetapi saat ini di luar jam kunjungan (Senin–Jumat 07.00–19.30, Sabtu–Minggu 07.00–22.00 WIB).',
    bolehMasuk: false,
  },
  BELUM_DIBAYAR: { label: 'BELUM DIBAYAR', pesan: 'Pembayaran tiket belum berhasil.', bolehMasuk: false },
  CANCELLED: { label: 'CANCELLED', pesan: 'Tiket dibatalkan.', bolehMasuk: false },
  TIDAK_DITEMUKAN: { label: 'TIKET TIDAK DITEMUKAN', pesan: 'QR tidak dikenali sebagai tiket Kayutangan.', bolehMasuk: false },
} satisfies Record<string, InfoHasil>;

export type KodeHasilScan = keyof typeof HASIL;

export interface HasilScan {
  hasil: KodeHasilScan;
  label: string;
  pesan: string;
  boleh_masuk: boolean;
  tiket: TiketDto | null;
  riwayat_hari_ini: ReturnType<typeof scanDto>[];
}

/** Keputusan scan (tanpa mengubah data) berdasarkan status & tanggal server. */
function nilaiTiket(tiket: TiketStatusInput, hariIni: string, sekarang: Date = waktu.now()): KodeHasilScan {
  if (tiket.status_pembayaran !== 'Berhasil') return tiket.status_pembayaran === 'Batal' ? 'CANCELLED' : 'BELUM_DIBAYAR';
  if (tiket.status_penggunaan === 'CANCELLED') return 'CANCELLED';
  if (tiket.tanggal_kunjungan < hariIni) return 'EXPIRED';
  if (tiket.tanggal_kunjungan > hariIni) return 'BELUM_BERLAKU';
  // Masuk (check-in / re-entry) hanya di dalam jam kunjungan hari tersebut.
  if (!jadwalKunjungan.dalamJamKunjungan(tiket.tanggal_kunjungan, sekarang)) return 'DI_LUAR_JAM_KUNJUNGAN';
  return tiket.status_penggunaan === 'CHECKED_IN' ? 'SUDAH_DIPINDAI_HARI_INI' : 'VALID';
}

async function hasilScan(kode: KodeHasilScan, tiket: TiketRow | null, hariIni: string): Promise<HasilScan> {
  const info: InfoHasil = HASIL[kode];
  const data: HasilScan = { hasil: kode, label: info.label, pesan: info.pesan, boleh_masuk: info.bolehMasuk, tiket: null, riwayat_hari_ini: [] };
  if (tiket) {
    data.tiket = await toDto(tiket, { includePemesan: true });
    data.riwayat_hari_ini = (await tiketModel.riwayatScan(tiket.id, { tanggal: hariIni })).map(scanDto);
  }
  return data;
}

const scanDto = (s: ScanRow) => ({
  id: s.id,
  jenis: s.jenis,
  hasil: s.hasil,
  tanggal_scan: s.tanggal_scan,
  dipindai_pada: s.dipindai_pada,
  petugas: s.petugas ?? null,
});

/** Langkah 1: pindai QR -> tampilkan status & detail (tanpa check-in). */
async function validasiQr(isiQr: unknown, admin: Pick<AuthUser, 'id'>): Promise<HasilScan> {
  await perbaruiStatusOtomatis();
  const sekarang = waktu.now();
  const hariIni = waktu.hariIniWib(sekarang);
  const token = parseQr(isiQr);
  const tiket = token ? await tiketModel.findByToken(token) : null;
  if (!tiket) return hasilScan('TIDAK_DITEMUKAN', null, hariIni);
  const kode = nilaiTiket(tiket, hariIni, sekarang);
  // Pemindaian tiket yang ditolak tetap dicatat (mis. barcode lama dipakai lagi).
  if (!(HASIL[kode] as InfoHasil).bolehMasuk) {
    await tiketModel.catatScan(null, { tiketId: tiket.id, adminId: admin.id, jenis: 'DITOLAK', hasil: kode, tanggal: hariIni, waktu: sekarang });
  }
  return hasilScan(kode, tiket, hariIni);
}

/**
 * Langkah 2: konfirmasi masuk. Baris tiket dikunci (SELECT ... FOR UPDATE)
 * sehingga dua petugas yang memindai bersamaan diproses berurutan: hanya
 * satu CHECK_IN, berikutnya tercatat RE_ENTRY.
 */
async function konfirmasiScan(isiQr: unknown, admin: Pick<AuthUser, 'id'>): Promise<HasilScan> {
  await perbaruiStatusOtomatis();
  const token = parseQr(isiQr);
  const awal = token ? await tiketModel.findByToken(token) : null;
  if (!awal) return hasilScan('TIDAK_DITEMUKAN', null, waktu.hariIniWib());

  const { kode, hariIni } = await withTransaction(async (conn) => {
    const t = await tiketModel.lockById(conn, awal.id);
    if (!t) throw new Error('Tiket tidak ditemukan saat dikunci.');
    // Waktu server diambil SETELAH kunci didapat.
    const sekarang = waktu.now();
    const today = waktu.hariIniWib(sekarang);
    const nilai = nilaiTiket(t, today, sekarang);
    let hasil: KodeHasilScan = nilai;
    if (nilai === 'VALID') {
      await tiketModel.checkIn(conn, t.id, sekarang);
      await tiketModel.catatScan(conn, { tiketId: t.id, adminId: admin.id, jenis: 'CHECK_IN', hasil: 'CHECK_IN', tanggal: today, waktu: sekarang });
      hasil = 'CHECK_IN';
    } else if (nilai === 'SUDAH_DIPINDAI_HARI_INI') {
      await tiketModel.catatScan(conn, { tiketId: t.id, adminId: admin.id, jenis: 'RE_ENTRY', hasil: 'RE_ENTRY_DIIZINKAN', tanggal: today, waktu: sekarang });
      hasil = 'RE_ENTRY_DIIZINKAN';
    } else {
      await tiketModel.catatScan(conn, { tiketId: t.id, adminId: admin.id, jenis: 'DITOLAK', hasil: nilai, tanggal: today, waktu: sekarang });
    }
    return { kode: hasil, hariIni: today };
  });
  return hasilScan(kode, await tiketModel.findByKode(awal.kode_tiket), hariIni);
}

export { QR_PREFIX, daftarHarga, hargaSatuan, generateKodeTiket, generateKodePesanan, generateQrToken, parseQr, perbaruiStatusOtomatis, statusEfektif, qrBolehTampil, ambilTiketMilik, toDto, scanDto, validasiQr, konfirmasiScan };
