// Firebase Cloud Messaging (server side). Bila service account belum
// dikonfigurasi, pengiriman dilewati tanpa menggagalkan request.
// Payload `data` mengikuti kontrak Flutter (NotificationPayload):
//   { type: 'ticket' | 'payment' | 'place' | 'general', target_id: '<id>' }
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env';
import * as logger from '../utils/logger';
import * as perangkatModel from '../models/perangkatModel';
import { PROJECT_ROOT } from '../utils/paths';
import type { Messaging } from 'firebase-admin/messaging';

export type TipeNotifikasi = 'ticket' | 'payment' | 'place' | 'general';

export interface Notifikasi {
  title: string;
  body: string;
  type?: TipeNotifikasi;
  targetId?: string | number | null;
}

export interface HasilKirim {
  sent: number;
  skipped: boolean;
  error?: boolean;
}

const pesanError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let messaging: Messaging | null = null;
let initialized = false;

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

function getMessaging(): Messaging | null {
  if (initialized) return messaging;
  initialized = true;
  const accountPath = env.firebase.serviceAccountPath;
  if (!accountPath) {
    logger.info('FCM nonaktif: FIREBASE_SERVICE_ACCOUNT_PATH belum diisi.');
    return null;
  }
  const resolved = path.resolve(PROJECT_ROOT, accountPath);
  if (!fs.existsSync(resolved)) {
    logger.warn('FCM nonaktif: file service account tidak ditemukan.');
    return null;
  }
  try {
    // Dimuat lazy agar server tetap ringan bila FCM tidak dipakai.
    const admin = require('firebase-admin') as typeof import('firebase-admin');
    const credential = admin.credential.cert(JSON.parse(fs.readFileSync(resolved, 'utf8')));
    const app = admin.apps.length ? admin.app() : admin.initializeApp({ credential });
    messaging = app.messaging();
    logger.info('FCM aktif.');
  } catch (error) {
    logger.error('Inisialisasi FCM gagal', pesanError(error));
    messaging = null;
  }
  return messaging;
}

/**
 * Kirim notifikasi ke semua perangkat milik user.
 * Tidak pernah melempar error: kegagalan notifikasi tidak boleh membatalkan
 * transaksi bisnis (mis. verifikasi pembayaran).
 */
async function sendToUser(
  userId: number | null | undefined,
  { title, body, type = 'general', targetId }: Notifikasi,
): Promise<HasilKirim> {
  try {
    const client = getMessaging();
    if (!client || !userId) return { sent: 0, skipped: true };
    const tokens = await perangkatModel.tokensForUser(userId);
    if (tokens.length === 0) return { sent: 0, skipped: false };

    const response = await client.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: { type, target_id: targetId ? String(targetId) : '' },
      android: { priority: 'high' },
    });
    const invalid: string[] = [];
    response.responses.forEach((item, index) => {
      const token = tokens[index];
      if (!item.success && item.error && INVALID_TOKEN_CODES.has(item.error.code) && token !== undefined) invalid.push(token);
    });
    await perangkatModel.removeTokens(invalid);
    return { sent: response.successCount, skipped: false };
  } catch (error) {
    logger.error('Pengiriman FCM gagal', pesanError(error));
    return { sent: 0, skipped: false, error: true };
  }
}

export { sendToUser };
