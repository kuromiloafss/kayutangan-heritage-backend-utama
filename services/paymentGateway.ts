// Pemilih payment gateway (satu alur pembayaran, penyedia bisa diganti lewat
// PAYMENT_PROVIDER). Antarmuka yang dipakai pesananService:
//   NAMA, isConfigured(), daftarMetode(), buatPembayaran(...), cekStatus(invoice)
// cekStatus mengembalikan { status: SUCCESS|PENDING|FAILED|EXPIRED, amount, kanal, referensi, tanggal }.
import { env } from '../config/env';
import * as midtransClient from './midtransClient';
import * as dokuClient from './dokuClient';

export interface MetodeBayar {
  kode: string;
  nama: string;
  grup: string;
}

export interface LineItem {
  id: string;
  name: string;
  quantity: number;
  price: number;
}

export interface Customer {
  id: string;
  name: string;
  email?: string;
}

export interface BuatPembayaranArgs {
  invoiceNumber: string;
  amount: number;
  dueMinutes: number;
  metode: string;
  customer: Customer;
  lineItems: LineItem[];
}

/** Instruksi bayar yang ditampilkan di aplikasi (QRIS / nomor VA / bill). */
export interface InstruksiBayar {
  jenis: 'QRIS' | 'VA' | 'BILL';
  qr_string?: string;
  qr_image_url?: string | null;
  bank?: string;
  nomor?: string;
  biller_code?: string;
  simulator_url: string | null;
}

export interface SesiPembayaran {
  url: string | null;
  tokenId: string | null;
  requestId: string;
  instruksi?: InstruksiBayar;
}

/** Ringkasan transaksi dari webhook / Check Status API gateway. */
export interface RingkasanTransaksi {
  invoiceNumber: string | null;
  status: string | null;
  amount: number | null;
  kanal: string | null;
  referensi: string | null;
  tanggal: Date | string | null;
  statusAsli?: string | null;
}

export interface PaymentGateway {
  NAMA: string;
  isConfigured(): boolean;
  daftarMetode(): MetodeBayar[];
  labelMetode(kode: string | null | undefined): string | null;
  buatPembayaran(args: BuatPembayaranArgs): Promise<SesiPembayaran>;
  cekStatus(invoiceNumber: string): Promise<RingkasanTransaksi | null>;
  batalkanTransaksi?(invoiceNumber: string): Promise<boolean>;
}

const PROVIDER: Record<string, PaymentGateway> = { midtrans: midtransClient, doku: dokuClient };
const KODE_PROVIDER: Record<string, string> = { midtrans: 'MIDTRANS', doku: 'DOKU' };

/** Modul gateway yang aktif saat ini. */
const aktif = (): PaymentGateway => PROVIDER[env.paymentProvider] || midtransClient;
const kodeAktif = (): string => KODE_PROVIDER[env.paymentProvider] || 'MIDTRANS';

/** Modul gateway untuk baris pembayaran tertentu (provider yang membuatnya). */
const untuk = (kodeProvider: string): PaymentGateway =>
  String(kodeProvider).toUpperCase() === 'DOKU' ? dokuClient : midtransClient;

/** Label metode yang mudah dibaca (kode Midtrans huruf kecil, DOKU huruf besar). */
function labelMetode(kode: string | null | undefined): string | null {
  if (!kode) return null;
  return midtransClient.labelMetode(kode) || dokuClient.labelMetode(kode) || kode;
}

export { aktif, kodeAktif, untuk, labelMetode };
