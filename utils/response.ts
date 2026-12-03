// Format respons standar untuk seluruh endpoint (dipakai Flutter & Web):
//   sukses: { success: true,  message, data, ...legacy }
//   gagal : { success: false, message, error: { code, fields? } }
//
// `legacy` berisi field lama di level atas (mis. kode_tiket, saran_langkah)
// yang dipertahankan sementara agar client lama tidak rusak saat transisi.
import type { Response } from 'express';
import type { ErrorFields } from './AppError';

export interface OkOptions {
  message?: string;
  status?: number;
  legacy?: Record<string, unknown>;
}

export interface ApiErrorBody {
  success: false;
  message: string;
  error: { code: string; fields?: ErrorFields };
}

function ok(res: Response, data: unknown = null, { message = 'OK', status = 200, legacy }: OkOptions = {}): void {
  res.status(status).json({ success: true, message, data, ...(legacy || {}) });
}

function created(res: Response, data: unknown = null, options: Omit<OkOptions, 'status'> = {}): void {
  ok(res, data, { status: 201, ...options });
}

function fail(res: Response, status: number, code: string, message: string, fields?: ErrorFields): void {
  const error: ApiErrorBody['error'] = { code };
  if (fields && Object.keys(fields).length > 0) error.fields = fields;
  res.status(status).json({ success: false, message, error } satisfies ApiErrorBody);
}

export { ok, created, fail };
