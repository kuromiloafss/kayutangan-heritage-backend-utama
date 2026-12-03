// Integrasi DOKU Checkout (non-SNAP), mengikuti dokumentasi resmi
// developers.doku.com:
// - POST /checkout/v1/payment          -> halaman pembayaran hosted (response.payment.url)
// - GET  /orders/v1/status/{invoice}   -> status transaksi (diverifikasi server)
// - HTTP Notification (webhook)        -> diverifikasi dengan Signature HMAC-SHA256
//
// Signature: HMACSHA256=base64(HMAC_SHA256(secret,
//   "Client-Id:..\nRequest-Id:..\nRequest-Timestamp:..\nRequest-Target:/path[\nDigest:base64(sha256(body))]"))
// Digest hanya untuk request ber-body (POST). Secret key tidak pernah dikirim ke client.
import crypto from 'node:crypto';
import { env } from '../config/env';
import AppError from '../utils/AppError';
import * as logger from '../utils/logger';
import type { BuatPembayaranArgs, MetodeBayar, RingkasanTransaksi, SesiPembayaran } from './paymentGateway';

/** Body JSON dari DOKU (checkout, cek status, notifikasi). Semua field opsional. */
export interface DokuBody {
  response?: { payment?: { url?: string; token_id?: string } };
  error?: { code?: string; message?: string };
  error_messages?: unknown;
  transaction?: { status?: unknown; original_request_id?: string; date?: string };
  order?: { amount?: unknown; invoice_number?: unknown };
  channel?: { id?: string };
  service?: { id?: string };
}

export type HeaderValue = string | string[] | undefined;

export interface NotifikasiDoku {
  headers: Record<string, HeaderValue>;
  rawBody: Buffer;
  target: string;
}

interface SignatureInput {
  clientId: string;
  requestId: string;
  timestamp: string;
  target: string;
  body?: string | null;
}

const LABEL_METODE: Record<string, string> = {
  QRIS: 'QRIS',
  VIRTUAL_ACCOUNT_BCA: 'Virtual Account BCA',
  VIRTUAL_ACCOUNT_BANK_MANDIRI: 'Virtual Account Mandiri',
  VIRTUAL_ACCOUNT_BANK_SYARIAH_MANDIRI: 'Virtual Account BSI',
  VIRTUAL_ACCOUNT_DOKU: 'Virtual Account DOKU',
  VIRTUAL_ACCOUNT_BRI: 'Virtual Account BRI',
  VIRTUAL_ACCOUNT_BNI: 'Virtual Account BNI',
  VIRTUAL_ACCOUNT_BANK_PERMATA: 'Virtual Account Permata',
  VIRTUAL_ACCOUNT_BANK_CIMB: 'Virtual Account CIMB Niaga',
  VIRTUAL_ACCOUNT_BANK_DANAMON: 'Virtual Account Danamon',
  VIRTUAL_ACCOUNT_BNC: 'Virtual Account BNC',
  VIRTUAL_ACCOUNT_BTN: 'Virtual Account BTN',
  ONLINE_TO_OFFLINE_ALFA: 'Alfamart',
  CREDIT_CARD: 'Kartu Kredit',
  DIRECT_DEBIT_BRI: 'Direct Debit BRI',
  EMONEY_SHOPEEPAY: 'ShopeePay',
  EMONEY_OVO: 'OVO',
  EMONEY_DANA: 'DANA',
  PEER_TO_PEER_AKULAKU: 'Akulaku',
  PEER_TO_PEER_KREDIVO: 'Kredivo',
  PEER_TO_PEER_INDODANA: 'Indodana',
};

function grupMetode(kode: string): string {
  if (kode === 'QRIS') return 'QRIS';
  if (kode.startsWith('VIRTUAL_ACCOUNT')) return 'Virtual Account';
  if (kode.startsWith('EMONEY')) return 'E-Wallet';
  if (kode.startsWith('ONLINE_TO_OFFLINE')) return 'Gerai Retail';
  if (kode.startsWith('PEER_TO_PEER')) return 'Paylater';
  return 'Kartu / Debit';
}

const isConfigured = (): boolean => Boolean(env.doku.clientId && env.doku.secretKey);

/** Daftar metode yang ditawarkan ke pengguna (dari konfigurasi akun DOKU). */
function daftarMetode(): MetodeBayar[] {
  return env.doku.metode.map((kode) => ({ kode, nama: LABEL_METODE[kode] || kode, grup: grupMetode(kode) }));
}

const labelMetode = (kode: string | null | undefined): string | null => (kode ? LABEL_METODE[kode] || kode : null);

const digest = (body: string): string => crypto.createHash('sha256').update(body, 'utf8').digest('base64');

function buatSignature({ clientId, requestId, timestamp, target, body }: SignatureInput): string {
  const parts = [`Client-Id:${clientId}`, `Request-Id:${requestId}`, `Request-Timestamp:${timestamp}`, `Request-Target:${target}`];
  if (body !== undefined && body !== null) parts.push(`Digest:${digest(body)}`);
  const hmac = crypto.createHmac('sha256', env.doku.secretKey).update(parts.join('\n'), 'utf8').digest('base64');
  return `HMACSHA256=${hmac}`;
}

const timestampDoku = (date: Date = new Date()): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

async function panggil(
  method: 'GET' | 'POST',
  target: string,
  payload?: unknown,
): Promise<{ status: number; json: DokuBody | null; requestId: string }> {
  if (!isConfigured()) {
    throw new AppError(503, 'PAYMENT_NOT_CONFIGURED', 'Pembayaran DOKU belum dikonfigurasi di server.');
  }
  const requestId = crypto.randomUUID();
  const timestamp = timestampDoku();
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Client-Id': env.doku.clientId,
    'Request-Id': requestId,
    'Request-Timestamp': timestamp,
    Signature: buatSignature({ clientId: env.doku.clientId, requestId, timestamp, target, body }),
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(`${env.doku.baseUrl}${target}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(env.doku.timeoutMs),
    });
  } catch (error) {
    logger.warn(`DOKU ${method} ${target.split('/').slice(0, 4).join('/')} gagal: ${error instanceof Error ? error.name : 'Error'}`);
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Layanan pembayaran DOKU tidak dapat dihubungi. Coba lagi.');
  }
  const text = await res.text();
  let json: DokuBody | null = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, requestId };
}

/** Membuat sesi DOKU Checkout untuk satu metode pembayaran. */
async function buatPembayaran({ invoiceNumber, amount, dueMinutes, metode, customer, lineItems }: BuatPembayaranArgs): Promise<SesiPembayaran> {
  const payload = {
    order: {
      amount,
      invoice_number: invoiceNumber,
      currency: 'IDR',
      auto_redirect: true,
      language: 'ID',
      line_items: lineItems,
      ...(env.doku.callbackUrl ? { callback_url: env.doku.callbackUrl, callback_url_result: env.doku.callbackUrl } : {}),
    },
    payment: {
      payment_due_date: dueMinutes,
      type: 'SALE',
      payment_method_types: [metode],
    },
    customer,
    ...(env.doku.notificationUrl ? { additional_info: { override_notification_url: env.doku.notificationUrl } } : {}),
  };
  const res = await panggil('POST', '/checkout/v1/payment', payload);
  const payment = res.json && res.json.response && res.json.response.payment;
  if (res.status !== 200 || !payment || !payment.url) {
    // DOKU memakai dua format galat: { error_messages: [...] } dan { error: { code, message } }.
    const err = res.json && res.json.error;
    const detail =
      res.json && Array.isArray(res.json.error_messages)
        ? res.json.error_messages.join('; ')
        : err && (err.code || err.message)
          ? `HTTP ${res.status} ${err.code || ''} ${err.message || ''}`.trim()
          : `HTTP ${res.status}`;
    logger.warn(`DOKU membuat pembayaran ditolak: ${detail}`);
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'DOKU menolak membuat transaksi pembayaran. Coba metode lain atau ulangi.');
  }
  return { url: payment.url, tokenId: payment.token_id || null, requestId: res.requestId };
}

/** Status transaksi dari DOKU (sumber kebenaran selain webhook). null = belum ada transaksi di DOKU. */
async function cekStatus(invoiceNumber: string): Promise<RingkasanTransaksi | null> {
  const res = await panggil('GET', `/orders/v1/status/${encodeURIComponent(invoiceNumber)}`);
  if (res.status === 404) return null;
  if (res.status !== 200 || !res.json || !res.json.transaction) {
    logger.warn(`DOKU cek status gagal: HTTP ${res.status}`);
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Status pembayaran belum dapat dicek. Coba lagi sebentar.');
  }
  return ringkasTransaksi(res.json);
}

/** Ringkasan field penting dari body notifikasi / cek status DOKU. */
function ringkasTransaksi(body: DokuBody): RingkasanTransaksi {
  const trx: NonNullable<DokuBody['transaction']> = (body && body.transaction) || {};
  const order: NonNullable<DokuBody['order']> = (body && body.order) || {};
  const amount = Number(order.amount);
  return {
    invoiceNumber: typeof order.invoice_number === 'string' ? order.invoice_number : null,
    status: typeof trx.status === 'string' ? trx.status.toUpperCase() : null,
    amount: Number.isFinite(amount) ? amount : null,
    kanal: (body.channel && body.channel.id) || (body.service && body.service.id) || null,
    referensi: trx.original_request_id || null,
    tanggal: trx.date || null,
  };
}

/** Verifikasi Signature notifikasi DOKU (timing-safe). */
function verifikasiNotifikasi({ headers, rawBody, target }: NotifikasiDoku): boolean {
  if (!isConfigured()) return false;
  const clientId = headers['client-id'];
  const requestId = headers['request-id'];
  const timestamp = headers['request-timestamp'];
  const signature = headers.signature;
  if (!clientId || !requestId || !timestamp || !signature || clientId !== env.doku.clientId) return false;
  const expected = buatSignature({
    clientId: String(clientId),
    requestId: String(requestId),
    timestamp: String(timestamp),
    target,
    body: rawBody.toString('utf8'),
  });
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const NAMA = 'DOKU';

export {
  NAMA,
  isConfigured,
  daftarMetode,
  labelMetode,
  buatSignature,
  buatPembayaran,
  cekStatus,
  ringkasTransaksi,
  verifikasiNotifikasi,
  timestampDoku,
};
