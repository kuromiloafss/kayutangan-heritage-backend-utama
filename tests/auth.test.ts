import { resetDatabase, createUser, login, newApp, request, query, pool, PASSWORD } from './helpers';

const app = newApp();

beforeAll(resetDatabase);
afterAll(() => pool.end());

describe('POST /api/auth/register', () => {
  test('mendaftarkan pengunjung baru dan tidak mengembalikan kata sandi', async () => {
    const res = await request(app).post('/api/auth/register').send({
      nama_lengkap: 'Budi Santoso',
      email: 'Budi@Example.com',
      nomor_telepon: '+62 812-3456-7890',
      kata_sandi: 'Rahasia123',
      role: 'admin', // harus diabaikan
      jenis_pengguna: 'TURIS', // dari client: harus diabaikan
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ success: true, data: { email: 'budi@example.com', role: 'pengunjung', jenis_pengguna: 'LOKAL' } });
    expect(JSON.stringify(res.body)).not.toMatch(/kata_sandi|Rahasia123/);
    const [row] = await query("SELECT role, nomor_telepon, jenis_pengguna, kata_sandi FROM users WHERE email = 'budi@example.com'");
    expect(row.role).toBe('pengunjung');
    expect(row.nomor_telepon).toBe('+6281234567890'); // dinormalisasi E.164
    expect(row.jenis_pengguna).toBe('LOKAL');
    expect(row.kata_sandi).toMatch(/^\$2[aby]\$/);
  });

  test('menolak email yang sudah terdaftar dengan 409', async () => {
    const res = await request(app).post('/api/auth/register').send({
      nama_lengkap: 'Budi Lagi',
      email: 'budi@example.com',
      nomor_telepon: '+6281234567891',
      kata_sandi: 'Rahasia123',
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ success: false, error: { code: 'CONFLICT' } });
  });

  test('validasi input mengembalikan 400 dengan detail per field', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: 'x@gnail.com', kata_sandi: '123' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(res.body.error.fields)).toEqual(
      expect.arrayContaining(['nama_lengkap', 'email', 'nomor_telepon', 'kata_sandi']),
    );
  });
});

describe('klasifikasi LOKAL/TURIS otomatis dari kode negara (server)', () => {
  const daftar = (email: string, nomor: string) =>
    request(app).post('/api/auth/register').send({ nama_lengkap: 'Pengguna Uji', email, nomor_telepon: nomor, kata_sandi: 'Rahasia123' });

  test.each([
    ['+628123456789', 'LOKAL', '+628123456789'],
    ['+60123456789', 'TURIS', '+60123456789'], // Malaysia
    ['+6591234567', 'TURIS', '+6591234567'], // Singapura
    ['+447123456789', 'TURIS', '+447123456789'], // Inggris
    ['+61 412 345 678', 'TURIS', '+61412345678'], // Australia (dinormalisasi)
    ['00628123456780', 'LOKAL', '+628123456780'], // awalan 00 -> +
  ])('nomor %s -> %s', async (nomor, jenis, tersimpan) => {
    const email = `u${Math.random().toString(36).slice(2, 8)}@example.com`;
    const res = await daftar(email, nomor);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ jenis_pengguna: jenis, role: 'pengunjung', nomor_telepon: tersimpan });
  });

  test.each([
    ['081234567890', /kode negara/], // tanpa kode negara
    ['+44712345678', /tidak valid untuk kode negara \+44/], // panjang salah
    ['+62812', /tidak valid untuk kode negara \+62/],
    ['+999123456789', /Kode negara .*tidak dikenali|tidak valid/],
    ['+62abc12345678', /hanya boleh berisi angka/],
  ])('nomor tidak valid %s ditolak (tidak dianggap turis)', async (nomor, pesan) => {
    const res = await daftar(`x${Math.random().toString(36).slice(2, 8)}@example.com`, nomor);
    expect(res.status).toBe(400);
    expect(res.body.error.fields.nomor_telepon).toMatch(pesan);
  });

  test('ganti nomor -> klasifikasi ikut berubah; role tetap; tiket/riwayat tetap milik user', async () => {
    await daftar('pindah@example.com', '+628123450099');
    const token = await login(app, 'pindah@example.com', 'Rahasia123');
    const auth = { Authorization: `Bearer ${token}` };
    const [{ id }] = await query<{ id: number }[]>("SELECT id FROM users WHERE email = 'pindah@example.com'");
    await query(
      `INSERT INTO tiket (user_id, kode_tiket, nama_pengunjung, tanggal_kunjungan, waktu_kunjungan, kategori_pengunjung,
                          jumlah_tiket, total_harga, status_pembayaran, status_tiket)
       VALUES (?, 'KH-PINDAH-1', 'Pindah', '2026-12-01', '09:00:00', 'Lokal', 1, 5000, 'Berhasil', 'Aktif')`,
      [id],
    );
    const tidakValid = await request(app).put('/api/users/me').set(auth).send({ nomor_telepon: '0812999' });
    expect(tidakValid.status).toBe(400);
    const ubah = await request(app).put('/api/users/me').set(auth).send({ nomor_telepon: '+60 12-345 6780' });
    expect(ubah.status).toBe(200);
    expect(ubah.body.data).toMatchObject({ nomor_telepon: '+60123456780', jenis_pengguna: 'TURIS', role: 'pengunjung' });
    const me = await request(app).get('/api/auth/me').set(auth);
    expect(me.body.data).toMatchObject({ jenis_pengguna: 'TURIS', role: 'pengunjung' });
    // Tiket lama tetap milik user (kepemilikan berdasarkan id, bukan nomor).
    const [{ n }] = await query("SELECT COUNT(*) n FROM tiket WHERE user_id = ? AND kode_tiket = 'KH-PINDAH-1'", [id]);
    expect(n).toBe(1);
    // Login dengan nomor baru.
    const viaNomor = await request(app).post('/api/auth/login').send({ identifier: '+60123456780', kata_sandi: 'Rahasia123' });
    expect(viaNomor.body.data.user).toMatchObject({ email: 'pindah@example.com', jenis_pengguna: 'TURIS' });
  });

  test('admin tetap admin (klasifikasi bukan role)', async () => {
    await createUser({ email: 'adm-turis@example.com', role: 'admin', telepon: '+6591234560' });
    const res = await request(app).post('/api/auth/login').send({ identifier: 'adm-turis@example.com', kata_sandi: PASSWORD });
    expect(res.body.data.user).toMatchObject({ role: 'admin', jenis_pengguna: 'TURIS' });
  });
});

describe('POST /api/auth/login', () => {
  beforeAll(async () => {
    await createUser({ email: 'sari@example.com', telepon: '085700001111' });
    await createUser({ email: 'nonaktif@example.com', status: 'Nonaktif' });
  });

  test('login dengan email (field lama `email`) mengembalikan token & role', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'SARI@example.com', kata_sandi: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ token_type: 'Bearer', user: { email: 'sari@example.com', role: 'pengunjung' } });
    expect(typeof res.body.data.token).toBe('string');
    expect(res.body.data.expires_in).toBe(3600);
  });

  test('login dengan nomor telepon (akun lama 08… bisa masuk dengan 08… atau +62…; diklasifikasikan LOKAL)', async () => {
    const res = await request(app).post('/api/auth/login').send({ identifier: '0857-0000-1111', kata_sandi: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ email: 'sari@example.com', jenis_pengguna: 'LOKAL' });
    const intl = await request(app).post('/api/auth/login').send({ identifier: '+62 857 0000 1111', kata_sandi: PASSWORD });
    expect(intl.status).toBe(200);
    expect(intl.body.data.user.email).toBe('sari@example.com');
  });

  test('pesan gagal seragam untuk email tak dikenal & kata sandi salah', async () => {
    const unknown = await request(app).post('/api/auth/login').send({ email: 'tidakada@example.com', kata_sandi: PASSWORD });
    const wrong = await request(app).post('/api/auth/login').send({ email: 'sari@example.com', kata_sandi: 'salah123' });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.message).toBe(wrong.body.message);
  });

  test('akun nonaktif ditolak 403', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'nonaktif@example.com', kata_sandi: PASSWORD });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/auth/me & profil', () => {
  test('tanpa token -> 401', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  test('token palsu -> 401', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', 'Bearer abc.def.ghi');
    expect(res.status).toBe(401);
  });

  test('akun yang dinonaktifkan setelah login langsung ditolak', async () => {
    const id = await createUser({ email: 'akan-nonaktif@example.com' });
    const token = await login(app, 'akan-nonaktif@example.com');
    await query("UPDATE users SET status_akun = 'Nonaktif' WHERE id = ?", [id]);
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  test('ubah profil & kata sandi', async () => {
    const token = await login(app, 'sari@example.com');
    const auth = { Authorization: `Bearer ${token}` };

    const update = await request(app)
      .put('/api/users/me')
      .set(auth)
      .send({ nama_lengkap: 'Sari Wulandari', domisili: 'Malang', tanggal_lahir: '2001-05-17', role: 'admin' });
    expect(update.status).toBe(200);
    expect(update.body.data).toMatchObject({ nama_lengkap: 'Sari Wulandari', domisili: 'Malang', tanggal_lahir: '2001-05-17', role: 'pengunjung' });

    const wrongOld = await request(app).put('/api/users/me/kata-sandi').set(auth).send({ kata_sandi_lama: 'salah', kata_sandi_baru: 'BaruSekali9' });
    expect(wrongOld.status).toBe(400);

    const change = await request(app).put('/api/users/me/kata-sandi').set(auth).send({ kata_sandi_lama: PASSWORD, kata_sandi_baru: 'BaruSekali9' });
    expect(change.status).toBe(200);
    await expect(login(app, 'sari@example.com', 'BaruSekali9')).resolves.toEqual(expect.any(String));
  });
});
