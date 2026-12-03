// Integrasi Midtrans (sandbox / production):
// - POST {api}/v2/charge (Core API)         -> QRIS & Virtual Account: QR string / nomor VA
//                                              ditampilkan langsung di aplikasi
// - POST {snap}/snap/v1/transactions        -> metode lain (e-wallet dll.): halaman Snap resmi
// - GET  {api}/v2/{order_id}/status         -> status transaksi (diverifikasi server)
// - POST {api}/v2/{order_id}/cancel         -> membatalkan transaksi yang diganti / dibatalkan
// - HTTP Notification (webhook)             -> signature_key = SHA512(order_id + status_code + gross_amount + ServerKey)
// Autentikasi: Basic base64(ServerKey + ":"). Server key tidak pernah dikirim ke client.
import crypto from 'node:crypto';
import { env } from '../config/env';
import AppError from '../utils/AppError';
import * as logger from '../utils/logger';
import type { BuatPembayaranArgs, InstruksiBayar, MetodeBayar, RingkasanTransaksi, SesiPembayaran } from './paymentGateway';

/** Body JSON Midtrans (Core API, Snap, Status API, notifikasi). Semua field opsional. */
export interface MidtransBody {
  status_code?: unknown;
  status_message?: string;
  order_id?: unknown;
  gross_amount?: unknown;
  signature_key?: unknown;
  transaction_id?: string;
  transaction_status?: string;
  fraud_status?: string;
  payment_type?: string;
  settlement_time?: string;
  transaction_time?: string;
  qr_string?: string;
  actions?: { name?: string; url?: string }[];
  va_numbers?: { bank?: string; va_number?: unknown }[];
  permata_va_number?: unknown;
  bill_key?: unknown;
  biller_code?: unknown;
  redirect_url?: string;
  token?: string;
  error_messages?: unknown;
}

interface PanggilOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
}

const LABEL_METODE: Record<string, string> = {
  qris: 'QRIS',
  other_qris: 'QRIS',
  gopay: 'GoPay',
  shopeepay: 'ShopeePay',
  bca_va: 'BCA Virtual Account',
  bni_va: 'BNI Virtual Account',
  bri_va: 'BRI Virtual Account',
  permata_va: 'Permata Virtual Account',
  cimb_va: 'CIMB Niaga Virtual Account',
  echannel: 'Mandiri Bill Payment',
  other_va: 'Virtual Account Bank Lain',
  credit_card: 'Kartu Kredit',
  indomaret: 'Indomaret',
  alfamart: 'Alfamart',
  akulaku: 'Akulaku',
  kredivo: 'Kredivo',
};

function grupMetode(kode: string): string {
  if (kode.includes('qris')) return 'QRIS';
  if (kode.endsWith('_va') || kode === 'echannel') return 'Virtual Account';
  if (['gopay', 'shopeepay'].includes(kode)) return 'E-Wallet';
  if (['indomaret', 'alfamart'].includes(kode)) return 'Gerai Retail';
  if (['akulaku', 'kredivo'].includes(kode)) return 'Paylater';
  return 'Kartu / Debit';
}

const NAMA = 'Midtrans';

// Kode yang diterima Snap untuk enabled_payments. "qris" saja tidak
// memunculkan channel di Snap; QRIS memakai "other_qris".
const ALIAS_SNAP: Record<string, string> = { qris: 'other_qris' };
const kodeSnap = (kode: string): string => ALIAS_SNAP[kode] || kode;

// Nominal minimum channel yang masih lewat halaman Snap (konfigurasi channel
// Snap akun sandbox). QRIS & VA lewat Core API: sandbox menerima mulai Rp5.000.
const MINIMUM: Record<string, number> = { seabank_va: 10000, alfamart: 10000, indomaret: 10000 };

// Metode yang dibuat lewat Core API (instruksi bayar tampil di aplikasi).
const CORE: Record<string, Record<string, unknown>> = {
  other_qris: { payment_type: 'qris', qris: { acquirer: 'gopay' } },
  bca_va: { payment_type: 'bank_transfer', bank_transfer: { bank: 'bca' } },
  bni_va: { payment_type: 'bank_transfer', bank_transfer: { bank: 'bni' } },
  bri_va: { payment_type: 'bank_transfer', bank_transfer: { bank: 'bri' } },
  cimb_va: { payment_type: 'bank_transfer', bank_transfer: { bank: 'cimb' } },
  permata_va: { payment_type: 'permata' },
  echannel: { payment_type: 'echannel', echannel: { bill_info1: 'Pembayaran', bill_info2: 'Tiket Kayutangan Heritage' } },
};
const lewatCoreApi = (kode: string): boolean => Boolean(CORE[kodeSnap(kode)]);

// Simulator pembayaran resmi Midtrans (HANYA sandbox) untuk menyelesaikan transaksi uji.
const SIMULATOR = 'https://simulator.sandbox.midtrans.com';
const SIMULATOR_PATH: Record<string, string> = {
  QRIS: '/v2/qris/index',
  BCA: '/bca/va/index',
  BNI: '/bni/va/index',
  BRI: '/openapi/va/index?bank=bri',
  CIMB: '/openapi/va/index?bank=cimb',
  PERMATA: '/permata/va/index',
  MANDIRI: '/openapi/va/index?bank=mandiri',
};
const isConfigured = (): boolean => Boolean(env.midtrans.serverKey);
const snapBase = (): string =>
  env.midtrans.snapUrl || (env.midtrans.isProduction ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com');
const apiBase = (): string =>
  env.midtrans.apiUrl || (env.midtrans.isProduction ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com');

function daftarMetode(): MetodeBayar[] {
  return env.midtrans.metode.map((kode) => ({ kode, nama: LABEL_METODE[kode] || kode, grup: grupMetode(kode) }));
}

const labelMetode = (kode: string | null | undefined): string | null => (kode ? LABEL_METODE[kode] || null : null);

const authHeader = (): string => `Basic ${Buffer.from(`${env.midtrans.serverKey}:`).toString('base64')}`;

async function panggil(
  url: string,
  { method = 'GET', body, headers = {} }: PanggilOptions = {},
): Promise<{ status: number; json: MidtransBody | null }> {
  if (!isConfigured()) {
    throw new AppError(503, 'PAYMENT_NOT_CONFIGURED', 'Pembayaran Midtrans belum dikonfigurasi di server.');
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: authHeader(), Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(env.midtrans.timeoutMs),
    });
  } catch (error) {
    logger.warn(`Midtrans ${method} gagal dihubungi: ${error instanceof Error ? error.name : 'Error'}`);
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Layanan pembayaran Midtrans tidak dapat dihubungi. Coba lagi.');
  }
  const text = await res.text();
  let json: MidtransBody | null = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

/** Instruksi bayar dari respons Core API (tanpa data rahasia). */
function instruksiDari(json: MidtransBody): InstruksiBayar | null {
  const simulator = (kunci: string): string | null => (env.midtrans.isProduction || !SIMULATOR_PATH[kunci] ? null : `${SIMULATOR}${SIMULATOR_PATH[kunci]}`);
  if (json.payment_type === 'qris') {
    if (!json.qr_string) return null;
    const aksi = (json.actions || []).find((a) => a.name === 'generate-qr-code');
    return { jenis: 'QRIS', qr_string: json.qr_string, qr_image_url: aksi ? aksi.url : null, simulator_url: simulator('QRIS') };
  }
  if (json.payment_type === 'bank_transfer' && Array.isArray(json.va_numbers) && json.va_numbers[0]) {
    const bank = String(json.va_numbers[0].bank || '').toUpperCase();
    return { jenis: 'VA', bank, nomor: String(json.va_numbers[0].va_number), simulator_url: simulator(bank) };
  }
  if (json.permata_va_number) {
    return { jenis: 'VA', bank: 'PERMATA', nomor: String(json.permata_va_number), simulator_url: simulator('PERMATA') };
  }
  if (json.payment_type === 'echannel' && json.bill_key) {
    return {
      jenis: 'BILL',
      bank: 'MANDIRI',
      biller_code: String(json.biller_code),
      nomor: String(json.bill_key),
      simulator_url: simulator('MANDIRI'),
    };
  }
  return null;
}

const tolakCharge = (alasan: string): AppError => {
  logger.warn(`Midtrans charge ditolak: ${alasan}`.trim());
  return new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Midtrans menolak membuat transaksi pembayaran. Coba metode lain atau ulangi.');
};

/** Core API: QRIS / VA. Nominal & order_id di respons wajib sama dengan yang ditagihkan. */
async function buatLewatCoreApi({ invoiceNumber, amount, dueMinutes, metode, customer, lineItems }: BuatPembayaranArgs): Promise<SesiPembayaran> {
  const payload = {
    ...CORE[kodeSnap(metode)],
    transaction_details: { order_id: invoiceNumber, gross_amount: amount },
    item_details: lineItems.map((i) => ({ id: i.id, price: i.price, quantity: i.quantity, name: i.name.slice(0, 50) })),
    customer_details: { first_name: customer.name, ...(customer.email ? { email: customer.email } : {}) },
    custom_expiry: { expiry_duration: dueMinutes, unit: 'minute' },
  };
  const headers: Record<string, string> = env.midtrans.notificationUrl ? { 'X-Override-Notification': env.midtrans.notificationUrl } : {};
  const res = await panggil(`${apiBase()}/v2/charge`, { method: 'POST', body: payload, headers });
  const code = res.json ? String(res.json.status_code || '') : '';
  const pesan = (res.json && res.json.status_message) || '';
  if (!res.json || (res.status !== 200 && res.status !== 201) || code !== '201') throw tolakCharge(`HTTP ${res.status} ${code} ${pesan}`);
  if (res.json.order_id !== invoiceNumber || Math.round(Number(res.json.gross_amount)) !== Math.round(amount)) {
    logger.warn('Midtrans charge: order_id / nominal respons tidak cocok.');
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Respons Midtrans tidak valid.');
  }
  const instruksi = instruksiDari(res.json);
  if (!instruksi) throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Respons Midtrans tidak valid.');
  return { url: null, tokenId: res.json.transaction_id || null, requestId: crypto.randomUUID(), instruksi };
}

/**
 * Membuat transaksi untuk satu metode pembayaran: QRIS & VA lewat Core API
 * (instruksi tampil di aplikasi), metode lain lewat halaman Snap.
 */
async function buatPembayaran(args: BuatPembayaranArgs): Promise<SesiPembayaran> {
  return lewatCoreApi(args.metode) ? buatLewatCoreApi(args) : buatLewatSnap(args);
}

async function buatLewatSnap({ invoiceNumber, amount, dueMinutes, metode, customer, lineItems }: BuatPembayaranArgs): Promise<SesiPembayaran> {
  const minimum = MINIMUM[kodeSnap(metode)];
  if (minimum && amount < minimum) {
    const label = LABEL_METODE[metode] || metode;
    throw AppError.badRequest(`${label} minimal Rp${minimum.toLocaleString('id-ID')}. Pilih metode lain (mis. QRIS / e-wallet).`, {
      metode: `Minimal Rp${minimum.toLocaleString('id-ID')} untuk metode ini.`,
    });
  }
  const payload = {
    transaction_details: { order_id: invoiceNumber, gross_amount: amount },
    item_details: lineItems.map((i) => ({ id: i.id, price: i.price, quantity: i.quantity, name: i.name.slice(0, 50) })),
    customer_details: {
      first_name: customer.name,
      ...(customer.email ? { email: customer.email } : {}),
    },
    enabled_payments: [kodeSnap(metode)],
    expiry: { unit: 'minute', duration: dueMinutes },
    ...(env.midtrans.finishUrl ? { callbacks: { finish: env.midtrans.finishUrl } } : {}),
  };
  const headers: Record<string, string> = env.midtrans.notificationUrl ? { 'X-Override-Notification': env.midtrans.notificationUrl } : {};
  const res = await panggil(`${snapBase()}/snap/v1/transactions`, { method: 'POST', body: payload, headers });
  if (res.status !== 201 && res.status !== 200) {
    const detail = res.json && Array.isArray(res.json.error_messages) ? res.json.error_messages.join('; ') : '';
    logger.warn(`Midtrans membuat pembayaran ditolak: HTTP ${res.status} ${detail}`.trim());
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Midtrans menolak membuat transaksi pembayaran. Coba metode lain atau ulangi.');
  }
  if (!res.json || !res.json.redirect_url) {
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Respons Midtrans tidak valid.');
  }
  return { url: res.json.redirect_url, tokenId: res.json.token || null, requestId: crypto.randomUUID() };
}

/** Status Midtrans -> status internal (SUCCESS / PENDING / FAILED / EXPIRED). */
function statusInternal(transactionStatus: string | undefined, fraudStatus?: string): 'SUCCESS' | 'PENDING' | 'FAILED' | 'EXPIRED' {
  switch (transactionStatus) {
    case 'settlement':
      return 'SUCCESS';
    case 'capture':
      // Kartu kredit: hanya "accept" yang dianggap lunas; "challenge" menunggu.
      return !fraudStatus || fraudStatus === 'accept' ? 'SUCCESS' : 'PENDING';
    case 'pending':
    case 'authorize':
      return 'PENDING';
    case 'deny':
    case 'failure':
    case 'cancel':
      return 'FAILED';
    case 'expire':
      return 'EXPIRED';
    default:
      return 'PENDING'; // refund/chargeback dll. tidak menerbitkan tiket
  }
}

function signatureValid(body: MidtransBody | null | undefined): boolean {
  if (!isConfigured() || !body) return false;
  const { order_id: orderId, status_code: statusCode, gross_amount: grossAmount, signature_key: signature } = body;
  if (!orderId || !statusCode || !grossAmount || typeof signature !== 'string') return false;
  const expected = crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${env.midtrans.serverKey}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Waktu transaksi Midtrans ("YYYY-MM-DD HH:mm:ss", WIB) -> Date. */
const waktuTransaksi = (teks: string | undefined): Date | null => (teks ? new Date(`${teks.replace(' ', 'T')}+07:00`) : null);

/** Ringkasan field penting dari notifikasi / status Midtrans. */
function ringkasTransaksi(body: MidtransBody): RingkasanTransaksi {
  const amount = Number(body.gross_amount);
  return {
    invoiceNumber: typeof body.order_id === 'string' ? body.order_id : null,
    statusAsli: body.transaction_status || null,
    status: statusInternal(body.transaction_status, body.fraud_status),
    amount: Number.isFinite(amount) ? amount : null,
    kanal: body.payment_type || null,
    referensi: body.transaction_id || null,
    tanggal: waktuTransaksi(body.settlement_time || body.transaction_time),
  };
}

/** Batalkan transaksi yang belum dibayar (diganti metode lain / pesanan dibatalkan). Best effort. */
async function batalkanTransaksi(invoiceNumber: string): Promise<boolean> {
  try {
    const res = await panggil(`${apiBase()}/v2/${encodeURIComponent(invoiceNumber)}/cancel`, { method: 'POST' });
    return res.status === 200 && res.json !== null && String(res.json.status_code) === '200';
  } catch {
    return false;
  }
}

/** Status dari Midtrans (Status API, diautentikasi Server Key). null = belum ada transaksi. */
async function cekStatus(invoiceNumber: string): Promise<RingkasanTransaksi | null> {
  const res = await panggil(`${apiBase()}/v2/${encodeURIComponent(invoiceNumber)}/status`);
  const code = res.json && String(res.json.status_code || '');
  if (res.status === 404 || code === '404') return null;
  if (res.status !== 200 || !res.json || !res.json.transaction_status) {
    logger.warn(`Midtrans cek status gagal: HTTP ${res.status} ${code}`.trim());
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Status pembayaran belum dapat dicek. Coba lagi sebentar.');
  }
  // Respons Status API diambil server langsung dari Midtrans (HTTPS +
  // autentikasi Server Key), sehingga tidak bisa dipalsukan client. Rumus
  // signature_key di respons ini berbeda dari notifikasi, jadi yang dicek di
  // sini adalah kecocokan order_id. Webhook tetap wajib signature valid.
  if (res.json.order_id !== invoiceNumber) {
    logger.warn('Midtrans cek status: order_id respons tidak cocok.');
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Status pembayaran tidak dapat diverifikasi.');
  }
  return ringkasTransaksi(res.json);
}

export { NAMA, MINIMUM, kodeSnap, LABEL_METODE, isConfigured, daftarMetode, labelMetode, buatPembayaran, batalkanTransaksi, lewatCoreApi, instruksiDari, cekStatus, statusInternal, signatureValid, ringkasTransaksi };
