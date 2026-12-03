import { z } from 'zod';
import * as telepon from '../utils/telepon';

/** String wajib, di-trim, dengan pesan berbahasa Indonesia. */
const teks = (label: string, { min = 1, max = 255 }: { min?: number; max?: number } = {}) =>
  z
    .string({
      error: (issue) =>
        issue.input === undefined || issue.input === null
          ? `${label} wajib diisi.`
          : `${label} harus berupa teks.`,
    })
    .trim()
    .min(min, min <= 1 ? `${label} wajib diisi.` : `${label} minimal ${min} karakter.`)
    .max(max, `${label} maksimal ${max} karakter.`);

/** String opsional; string kosong dianggap null. */
const teksOpsional = (label: string, { max = 255 }: { max?: number } = {}) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    z
      .string({ error: `${label} harus berupa teks.` })
      .trim()
      .max(max, `${label} maksimal ${max} karakter.`)
      .nullable()
      .optional(),
  );

const idParam = (label = 'ID') =>
  z.coerce
    .number({ error: `${label} tidak valid.` })
    .int(`${label} tidak valid.`)
    .positive(`${label} tidak valid.`);

const kodeTiket = z
  .string()
  .trim()
  .min(3, 'Kode tiket tidak valid.')
  .max(50, 'Kode tiket tidak valid.')
  .regex(/^[A-Za-z0-9-]+$/, 'Kode tiket tidak valid.');

const tanggal = (label: string) =>
  z
    .string({ error: `${label} wajib diisi.` })
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} harus berformat YYYY-MM-DD.`)
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
    }, `${label} tidak valid.`);

const koordinat = (label: string, min: number, max: number) =>
  z.preprocess(
    (value) => (value === '' || value === undefined ? null : value),
    z.coerce
      .number({ error: `${label} tidak valid.` })
      .min(min, `${label} tidak valid.`)
      .max(max, `${label} tidak valid.`)
      .nullable(),
  );

const statusAktif = z.enum(['Aktif', 'Nonaktif'], { error: 'Status harus Aktif atau Nonaktif.' });

const pagination = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const typoDomains = ['gnail.com', 'gmal.com', 'yaho.com', 'gmil.com', 'gamil.com'];

const email = z
  .string({ error: 'Email wajib diisi.' })
  .trim()
  .toLowerCase()
  .max(100, 'Email maksimal 100 karakter.')
  .regex(emailRegex, 'Format email tidak valid.')
  .refine((value) => !typoDomains.includes(String(value.split('@')[1])), 'Email sepertinya salah ketik. Maksudnya gmail.com?');

// Nomor internasional berkode negara, divalidasi libphonenumber (utils/telepon).
// Hasil: format E.164 (mis. +628123456789). Klasifikasi LOKAL/TURIS ditentukan
// server dari nomor ini — nilai jenis dari client tidak pernah dipercaya.
const nomorTelepon = z.string({ error: 'Nomor telepon wajib diisi.' }).transform((value, ctx) => {
  const hasil = telepon.analisis(value);
  if (!hasil.ok) {
    ctx.addIssue({ code: 'custom', message: hasil.pesan });
    return z.NEVER;
  }
  return hasil.nomor;
});

// Sama dengan aturan Flutter (Validators.newPassword): min 8, huruf + angka.
// Maks 72 byte karena batas bcrypt.
const kataSandiBaru = z
  .string({ error: 'Kata sandi wajib diisi.' })
  .min(8, 'Kata sandi minimal 8 karakter.')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Kata sandi terlalu panjang.')
  .refine((value) => /[A-Za-z]/.test(value) && /[0-9]/.test(value), 'Kata sandi harus mengandung huruf dan angka.');

export { z, teks, teksOpsional, idParam, kodeTiket, tanggal, koordinat, statusAktif, pagination, email, nomorTelepon, kataSandiBaru };
