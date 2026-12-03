// Helper test ticketing: payment gateway tiruan (Midtrans Snap & DOKU
// Checkout — memverifikasi autentikasi/Signature request seperti aslinya),
// pengirim notifikasi bertanda tangan, dan jam server.
// HANYA untuk test — tidak dipakai kode aplikasi.
import http from 'node:http';
import crypto from 'node:crypto';
import request from 'supertest';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { env } from '../config/env';
import * as waktu from '../utils/waktu';
import * as dokuClient from '../services/dokuClient';

const CLIENT_ID = 'BRN-UJI-0001';
const SECRET = 'rahasia-doku-uji-yang-cukup-panjang-123';
const NOTIF_PATH = '/api/pembayaran/doku/notifikasi';
const MIDTRANS_KEY = 'SB-Mid-server-UjiKunciServerMidtrans123';
const MIDTRANS_NOTIF_PATH = '/api/pembayaran/midtrans/notifikasi';

export type StatusUji = 'SUCCESS' | 'PENDING' | 'FAILED' | 'EXPIRED';
type Send = (code: number, body: unknown) => void;
type Handler = (req: IncomingMessage, raw: string, send: Send) => void;

interface ItemDetail {
  id: string;
  price: number;
  quantity: number;
  name: string;
}

/** Body request Snap / Core API yang diterima Midtrans tiruan. */
export interface MidtransRequestBody {
  payment_type?: string;
  transaction_details: { order_id: string; gross_amount: number };
  item_details: ItemDetail[];
  bank_transfer?: { bank: string };
  enabled_payments?: string[];
  expiry?: { unit: string; duration: number };
  custom_expiry?: { expiry_duration: number; unit: string };
}

/** Body request Checkout yang diterima DOKU tiruan. */
export interface DokuRequestBody {
  order: { amount: number; invoice_number: string };
  payment: { payment_method_types: string[] };
}

interface Tercatat<T> {
  body: T;
  headers: IncomingHttpHeaders;
}

/** Status transaksi di gateway tiruan (untuk Check Status API). */
export interface StatusTiruan {
  status: StatusUji;
  amount: number;
  kanal?: string;
}

/** Elemen terakhir array (gagal bila kosong). */
function terakhir<T>(items: T[]): T {
  const item = items[items.length - 1];
  if (item === undefined) throw new Error('Daftar kosong.');
  return item;
}

const portDari = (server: http.Server): number => (server.address() as AddressInfo).port;

/** Jam server dibekukan pada jam buka hari ini (WIB) agar test tidak bergantung jam nyata. */
function jamBukaHariIni(jam = '10:00'): string {
  const today = waktu.hariIniWib(new Date());
  waktu.setNow(waktu.instantWib(today, jam));
  return today;
}

function jsonServer(handler: Handler): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => {
      raw += c;
    });
    req.on('end', () => {
      const send: Send = (code, body) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      handler(req, raw, send);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ------------------------------------------------------------- Midtrans ---

const STATUS_MIDTRANS: Record<StatusUji, { transaction_status: string; status_code: string }> = {
  SUCCESS: { transaction_status: 'settlement', status_code: '200' },
  PENDING: { transaction_status: 'pending', status_code: '201' },
  FAILED: { transaction_status: 'deny', status_code: '202' },
  EXPIRED: { transaction_status: 'expire', status_code: '407' },
};

const signatureMidtrans = (orderId: string, statusCode: string, grossAmount: string, key: string = MIDTRANS_KEY): string =>
  crypto.createHash('sha512').update(`${orderId}${statusCode}${grossAmount}${key}`).digest('hex');

/** Body notifikasi / status Midtrans untuk status internal tertentu. */
function bodyMidtrans({
  invoice,
  amount,
  status = 'SUCCESS',
  kanal = 'qris',
  transactionId,
  salah = false,
}: {
  invoice: string;
  amount: number | string;
  status?: StatusUji;
  kanal?: string;
  transactionId?: string;
  salah?: boolean;
}) {
  const s = STATUS_MIDTRANS[status];
  const gross = `${Number(amount).toFixed(2)}`;
  return {
    transaction_time: '2026-12-01 10:15:26',
    settlement_time: status === 'SUCCESS' ? '2026-12-01 10:15:30' : undefined,
    transaction_status: s.transaction_status,
    transaction_id: transactionId || crypto.randomUUID(),
    status_code: s.status_code,
    order_id: invoice,
    gross_amount: gross,
    payment_type: kanal,
    fraud_status: 'accept',
    signature_key: salah ? 'a'.repeat(128) : signatureMidtrans(invoice, s.status_code, gross),
  };
}

/** Respons charge Core API tiruan sesuai payment_type (format seperti Midtrans sandbox). */
function chargeResponse(body: MidtransRequestBody): Record<string, unknown> {
  const base = {
    status_code: '201',
    transaction_id: crypto.randomUUID(),
    order_id: body.transaction_details.order_id,
    gross_amount: `${Number(body.transaction_details.gross_amount).toFixed(2)}`,
    payment_type: body.payment_type,
    transaction_status: 'pending',
    fraud_status: 'accept',
  };
  if (body.payment_type === 'qris') {
    return {
      ...base,
      status_message: 'QRIS transaction is created',
      qr_string: `00020101021226620014COM.GO-JEK.WWW011993600914${base.transaction_id.replace(/-/g, '').slice(0, 20)}5204581253033605802ID6304ABCD`,
      acquirer: 'gopay',
      actions: [{ name: 'generate-qr-code', method: 'GET', url: `https://api.sandbox.midtrans.com/v2/qris/${base.transaction_id}/qr-code` }],
    };
  }
  if (body.payment_type === 'bank_transfer') {
    return { ...base, status_message: 'Success, Bank Transfer transaction is created', va_numbers: [{ bank: body.bank_transfer?.bank, va_number: '12345678901' }] };
  }
  if (body.payment_type === 'permata') return { ...base, status_message: 'Success, PERMATA VA transaction is successful', permata_va_number: '8562000123456789' };
  if (body.payment_type === 'echannel') return { ...base, status_message: 'OK, Mandiri Bill transaction is successful', biller_code: '70012', bill_key: '990123456789' };
  return { status_code: '402', status_message: 'Payment channel is not activated.' };
}

/** Midtrans tiruan: Snap, Core API charge/cancel & Status API (Basic auth server key). */
async function startFakeMidtrans() {
  const state = {
    requests: [] as Tercatat<MidtransRequestBody>[],
    charges: [] as Tercatat<MidtransRequestBody>[],
    dibatalkan: [] as string[],
    status: {} as Record<string, StatusTiruan>,
    gagalBuat: false,
    signatureSalah: 0,
    nominalBeda: false,
  };
  const authOk = (req: IncomingMessage): boolean => req.headers.authorization === `Basic ${Buffer.from(`${MIDTRANS_KEY}:`).toString('base64')}`;
  const server = await jsonServer((req, raw, send) => {
    const path = String(req.url).split('?')[0];
    if (!authOk(req)) {
      state.signatureSalah += 1;
      return send(401, { error_messages: ['Access denied due to unauthorized transaction'] });
    }
    if (req.method === 'POST' && path === '/snap/v1/transactions') {
      const body = JSON.parse(raw) as MidtransRequestBody;
      state.requests.push({ body, headers: req.headers });
      if (state.gagalBuat) return send(400, { error_messages: ['transaction_details.gross_amount is not equal to the sum of item_details'] });
      const token = crypto.randomUUID();
      return send(201, { token, redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/${token}` });
    }
    if (req.method === 'POST' && path === '/v2/charge') {
      const body = JSON.parse(raw) as MidtransRequestBody;
      state.charges.push({ body, headers: req.headers });
      if (state.gagalBuat) return send(200, { status_code: '400', status_message: 'One or more parameters in the payload is invalid.' });
      const hasil = chargeResponse(body);
      if (state.nominalBeda && hasil.gross_amount) hasil.gross_amount = '1.00';
      return send(200, hasil);
    }
    const cancel = path?.match(/^\/v2\/(.+)\/cancel$/);
    if (req.method === 'POST' && cancel) {
      state.dibatalkan.push(decodeURIComponent(String(cancel[1])));
      return send(200, { status_code: '200', status_message: 'Success, transaction is canceled', transaction_status: 'cancel' });
    }
    const m = path?.match(/^\/v2\/(.+)\/status$/);
    if (req.method === 'GET' && m) {
      const invoice = decodeURIComponent(String(m[1]));
      const s = state.status[invoice];
      if (!s) return send(404, { status_code: '404', status_message: "Transaction doesn't exist." });
      return send(200, bodyMidtrans({ invoice, amount: s.amount, status: s.status, kanal: s.kanal || 'qris', transactionId: `status-${invoice}` }));
    }
    return send(404, {});
  });
  const asli = { provider: env.paymentProvider, midtrans: { ...env.midtrans } };
  env.paymentProvider = 'midtrans';
  const base = `http://127.0.0.1:${portDari(server)}`;
  Object.assign(env.midtrans, { serverKey: MIDTRANS_KEY, snapUrl: base, apiUrl: base, notificationUrl: '' });
  return {
    state,
    close: (): Promise<void> =>
      new Promise<void>((resolve) => {
        env.paymentProvider = asli.provider;
        Object.assign(env.midtrans, asli.midtrans);
        server.close(() => resolve());
      }),
  };
}

// ----------------------------------------------------------------- DOKU ---

function signatureDokuValid(req: IncomingMessage, rawBody: string, target: string): boolean {
  const expected = dokuClient.buatSignature({
    clientId: String(req.headers['client-id']),
    requestId: String(req.headers['request-id']),
    timestamp: String(req.headers['request-timestamp']),
    target,
    body: req.method === 'GET' ? undefined : rawBody,
  });
  return req.headers['client-id'] === CLIENT_ID && req.headers.signature === expected;
}

/** DOKU tiruan: /checkout/v1/payment & /orders/v1/status/:invoice. */
async function startFakeDoku() {
  const state = {
    requests: [] as Tercatat<DokuRequestBody>[],
    status: {} as Record<string, StatusTiruan>,
    gagalBuat: false,
    signatureSalah: 0,
  };
  const server = await jsonServer((req, raw, send) => {
    const path = String(String(req.url).split('?')[0]);
    if (!signatureDokuValid(req, raw, path)) {
      state.signatureSalah += 1;
      return send(401, { error_messages: ['invalid signature'] });
    }
    if (req.method === 'POST' && path === '/checkout/v1/payment') {
      const body = JSON.parse(raw) as DokuRequestBody;
      state.requests.push({ body, headers: req.headers });
      if (state.gagalBuat) return send(400, { error_messages: ['order.amount must greater than 0'] });
      const token = crypto.randomBytes(8).toString('hex');
      return send(200, {
        message: ['SUCCESS'],
        response: { payment: { token_id: token, url: `https://sandbox.doku.com/checkout-link-v2/${token}` } },
      });
    }
    const m = path.match(/^\/orders\/v1\/status\/(.+)$/);
    if (req.method === 'GET' && m) {
      const invoice = decodeURIComponent(String(m[1]));
      const s = state.status[invoice];
      if (!s) return send(404, { error_messages: ['not found'] });
      return send(200, {
        order: { invoice_number: invoice, amount: s.amount },
        transaction: { status: s.status, date: '2026-12-01T03:15:26Z', original_request_id: 'ref-status' },
        channel: { id: s.kanal || 'QRIS' },
      });
    }
    return send(404, {});
  });
  const asli = { provider: env.paymentProvider, doku: { ...env.doku } };
  env.paymentProvider = 'doku';
  Object.assign(env.doku, {
    clientId: CLIENT_ID,
    secretKey: SECRET,
    baseUrl: `http://127.0.0.1:${portDari(server)}`,
    notificationPath: '',
    metode: ['QRIS', 'VIRTUAL_ACCOUNT_BCA', 'EMONEY_OVO'],
  });
  return {
    state,
    close: (): Promise<void> =>
      new Promise<void>((resolve) => {
        env.paymentProvider = asli.provider;
        Object.assign(env.doku, asli.doku);
        server.close(() => resolve());
      }),
  };
}

// --------------------------------------------- notifikasi (netral) ---------

/** Deskripsi notifikasi; dibentuk ke format gateway aktif saat dikirim. */
export interface Notifikasi {
  invoice: string;
  amount: number;
  status: StatusUji;
  kanal: string | undefined;
}

const notifikasi = (invoice: string, amount: number, status: StatusUji = 'SUCCESS', kanal?: string): Notifikasi => ({
  invoice,
  amount,
  status,
  kanal,
});

/**
 * Kirim notifikasi bertanda tangan ke webhook gateway aktif.
 * requestId: DOKU = header Request-Id; Midtrans = transaction_id.
 */
function kirimNotifikasi(app: Express, n: Notifikasi, { requestId, salah = false }: { requestId?: string; salah?: boolean } = {}) {
  if (env.paymentProvider === 'midtrans') {
    const body = bodyMidtrans({ invoice: n.invoice, amount: n.amount, status: n.status, kanal: n.kanal || 'qris', transactionId: requestId, salah });
    return request(app).post(MIDTRANS_NOTIF_PATH).set('Content-Type', 'application/json').send(JSON.stringify(body));
  }
  const rid = requestId || crypto.randomUUID();
  const raw = JSON.stringify({
    order: { invoice_number: n.invoice, amount: n.amount },
    transaction: { type: 'SALE', status: n.status, date: '2026-12-01T03:15:26Z', original_request_id: crypto.randomUUID() },
    channel: { id: n.kanal || 'QRIS' },
  });
  const timestamp = dokuClient.timestampDoku();
  const signature = salah
    ? `HMACSHA256=${Buffer.from('palsu').toString('base64')}`
    : dokuClient.buatSignature({ clientId: CLIENT_ID, requestId: rid, timestamp, target: NOTIF_PATH, body: raw });
  return request(app)
    .post(NOTIF_PATH)
    .set({ 'Content-Type': 'application/json', 'Client-Id': CLIENT_ID, 'Request-Id': rid, 'Request-Timestamp': timestamp, Signature: signature })
    .send(raw);
}

const as = (token: string): { Authorization: string } => ({ Authorization: `Bearer ${token}` });

/** Pesan -> bayar (gateway tiruan) -> notifikasi SUCCESS. Mengembalikan pesanan & tiket. */
async function pesanLunas(
  app: Express,
  token: string,
  body: Record<string, unknown>,
  metode: string = env.paymentProvider === 'doku' ? 'QRIS' : 'other_qris',
) {
  const order = await request(app).post('/api/tiket/beli').set(as(token)).send(body);
  if (order.status !== 201) throw new Error(`Pesan gagal: ${order.status} ${JSON.stringify(order.body)}`);
  const kode: string = order.body.data.kode_pesanan;
  const bayar = await request(app).post(`/api/pesanan/${kode}/bayar`).set(as(token)).send({ metode });
  if (bayar.status !== 200) throw new Error(`Bayar gagal: ${bayar.status} ${JSON.stringify(bayar.body)}`);
  const notif = await kirimNotifikasi(app, notifikasi(bayar.body.data.pembayaran.invoice_number, bayar.body.data.total, 'SUCCESS', metode));
  if (notif.status !== 200) throw new Error(`Notifikasi gagal: ${notif.status}`);
  const status = await request(app).get(`/api/pesanan/${kode}/status`).set(as(token));
  return { kode, pesanan: status.body.data, tiket: status.body.data.tiket };
}

export { terakhir, CLIENT_ID, SECRET, NOTIF_PATH, MIDTRANS_KEY, MIDTRANS_NOTIF_PATH, signatureMidtrans, bodyMidtrans, jamBukaHariIni, startFakeMidtrans, startFakeDoku, kirimNotifikasi, notifikasi, pesanLunas, as };
