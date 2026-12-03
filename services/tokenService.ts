import jwt from 'jsonwebtoken';
import type { JwtPayload, SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import type { Role } from '../models/userModel';

const ALGORITHM = 'HS256';
const ISSUER = 'kayutangan-heritage-api';

/** Isi token akses: `sub` = id user, `role` = role saat login. */
export interface AccessTokenPayload extends JwtPayload {
  role?: Role;
}

function signAccessToken(user: { id: number; role: Role }): string {
  return jwt.sign({ role: user.role }, env.jwt.secret, {
    algorithm: ALGORITHM,
    // Format "24h" / "7d" / detik, dari JWT_EXPIRES_IN.
    expiresIn: env.jwt.expiresIn as NonNullable<SignOptions['expiresIn']>,
    issuer: ISSUER,
    subject: String(user.id),
  });
}

/** Melempar error bila token tidak valid / kedaluwarsa. */
function verifyAccessToken(token: string): AccessTokenPayload {
  const payload = jwt.verify(token, env.jwt.secret, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
  });
  // Token kita selalu berisi objek JSON; string payload dianggap tidak valid.
  if (typeof payload === 'string') throw new jwt.JsonWebTokenError('invalid payload');
  return payload;
}

/** Masa berlaku token (detik) untuk diinformasikan ke client. */
function accessTokenTtlSeconds(token: string): number | null {
  const decoded = jwt.decode(token);
  return decoded && typeof decoded !== 'string' && decoded.exp && decoded.iat ? decoded.exp - decoded.iat : null;
}

export { signAccessToken, verifyAccessToken, accessTokenTtlSeconds };
