import { query } from '../config/db';
import type { ResultSetHeader } from '../config/db';

export type Platform = 'android' | 'ios' | 'web';

/** Daftarkan / pindahkan token FCM ke user yang sedang login. */
async function upsert(userId: number, token: string, platform: Platform): Promise<void> {
  await query<ResultSetHeader>(
    `INSERT INTO perangkat_fcm (user_id, token, platform) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), platform = VALUES(platform), updated_at = NOW()`,
    [userId, token, platform],
  );
}

async function removeForUser(userId: number, token: string): Promise<boolean> {
  const result = await query<ResultSetHeader>('DELETE FROM perangkat_fcm WHERE user_id = ? AND token = ?', [userId, token]);
  return result.affectedRows > 0;
}

async function tokensForUser(userId: number): Promise<string[]> {
  const rows = await query<{ token: string }[]>('SELECT token FROM perangkat_fcm WHERE user_id = ?', [userId]);
  return rows.map((row) => row.token);
}

async function removeTokens(tokens: string[]): Promise<void> {
  if (tokens.length === 0) return;
  const placeholders = tokens.map(() => '?').join(', ');
  await query<ResultSetHeader>(`DELETE FROM perangkat_fcm WHERE token IN (${placeholders})`, tokens);
}

export { upsert, removeForUser, tokensForUser, removeTokens };
