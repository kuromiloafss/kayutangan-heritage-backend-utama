import jwt from 'jsonwebtoken';
import { createApp } from '../app';
import { signAccessToken } from '../services/tokenService';
import * as tempatModel from '../models/tempatModel';
import { resetDatabase, createUser, newApp, request, pool } from './helpers';

const app = newApp();

beforeAll(resetDatabase);
afterAll(() => pool.end());

test('header keamanan helmet aktif & x-powered-by disembunyikan', async () => {
  const res = await request(app).get('/health');
  expect(res.status).toBe(200);
  expect(res.headers['x-powered-by']).toBeUndefined();
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['strict-transport-security']).toBeDefined();
});

test('CORS hanya untuk origin yang diizinkan', async () => {
  const allowed = await request(app).get('/api/kategori').set('Origin', 'http://localhost:3001');
  expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3001');
  const denied = await request(app).get('/api/kategori').set('Origin', 'https://evil.example');
  expect(denied.headers['access-control-allow-origin']).toBeUndefined();
});

test('endpoint tidak dikenal -> 404 dengan format standar', async () => {
  const res = await request(app).get('/api/tidak-ada');
  expect(res.status).toBe(404);
  expect(res.body).toEqual({ success: false, message: expect.any(String), error: { code: 'NOT_FOUND' } });
});

test('JSON rusak -> 400, bukan 500', async () => {
  const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
});

test('body terlalu besar ditolak', async () => {
  const res = await request(app).post('/api/auth/login').send({ email: 'a@b.com', kata_sandi: 'x'.repeat(200 * 1024) });
  expect(res.status).toBe(413);
});

test('path traversal pada /uploads ditolak', async () => {
  const res = await request(app).get('/uploads/..%2f..%2f.env');
  expect([400, 403, 404]).toContain(res.status);
  expect(res.text).not.toMatch(/JWT_SECRET|DB_PASSWORD/);
});

test('rate limit login', async () => {
  const limited = createApp({ rateLimits: { login: { windowMs: 60000, limit: 3 } } });
  await createUser({ email: 'rl@example.com' });
  for (let i = 0; i < 3; i += 1) {
    await request(limited).post('/api/auth/login').send({ email: 'rl@example.com', kata_sandi: 'salah123' });
  }
  const res = await request(limited).post('/api/auth/login').send({ email: 'rl@example.com', kata_sandi: 'salah123' });
  expect(res.status).toBe(429);
});

test('token yang ditandatangani secret lain ditolak', async () => {
  const id = await createUser({ email: 'forge@example.com' });
  const forged = jwt.sign({ role: 'admin' }, 'secret-lain-yang-juga-panjangnya-lebih-dari-32', {
    subject: String(id),
    issuer: 'kayutangan-heritage-api',
  });
  const res = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${forged}`);
  expect(res.status).toBe(401);
});

test('role di dalam token tidak dipercaya: role dibaca ulang dari DB', async () => {
  const id = await createUser({ email: 'escalate@example.com' });
  const token = signAccessToken({ id, role: 'admin' }); // klaim admin, padahal DB pengunjung
  const res = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${token}`);
  expect(res.status).toBe(403);
});

test('error internal tidak membocorkan detail', async () => {
  const broken = createApp();
  const listSpy = jest.spyOn(tempatModel, 'list').mockImplementation(async () => {
    const error = Object.assign(new Error("ER_NO_SUCH_TABLE: Table 'kayutangan.tempat_wisata' doesn't exist"), {
      code: 'ER_NO_SUCH_TABLE',
    });
    throw error;
  });
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const res = await request(broken).get('/api/tempat');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/ER_NO_SUCH_TABLE|tempat_wisata/);
  } finally {
    listSpy.mockRestore();
    spy.mockRestore();
  }
});
