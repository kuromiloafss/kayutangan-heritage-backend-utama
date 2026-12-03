// Webhook payment gateway (tanpa JWT; diverifikasi signature masing-masing).
import type { RequestHandler } from 'express';
import { env } from '../config/env';
import * as pesananService from '../services/pesananService';

// POST /api/pembayaran/doku/notifikasi
export const notifikasiDoku: RequestHandler = async (req, res) => {
  const target = env.doku.notificationPath || req.originalUrl.split('?')[0];
  const { status, hasil } = await pesananService.prosesNotifikasi({
    headers: req.headers,
    rawBody: req.rawBody || Buffer.alloc(0),
    target,
  });
  // DOKU hanya membutuhkan HTTP 2xx; isi respons tidak memuat data sensitif.
  res.status(status).json({ success: status < 300, message: hasil });
};

// POST /api/pembayaran/midtrans/notifikasi
export const notifikasiMidtrans: RequestHandler = async (req, res) => {
  const { status, hasil } = await pesananService.prosesNotifikasiMidtrans(req.body || {});
  // Midtrans hanya membutuhkan HTTP 2xx agar tidak mengirim ulang.
  res.status(status).json({ success: status < 300, message: hasil });
};
