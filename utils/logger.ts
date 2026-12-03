// Logger sederhana. Jangan pernah mengirim password, token, API key,
// header Authorization, atau body request ke fungsi-fungsi ini.
import { env } from '../config/env';

type Level = 'info' | 'warn' | 'error';

const write = (level: Level, message: string, meta?: unknown): void => {
  if (env.isTest && level !== 'error') return;
  const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}`;
  const out = level === 'error' || level === 'warn' ? console.error : console.log;
  if (meta !== undefined) out(line, meta);
  else out(line);
};

const info = (message: string, meta?: unknown): void => write('info', message, meta);
const warn = (message: string, meta?: unknown): void => write('warn', message, meta);
const error = (message: string, meta?: unknown): void => write('error', message, meta);

export { info, warn, error };
