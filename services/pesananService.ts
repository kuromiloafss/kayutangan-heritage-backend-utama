// Alur pembelian: pesanan -> pembayaran (payment gateway aktif: Midtrans / DOKU)
// -> verifikasi (webhook / cek status ke gateway oleh server) -> tiket
// diterbitkan otomatis (tanpa admin).
// Frontend tidak pernah menentukan status pembayaran maupun tiket.
import { env } from '../config/env';
import { withTransaction, queryWith, sqlErrorCode } from '../config/db';
import AppError from '../utils/AppError';
import * as logger from '../utils/logger';
import * as waktu from '../utils/waktu';
import * as pesananModel from '../models/pesananModel';
import * as tiketModel from '../models/tiketModel';
import * as userModel from '../models/userModel';
import * as telepon from '../utils/telepon';
import * as jadwalKunjungan from './jadwalKunjunganService';
import * as tiketService from './tiketService';
import * as dokuClient from './dokuClient';
import * as midtransClient from './midtransClient';
import * as paymentGateway from './paymentGateway';
import * as fcmService from './fcmService';
import type { IncomingHttpHeaders } from 'node:http';
import type { ItemRow, PembayaranRow, PesananRow, StatusPesanan } from '../models/pesananModel';
import type { KategoriPengunjung, TiketRow } from '../models/tiketModel';
import type { AuthUser } from '../models/userModel';
import type { DokuBody } from './dokuClient';
import type { MidtransBody } from './midtransClient';
import type { InstruksiBayar, LineItem, RingkasanTransaksi } from './paymentGateway';
import type { JamKunjungan } from './jadwalKunjunganService';

type Pengguna = Pick<AuthUser, 'id' | 'role' | 'nomor_telepon' | 'jenis_pengguna'>;

export interface BeliTiketInput {
  nama_pengunjung: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
}

/** Hasil pemrosesan webhook untuk dibalas ke gateway. */
export interface HasilNotifikasi {
  status: number;
  hasil: string;
}

/** Pesanan yang baru saja dibuat/diubah (pasti ada di database). */
async function muatPesanan(kode: string): Promise<PesananRow> {
  const pesanan = await pesananModel.findByKode(kode);
  if (!pesanan) throw new Error(`Pesanan ${kode} tidak ditemukan.`);
  return pesanan;
}

function validasiTanggal(tanggal: string, hariIni: string): void {
  if (tanggal < hariIni) {
    const message = 'Tanggal kunjungan tidak boleh di masa lalu.';
    throw AppError.badRequest(message, { tanggal_kunjungan: message });
  }
  const maks = waktu.tambahHari(hariIni, env.tiket.maksHariPemesanan);
  if (tanggal > maks) {
    const message = `Pemesanan maksimal ${env.tiket.maksHariPemesanan} hari ke depan.`;
    throw AppError.badRequest(message, { tanggal_kunjungan: message });
  }
}

async function perbaruiStatusOtomatis(): Promise<void> {
  await pesananModel.expireOverdue(waktu.now());
  await tiketService.perbaruiStatusOtomatis();
}

const JUMLAH_TIKET = 1; // 1 pengguna = 1 tiket = 1 tanggal kunjungan

/** 409 yang menjelaskan pesanan/tiket yang sudah ada untuk tanggal tersebut. */
function errorSudahAda(pesanan: Pick<PesananRow, 'status' | 'tanggal_kunjungan' | 'kode_pesanan'>): AppError {
  if (pesanan.status === 'DIBAYAR') {
    return new AppError(409, 'TIKET_SUDAH_ADA', `Kamu sudah memiliki tiket untuk tanggal ${pesanan.tanggal_kunjungan}. Satu akun hanya bisa membeli satu tiket per tanggal kunjungan.`, {
      kode_pesanan: pesanan.kode_pesanan,
    });
  }
  return new AppError(409, 'PESANAN_MASIH_AKTIF', `Kamu masih punya pesanan ${pesanan.kode_pesanan} untuk tanggal ${pesanan.tanggal_kunjungan} yang belum dibayar. Selesaikan atau batalkan pesanan itu dulu.`, {
    kode_pesanan: pesanan.kode_pesanan,
  });
}

/**
 * Pesanan kedaluwarsa/dibatalkan untuk tanggal yang sama dicocokkan dulu ke
 * gateway (mungkin dibayar terlambat) sebelum pesanan baru dibuat.
 */
async function rekonsiliasiTanggal(user: Pengguna, tanggal: string): Promise<void> {
  const sejak = new Date(waktu.now().getTime() - 24 * 3600 * 1000);
  for (const lama of await pesananModel.listBaruTidakAktif(user.id, tanggal, sejak)) {
    await sinkronStatus(lama.kode_pesanan, user);
  }
}

/**
 * Membuat pesanan baru (status MENUNGGU_PEMBAYARAN). Harga & total dihitung
 * server; jumlah tiket selalu 1. Satu pengguna hanya boleh punya satu pesanan
 * aktif per tanggal kunjungan — dijamin UNIQUE `kunci_harian` di database.
 */
async function buatPesanan(user: Pengguna, input: BeliTiketInput): Promise<PesananRow> {
  // Pembelian tersedia 24 jam. Yang divalidasi: tanggal & jam kunjungan
  // menurut jadwal HARI pada tanggal kunjungan (WIB, jam server).
  const sekarang0 = waktu.now();
  validasiTanggal(input.tanggal_kunjungan, waktu.hariIniWib(sekarang0));
  jadwalKunjungan.validasiKunjungan(input.tanggal_kunjungan, input.waktu_kunjungan, sekarang0);
  await perbaruiStatusOtomatis();
  await rekonsiliasiTanggal(user, input.tanggal_kunjungan);
  const aktif = await pesananModel.findAktifByUserTanggal(user.id, input.tanggal_kunjungan);
  if (aktif) throw errorSudahAda(aktif);
  // Tiket sistem lama (tanpa pesanan) di tanggal yang sama juga dihitung.
  if (await tiketModel.hasPaidTicketOn(user.id, input.tanggal_kunjungan)) {
    throw new AppError(409, 'TIKET_SUDAH_ADA', `Kamu sudah memiliki tiket untuk tanggal ${input.tanggal_kunjungan}.`);
  }

  // Kategori tiket (Lokal/Turis) ditentukan SERVER dari jenis pengguna
  // (kode negara nomor telepon), bukan dari pilihan/aplikasi.
  const jenis = await userModel.pastikanJenisPengguna(user);
  if (!jenis) {
    const message = 'Lengkapi nomor telepon berkode negara (mis. +62812xxxxxxx) di profil untuk membeli tiket.';
    throw new AppError(422, 'NOMOR_TELEPON_DIPERLUKAN', message, { nomor_telepon: message });
  }
  const kategori = telepon.KATEGORI_TIKET[jenis];
  const harga = tiketService.hargaSatuan(kategori);
  const subtotal = harga * JUMLAH_TIKET;
  const biaya = env.tiket.biayaLayanan;
  const sekarang = waktu.now();
  const batasBayar = new Date(sekarang.getTime() + env.tiket.batasBayarMenit * 60 * 1000);
  const jam = input.waktu_kunjungan.length === 5 ? `${input.waktu_kunjungan}:00` : input.waktu_kunjungan;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const kode = tiketService.generateKodePesanan();
    try {
      await withTransaction((conn) =>
        pesananModel.create(
          conn,
          {
            kode_pesanan: kode,
            user_id: user.id,
            nama_pemesan: input.nama_pengunjung,
            tanggal_kunjungan: input.tanggal_kunjungan,
            waktu_kunjungan: jam,
            subtotal,
            biaya_tambahan: biaya,
            total: subtotal + biaya,
            batas_bayar: batasBayar,
          },
          [{ kategori_pengunjung: kategori, jumlah: JUMLAH_TIKET, harga_satuan: harga, subtotal }],
        ),
      );
      return muatPesanan(kode);
    } catch (error) {
      if (sqlErrorCode(error) !== 'ER_DUP_ENTRY') throw error;
      // Request lain (bersamaan) sudah membuat pesanan untuk tanggal ini.
      if (String(error instanceof Error ? error.message : undefined).includes('kunci_harian')) {
        const sudah = await pesananModel.findAktifByUserTanggal(user.id, input.tanggal_kunjungan);
        throw sudah ? errorSudahAda(sudah) : AppError.conflict('Pesanan untuk tanggal ini sedang diproses. Coba lagi.');
      }
      if (attempt === 2) throw error;
    }
  }
  throw new Error('Gagal membuat kode pesanan unik.');
}

async function ambilPesananMilik(kode: string, user: Pick<AuthUser, 'id' | 'role'>): Promise<PesananRow> {
  await perbaruiStatusOtomatis();
  const pesanan = await pesananModel.findByKode(kode);
  if (!pesanan || (user.role !== 'admin' && pesanan.user_id !== user.id)) {
    throw AppError.notFound('Pesanan tidak ditemukan.');
  }
  return pesanan;
}

const PESAN_STATUS: Record<StatusPesanan, string> = {
  MENUNGGU_PEMBAYARAN: 'Menunggu pembayaran.',
  DIBAYAR: 'Pembayaran berhasil diverifikasi. Tiket sudah terbit.',
  GAGAL: 'Pembayaran gagal. Silakan pilih metode pembayaran lain.',
  DIBATALKAN: 'Pesanan dibatalkan.',
  KEDALUWARSA: 'Batas waktu pembayaran sudah lewat. Silakan pesan ulang.',
};

function bacaInstruksi(raw: string | null): InstruksiBayar | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function pembayaranDto(b: PembayaranRow | null, pesanan: Pick<PesananRow, 'status'>) {
  if (!b) return null;
  const bisaDibayar = b.status === 'PENDING' && ['MENUNGGU_PEMBAYARAN', 'GAGAL'].includes(pesanan.status);
  return {
    invoice_number: b.invoice_number,
    metode: b.metode,
    metode_label: paymentGateway.labelMetode(b.metode),
    provider: b.provider,
    status: b.status,
    // URL halaman bayar / QRIS / nomor VA hanya selama masih bisa dibayar.
    payment_url: bisaDibayar ? b.payment_url : null,
    instruksi: bisaDibayar ? bacaInstruksi(b.instruksi) : null,
    jumlah: b.jumlah,
    kedaluwarsa_pada: b.kedaluwarsa_pada,
    dibayar_pada: b.dibayar_pada,
    kanal: b.kanal,
  };
}

/** Respons pesanan (konfirmasi sebelum bayar, status, & bukti pembelian). */
export interface PesananDto {
  kode_pesanan: string;
  nama_pemesan: string;
  tanggal_kunjungan: string;
  waktu_kunjungan: string;
  jam_kunjungan: JamKunjungan;
  items: { kategori_pengunjung: KategoriPengunjung; jumlah: number; harga_satuan: number; subtotal: number }[];
  kategori_pengunjung: KategoriPengunjung | null;
  jumlah_tiket: number;
  harga_satuan: number;
  subtotal: number;
  biaya_tambahan: number;
  total: number;
  status: string;
  pesan_status: string;
  batas_bayar: Date | null;
  dibayar_pada: Date | null;
  created_at: Date;
  kode_tiket: string | null;
  pembayaran: ReturnType<typeof pembayaranDto>;
  sumber: 'online' | 'lama';
}

async function toDto(
  pesanan: PesananRow,
  { items, pembayaran }: { items?: ItemRow[]; pembayaran?: PembayaranRow | null } = {},
): Promise<PesananDto> {
  const daftarItem = items || (await pesananModel.items([pesanan.id]));
  const bayar = pembayaran === undefined ? await pesananModel.pembayaranUtama(pesanan.id) : pembayaran;
  const jumlah = daftarItem.reduce((n, i) => n + i.jumlah, 0);
  return {
    kode_pesanan: pesanan.kode_pesanan,
    nama_pemesan: pesanan.nama_pemesan,
    tanggal_kunjungan: pesanan.tanggal_kunjungan,
    waktu_kunjungan: typeof pesanan.waktu_kunjungan === 'string' ? pesanan.waktu_kunjungan.slice(0, 5) : pesanan.waktu_kunjungan,
    jam_kunjungan: jadwalKunjungan.jamKunjungan(pesanan.tanggal_kunjungan),
    items: daftarItem.map((i) => ({
      kategori_pengunjung: i.kategori_pengunjung,
      jumlah: i.jumlah,
      harga_satuan: i.harga_satuan,
      subtotal: i.subtotal,
    })),
    kategori_pengunjung: daftarItem[0] ? daftarItem[0].kategori_pengunjung : null,
    jumlah_tiket: jumlah,
    harga_satuan: daftarItem[0] ? daftarItem[0].harga_satuan : 0,
    subtotal: pesanan.subtotal,
    biaya_tambahan: pesanan.biaya_tambahan,
    total: pesanan.total,
    status: pesanan.status,
    pesan_status: PESAN_STATUS[pesanan.status],
    batas_bayar: pesanan.batas_bayar,
    dibayar_pada: pesanan.dibayar_pada,
    created_at: pesanan.created_at,
    kode_tiket: pesanan.kode_tiket ?? null,
    pembayaran: pembayaranDto(bayar, pesanan),
    sumber: 'online',
  };
}

/** Banyak pesanan sekaligus (riwayat transaksi). */
async function toDtoList(rows: PesananRow[]): Promise<PesananDto[]> {
  const ids = rows.map((r) => r.id);
  const [items, bayar] = await Promise.all([pesananModel.items(ids), pesananModel.pembayaranTerakhir(ids)]);
  return Promise.all(
    rows.map((r) =>
      toDto(r, {
        items: items.filter((i) => i.pesanan_id === r.id),
        pembayaran: bayar.find((b) => b.pesanan_id === r.id) || null,
      }),
    ),
  );
}

/** Pesanan sistem lama (QRIS + verifikasi admin) ditampilkan sebagai riwayat. */
const STATUS_LAMA: Record<string, string> = { Menunggu: 'KEDALUWARSA', 'Menunggu Verifikasi Admin': 'MENUNGGU_VERIFIKASI_LAMA', Batal: 'DIBATALKAN' };

function legacyDto(t: TiketRow): PesananDto {
  const status = STATUS_LAMA[String(t.status_pembayaran)] || 'DIBATALKAN';
  return {
    kode_pesanan: t.kode_tiket,
    nama_pemesan: t.nama_pengunjung,
    tanggal_kunjungan: t.tanggal_kunjungan,
    waktu_kunjungan: typeof t.waktu_kunjungan === 'string' ? t.waktu_kunjungan.slice(0, 5) : t.waktu_kunjungan,
    jam_kunjungan: jadwalKunjungan.jamKunjungan(t.tanggal_kunjungan),
    items: [],
    kategori_pengunjung: t.kategori_pengunjung,
    jumlah_tiket: t.jumlah_tiket,
    harga_satuan: t.jumlah_tiket > 0 ? Math.round(t.total_harga / t.jumlah_tiket) : t.total_harga,
    subtotal: t.total_harga,
    biaya_tambahan: 0,
    total: t.total_harga,
    status,
    pesan_status:
      status === 'MENUNGGU_VERIFIKASI_LAMA'
        ? 'Pesanan sistem lama (QRIS manual) yang belum diverifikasi.'
        : 'Pesanan sistem lama yang tidak dibayar.',
    batas_bayar: null,
    dibayar_pada: null,
    created_at: t.created_at,
    kode_tiket: null,
    pembayaran: null,
    sumber: 'lama',
  };
}

/** Memulai pembayaran di payment gateway aktif untuk metode terpilih. */
async function mulaiBayar(kode: string, user: Pick<AuthUser, 'id' | 'role'>, metode: string): Promise<PesananDto> {
  const pesanan = await ambilPesananMilik(kode, user);
  if (pesanan.user_id !== user.id) throw AppError.notFound('Pesanan tidak ditemukan.');
  if (pesanan.status === 'DIBAYAR') throw AppError.conflict('Pesanan sudah dibayar.');
  if (!['MENUNGGU_PEMBAYARAN', 'GAGAL'].includes(pesanan.status)) throw AppError.conflict(PESAN_STATUS[pesanan.status]);
  const gateway = paymentGateway.aktif();
  if (!gateway.daftarMetode().some((m) => m.kode === metode)) {
    throw AppError.badRequest('Metode pembayaran tidak tersedia.', { metode: 'Metode pembayaran tidak tersedia.' });
  }
  // Pembayaran bisa kapan saja (24 jam). Tanggal kunjungan dicek ulang:
  // tiket untuk hari ini tidak bisa dibayar setelah jam kunjungan hari ini berakhir.
  validasiTanggal(pesanan.tanggal_kunjungan, waktu.hariIniWib());
  jadwalKunjungan.validasiKunjungan(pesanan.tanggal_kunjungan, null);

  const sekarang = waktu.now();
  const batas = new Date(pesanan.batas_bayar);
  const sisaMenit = Math.floor((batas.getTime() - sekarang.getTime()) / 60000);
  if (sisaMenit < 1) throw AppError.conflict('Sisa waktu pembayaran tidak cukup. Silakan pesan ulang.');

  // Idempoten: metode yang sama & masih PENDING -> pakai halaman bayar yang sama.
  const pending = await pesananModel.pembayaranPending(pesanan.id);
  const sama = pending.find(
    (b) =>
      b.provider === paymentGateway.kodeAktif() &&
      b.metode === metode &&
      (b.payment_url || b.instruksi) &&
      new Date(b.kedaluwarsa_pada) > sekarang,
  );
  if (sama) return toDto(await muatPesanan(kode));

  const items = await pesananModel.items([pesanan.id]);
  const ke = (await pesananModel.countPembayaran(pesanan.id)) + 1;
  if (ke > 5) throw AppError.conflict('Terlalu banyak percobaan pembayaran. Silakan pesan ulang.');
  const invoiceNumber = `${pesanan.kode_pesanan}-P${ke}`;
  const lineItems: LineItem[] = items.map((i, idx) => ({
    id: `TKT-${idx + 1}`,
    name: `Tiket Kayutangan Heritage (${i.kategori_pengunjung}) ${pesanan.tanggal_kunjungan}`,
    quantity: i.jumlah,
    price: Math.round(i.harga_satuan),
  }));
  if (pesanan.biaya_tambahan > 0) {
    lineItems.push({ id: 'BIAYA', name: 'Biaya layanan', quantity: 1, price: Math.round(pesanan.biaya_tambahan) });
  }
  const customer = {
    id: `U-${user.id}`,
    name: pesanan.nama_pemesan.replace(/[^A-Za-z ]/g, '').trim().slice(0, 255) || 'Pengunjung',
    ...(pesanan.email_pemesan ? { email: pesanan.email_pemesan } : {}),
  };

  const sesi = await gateway.buatPembayaran({
    invoiceNumber,
    amount: Math.round(pesanan.total),
    dueMinutes: sisaMenit,
    metode,
    customer,
    lineItems,
  });
  const id = await pesananModel.createPembayaran({
    pesanan_id: pesanan.id,
    invoice_number: invoiceNumber,
    metode,
    provider: paymentGateway.kodeAktif(),
    request_id: sesi.requestId,
    token_id: sesi.tokenId,
    payment_url: sesi.url,
    instruksi: sesi.instruksi || null,
    jumlah: pesanan.total,
    kedaluwarsa_pada: new Date(sekarang.getTime() + sisaMenit * 60000),
  });
  const diganti = await pesananModel.cancelPendingPembayaran(pesanan.id, id);
  await batalkanDiGateway(diganti);
  return toDto(await muatPesanan(kode));
}

/**
 * Transaksi yang diganti/dibatalkan juga dibatalkan di gateway (best effort)
 * agar QR / nomor VA lama tidak bisa dibayar lagi. Bila tetap terbayar,
 * rekonsiliasi (sinkronStatus) tetap menerbitkan tiket.
 */
async function batalkanDiGateway(daftar: PembayaranRow[]): Promise<void> {
  for (const b of daftar) {
    const gateway = paymentGateway.untuk(b.provider);
    if (gateway.batalkanTransaksi && gateway.isConfigured()) {
      await gateway.batalkanTransaksi(b.invoice_number);
    }
  }
}

/**
 * Menerapkan status transaksi yang SUDAH terverifikasi (signature webhook
 * valid atau respons Check Status API gateway). Idempoten: pesanan dikunci,
 * tiket hanya dibuat sekali (cek + UNIQUE pesanan_id).
 * Mengembalikan kode hasil pemrosesan.
 */
async function terapkanStatusPembayaran(
  pembayaran: PembayaranRow,
  trx: RingkasanTransaksi,
  sumber: 'STATUS_API' | 'WEBHOOK',
): Promise<string> {
  const status = trx.status;
  if (status === 'SUCCESS' && trx.amount !== null && Math.round(trx.amount) !== Math.round(pembayaran.jumlah)) {
    logger.warn(`Pembayaran ${pembayaran.invoice_number}: nominal tidak cocok (${sumber}).`);
    return 'NOMINAL_TIDAK_COCOK';
  }
  const sekarang = waktu.now();
  const hasil = await withTransaction(async (conn) => {
    const pesanan = await pesananModel.lockById(conn, pembayaran.pesanan_id);
    const bayar = await pesananModel.lockPembayaran(conn, pembayaran.id);
    if (!pesanan || !bayar) return 'TIDAK_DIKENAL';

    if (status === 'SUCCESS') {
      if (bayar.status !== 'SUCCESS') {
        await pesananModel.updatePembayaran(conn, bayar.id, {
          status: 'SUCCESS',
          kanal: trx.kanal,
          referensi: trx.referensi,
          dibayarPada: trx.tanggal ? new Date(trx.tanggal) : sekarang,
        });
      }
      if (await tiketModel.findByPesananId(conn, pesanan.id)) return 'SUDAH_DIPROSES';
      // Uang sudah diterima gateway -> tiket tetap diterbitkan walau pesanan
      // sempat kedaluwarsa/dibatalkan di sisi kita (masa berlaku = tanggal kunjungan).
      if (!pesanan.kunci_harian && pesanan.user_id && !(await pesananModel.pasangKunciHarian(conn, pesanan))) {
        // Sangat jarang: dibayar terlambat padahal pengguna sudah membeli tiket
        // lain di tanggal yang sama. Uang diterima -> tiket tetap terbit, admin perlu refund.
        logger.warn(`Pesanan ${pesanan.kode_pesanan}: dibayar terlambat, tanggal sudah memiliki pesanan aktif lain (perlu refund).`);
      }
      await pesananModel.setStatus(conn, pesanan.id, 'DIBAYAR', { dibayarPada: trx.tanggal ? new Date(trx.tanggal) : sekarang });
      const items = await queryWith<{ kategori_pengunjung: KategoriPengunjung; jumlah: number }[]>(
        conn,
        'SELECT kategori_pengunjung, jumlah FROM pesanan_item WHERE pesanan_id = ? ORDER BY id',
        [pesanan.id],
      );
      const pertama = items[0];
      if (!pertama) throw new Error(`Pesanan ${pesanan.kode_pesanan} tidak memiliki item.`);
      await tiketModel.issue(conn, {
        user_id: pesanan.user_id,
        pesanan_id: pesanan.id,
        kode_tiket: tiketService.generateKodeTiket(),
        nama_pengunjung: pesanan.nama_pemesan,
        tanggal_kunjungan: pesanan.tanggal_kunjungan,
        waktu_kunjungan: pesanan.waktu_kunjungan,
        kategori_pengunjung: pertama.kategori_pengunjung,
        jumlah_tiket: items.reduce((n, i) => n + i.jumlah, 0),
        total_harga: pesanan.total,
        qr_token: tiketService.generateQrToken(),
      });
      return 'TIKET_TERBIT';
    }

    if (bayar.status !== 'PENDING') return 'DIABAIKAN';
    if (status === 'FAILED') {
      await pesananModel.updatePembayaran(conn, bayar.id, { status: 'FAILED', kanal: trx.kanal, referensi: trx.referensi });
      if (pesanan.status === 'MENUNGGU_PEMBAYARAN') await pesananModel.setStatus(conn, pesanan.id, 'GAGAL');
      return 'GAGAL';
    }
    if (status === 'EXPIRED') {
      await pesananModel.updatePembayaran(conn, bayar.id, { status: 'EXPIRED', kanal: trx.kanal });
      if (['MENUNGGU_PEMBAYARAN', 'GAGAL'].includes(pesanan.status)) await pesananModel.setStatus(conn, pesanan.id, 'KEDALUWARSA');
      return 'KEDALUWARSA';
    }
    return 'MENUNGGU'; // PENDING, REDIRECT, TIMEOUT: belum final
  });

  if (hasil === 'TIKET_TERBIT') {
    const pesanan = await pesananModel.findById(pembayaran.pesanan_id);
    if (!pesanan) throw new Error('Pesanan tidak ditemukan setelah tiket terbit.');
    await fcmService.sendToUser(pesanan.user_id, {
      title: 'Pembayaran berhasil',
      body: `Tiket ${pesanan.kode_tiket} untuk ${pesanan.tanggal_kunjungan} sudah terbit.`,
      type: 'payment',
      targetId: pesanan.kode_tiket,
    });
  }
  return hasil;
}

/**
 * Status terbaru pesanan. Bila masih menunggu, server menanyakan status ke
 * payment gateway (Check Status API) — bukan percaya redirect/klaim aplikasi.
 */
async function sinkronStatus(kode: string, user: Pick<AuthUser, 'id' | 'role'>): Promise<PesananRow> {
  let pesanan = await ambilPesananMilik(kode, user);
  const sekarang = waktu.now();
  const masihRelevan = ['MENUNGGU_PEMBAYARAN', 'GAGAL'].includes(pesanan.status) ||
    (['KEDALUWARSA', 'DIBATALKAN'].includes(pesanan.status) && sekarang.getTime() - new Date(pesanan.batas_bayar).getTime() < 24 * 3600 * 1000);
  if (masihRelevan) {
    const sejak = new Date(sekarang.getTime() - 24 * 3600 * 1000);
    const pending = await pesananModel.pembayaranPerluDicek(pesanan.id, sejak);
    for (const bayar of pending) {
      const gateway = paymentGateway.untuk(bayar.provider);
      if (!gateway.isConfigured()) continue;
      // Batasi pemanggilan ke gateway: maksimal sekali per 5 detik per pembayaran.
      if (bayar.dicek_pada && sekarang.getTime() - new Date(bayar.dicek_pada).getTime() < 5000) continue;
      await pesananModel.tandaiDicek(bayar.id, sekarang);
      try {
        const trx = await gateway.cekStatus(bayar.invoice_number);
        if (trx && trx.status) await terapkanStatusPembayaran(bayar, trx, 'STATUS_API');
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        // Gagal menghubungi gateway tidak mengubah status; client bisa cek lagi.
      }
    }
    pesanan = await muatPesanan(kode);
  }
  return pesanan;
}

async function batalkan(kode: string, user: Pick<AuthUser, 'id' | 'role'>): Promise<PesananRow> {
  const pesanan = await ambilPesananMilik(kode, user);
  if (pesanan.user_id !== user.id) throw AppError.notFound('Pesanan tidak ditemukan.');
  const pending = await pesananModel.pembayaranPending(pesanan.id);
  if (!(await pesananModel.cancel(pesanan.id, user.id))) throw AppError.conflict(PESAN_STATUS[pesanan.status]);
  await batalkanDiGateway(pending);
  return muatPesanan(kode);
}

/**
 * Webhook DOKU. Signature diverifikasi dulu; Request-Id dicatat unik
 * sehingga notifikasi berulang tidak diproses dua kali.
 */
async function prosesNotifikasi({
  headers,
  rawBody,
  target,
}: {
  headers: IncomingHttpHeaders;
  rawBody: Buffer;
  target: string;
}): Promise<HasilNotifikasi> {
  const requestId = headers['request-id'] ? String(headers['request-id']).slice(0, 128) : null;
  let body: DokuBody | null = null;
  try {
    body = JSON.parse(rawBody.toString('utf8'));
  } catch {
    body = null;
  }
  const trx: RingkasanTransaksi | null = body ? dokuClient.ringkasTransaksi(body) : null;
  const valid = Boolean(rawBody.length) && dokuClient.verifikasiNotifikasi({ headers, rawBody, target });

  if (!valid) {
    await pesananModel.catatWebhook({
      provider: 'DOKU',
      requestId: null,
      requestIdDiterima: requestId,
      invoice: trx && trx.invoiceNumber ? trx.invoiceNumber.slice(0, 64) : null,
      status: trx && trx.status ? trx.status.slice(0, 30) : null,
      signatureValid: false,
      hasil: 'SIGNATURE_TIDAK_VALID',
      payload: null,
    });
    logger.warn('Notifikasi DOKU ditolak: signature tidak valid.');
    return { status: 401, hasil: 'SIGNATURE_TIDAK_VALID' };
  }
  if (!body || !trx || !trx.invoiceNumber || !trx.status) return { status: 400, hasil: 'FORMAT_TIDAK_VALID' };

  const eventId = await pesananModel.catatWebhook({
    provider: 'DOKU',
    requestId,
    requestIdDiterima: requestId,
    invoice: trx.invoiceNumber.slice(0, 64),
    status: trx.status.slice(0, 30),
    signatureValid: true,
    hasil: 'DITERIMA',
    payload: rawBody.toString('utf8').slice(0, 60000),
  });
  if (eventId === null) return { status: 200, hasil: 'DUPLIKAT' };

  const pembayaran = await pesananModel.findPembayaranByInvoice(trx.invoiceNumber);
  if (!pembayaran) {
    await pesananModel.setHasilWebhook(eventId, 'INVOICE_TIDAK_DIKENAL');
    return { status: 200, hasil: 'INVOICE_TIDAK_DIKENAL' };
  }
  const hasil = await terapkanStatusPembayaran(pembayaran, trx, 'WEBHOOK');
  await pesananModel.setHasilWebhook(eventId, hasil);
  return { status: 200, hasil };
}

/**
 * Webhook Midtrans. signature_key (SHA-512) diverifikasi; kunci idempotensi =
 * transaction_id + transaction_status sehingga notifikasi berulang untuk
 * status yang sama tidak diproses dua kali.
 */
async function prosesNotifikasiMidtrans(body: MidtransBody): Promise<HasilNotifikasi> {
  const valid = midtransClient.signatureValid(body);
  const invoice = body && typeof body.order_id === 'string' ? body.order_id.slice(0, 64) : null;
  const statusAsli = body && typeof body.transaction_status === 'string' ? body.transaction_status.slice(0, 30) : null;
  if (!valid) {
    await pesananModel.catatWebhook({
      provider: 'MIDTRANS',
      requestId: null,
      requestIdDiterima: body && body.transaction_id ? String(body.transaction_id).slice(0, 128) : null,
      invoice,
      status: statusAsli,
      signatureValid: false,
      hasil: 'SIGNATURE_TIDAK_VALID',
      payload: null,
    });
    logger.warn('Notifikasi Midtrans ditolak: signature tidak valid.');
    return { status: 401, hasil: 'SIGNATURE_TIDAK_VALID' };
  }
  if (!invoice || !statusAsli) return { status: 400, hasil: 'FORMAT_TIDAK_VALID' };
  const trx = midtransClient.ringkasTransaksi(body);
  const kunci = `MT:${body.transaction_id || invoice}:${statusAsli}`.slice(0, 128);
  const eventId = await pesananModel.catatWebhook({
    provider: 'MIDTRANS',
    requestId: kunci,
    requestIdDiterima: kunci,
    invoice,
    status: statusAsli,
    signatureValid: true,
    hasil: 'DITERIMA',
    payload: JSON.stringify(body).slice(0, 60000),
  });
  if (eventId === null) return { status: 200, hasil: 'DUPLIKAT' };
  const pembayaran = await pesananModel.findPembayaranByInvoice(invoice);
  if (!pembayaran) {
    await pesananModel.setHasilWebhook(eventId, 'INVOICE_TIDAK_DIKENAL');
    return { status: 200, hasil: 'INVOICE_TIDAK_DIKENAL' };
  }
  const hasil = await terapkanStatusPembayaran(pembayaran, trx, 'WEBHOOK');
  await pesananModel.setHasilWebhook(eventId, hasil);
  return { status: 200, hasil };
}

export { prosesNotifikasiMidtrans, perbaruiStatusOtomatis, buatPesanan, ambilPesananMilik, toDto, toDtoList, legacyDto, mulaiBayar, terapkanStatusPembayaran, sinkronStatus, batalkan, prosesNotifikasi };
