// Membuat akun admin pertama (atau menaikkan akun yang ada menjadi admin).
// Kredensial dibaca dari .env, tidak pernah dari kode:
//   ADMIN_SEED_EMAIL, ADMIN_SEED_PASSWORD, ADMIN_SEED_NAME, ADMIN_SEED_PHONE
// Jalankan: npm run seed:admin
import bcrypt from 'bcrypt';
import { env } from '../config/env';
import { pool, query, sqlErrorCode } from '../config/db';
import type { ResultSetHeader } from '../config/db';
import { kataSandiBaru, email as emailSchema } from '../validators/common';

async function main(): Promise<void> {
  const email = process.env.ADMIN_SEED_EMAIL;
  const password = process.env.ADMIN_SEED_PASSWORD;
  const nama = process.env.ADMIN_SEED_NAME || 'Admin Kayutangan';
  const telepon = (process.env.ADMIN_SEED_PHONE || '').replace(/[\s-]/g, '');

  const emailResult = emailSchema.safeParse(email || '');
  if (!emailResult.success) throw new Error('ADMIN_SEED_EMAIL belum diisi / tidak valid.');
  const passwordResult = kataSandiBaru.safeParse(password || '');
  if (!passwordResult.success) {
    throw new Error(`ADMIN_SEED_PASSWORD tidak valid: ${passwordResult.error.issues[0]?.message}`);
  }

  const [existing] = await Promise.all([query<{ id: number }[]>('SELECT id FROM users WHERE LOWER(email) = ?', [emailResult.data])]);
  const ada = existing[0];
  if (ada) {
    await query<ResultSetHeader>("UPDATE users SET role = 'admin', status_akun = 'Aktif' WHERE id = ?", [ada.id]);
    console.log(`Akun ${emailResult.data} dijadikan admin (kata sandi tidak diubah).`);
    return;
  }
  if (!/^\+?[0-9]{9,15}$/.test(telepon)) throw new Error('ADMIN_SEED_PHONE belum diisi / tidak valid.');
  const hash = await bcrypt.hash(passwordResult.data, 12);
  await query<ResultSetHeader>(
    "INSERT INTO users (nama_lengkap, email, nomor_telepon, kata_sandi, role, status_akun) VALUES (?, ?, ?, ?, 'admin', 'Aktif')",
    [nama, emailResult.data, telepon, hash],
  );
  console.log(`Admin ${emailResult.data} berhasil dibuat di database ${env.db.database}.`);
}

main()
  .catch((error: unknown) => {
    console.error(`Seed admin gagal: ${sqlErrorCode(error) || ''} ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
