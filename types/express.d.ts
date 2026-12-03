// Field tambahan pada Request Express yang diisi middleware backend ini.
import type { AuthUser } from '../models/userModel';

declare global {
  namespace Express {
    interface Request {
      /** Pengguna login (diisi middleware `authenticate` / `optionalAuth`). */
      user?: AuthUser;
      /** Hasil validasi zod (diisi middleware `validate`). */
      validated?: { params?: unknown; query?: unknown; body?: unknown };
      /** Body mentah webhook DOKU (untuk verifikasi Digest). */
      rawBody?: Buffer;
    }
  }
}

export {};
