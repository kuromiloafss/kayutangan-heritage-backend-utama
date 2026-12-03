import { rateLimit } from 'express-rate-limit';
import type { RateLimitRequestHandler } from 'express-rate-limit';
import { fail } from '../utils/response';

export interface LimitConfig {
  windowMs: number;
  limit: number;
}

export type LimiterName = 'global' | 'login' | 'register' | 'ai' | 'upload' | 'routing' | 'pencarian';
export type Limiters = Record<LimiterName, RateLimitRequestHandler>;

const DEFAULT_LIMITS: Record<LimiterName, LimitConfig> = {
  global: { windowMs: 15 * 60 * 1000, limit: 600 },
  // Default 10/15 menit; dapat dinaikkan untuk uji otomatis lewat RATE_LIMIT_LOGIN_MAX.
  login: { windowMs: 15 * 60 * 1000, limit: Number.parseInt(process.env.RATE_LIMIT_LOGIN_MAX ?? '', 10) || 10 },
  register: { windowMs: 60 * 60 * 1000, limit: 10 },
  ai: { windowMs: 60 * 1000, limit: 20 },
  upload: { windowMs: 15 * 60 * 1000, limit: 60 },
  routing: { windowMs: 60 * 1000, limit: 30 },
  // Pencarian peta (debounce di client) & tempat terdekat.
  pencarian: { windowMs: 60 * 1000, limit: 90 },
};

function build({ windowMs, limit }: LimitConfig, message: string): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => fail(res, 429, 'RATE_LIMITED', message),
  });
}

/** Membuat set limiter per instance app (override dipakai di test). */
function createLimiters(overrides: Partial<Record<LimiterName, LimitConfig>> = {}): Limiters {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  return {
    global: build(limits.global, 'Terlalu banyak permintaan. Coba lagi nanti.'),
    login: build(limits.login, 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.'),
    register: build(limits.register, 'Terlalu banyak pendaftaran. Coba lagi nanti.'),
    ai: build(limits.ai, 'Terlalu banyak permintaan AI. Coba lagi sebentar lagi.'),
    upload: build(limits.upload, 'Terlalu banyak unggahan. Coba lagi nanti.'),
    routing: build(limits.routing, 'Terlalu banyak permintaan rute. Coba lagi sebentar lagi.'),
    pencarian: build(limits.pencarian, 'Terlalu banyak pencarian. Coba lagi sebentar lagi.'),
  };
}

export { createLimiters, DEFAULT_LIMITS };
