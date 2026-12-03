import http from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resetDatabase, newApp, request, pool, query } from './helpers';
import { createApp } from '../app';
import { env } from '../config/env';

const app = newApp();
let stub: http.Server;
let stubUrl: string;
let stubBehavior: (res: ServerResponse) => void;
let lastRequest: { headers: IncomingHttpHeaders; url: string | undefined; body: unknown };

beforeAll(async () => {
  await resetDatabase();
  await query("INSERT INTO tempat_wisata (nama_tempat, deskripsi) VALUES ('Kopi Lonceng', 'Kedai')");
  // Stub AI Service: meniru kontrak backend-ai POST /v1/route-suggestion.
  stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk;
    });
    req.on('end', () => {
      lastRequest = { headers: req.headers, url: req.url, body: JSON.parse(body || '{}') };
      stubBehavior(res);
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => stub.close(() => resolve()));
  await pool.end();
});

afterEach(() => {
  env.ai.serviceUrl = '';
  env.ai.serviceKey = '';
  env.ai.timeoutMs = 10000;
});

const useStub = (behavior: (res: ServerResponse) => void): void => {
  stubBehavior = behavior;
  env.ai.serviceUrl = stubUrl;
  env.ai.serviceKey = 'k'.repeat(40);
};

test('tanpa AI Service: fallback 3 langkah + field lama tetap ada', async () => {
  const res = await request(app).post('/api/ai/gemini-route').send({ nama_tempat: 'Kopi Lonceng', jarak: '120m' });
  expect(res.status).toBe(200);
  expect(res.body.data.sumber).toBe('fallback');
  expect(res.body.saran_langkah).toMatch(/^1\. Kopi Lonceng \(120m\)/);
  expect(res.body.nama_tempat_tujuan).toBe('Kopi Lonceng');
});

test('AI Service sukses: kunci internal dikirim & konteks tempat dari DB', async () => {
  useStub((res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: { saran_langkah: '1. A\n2. B\n3. C' } }));
  });
  const res = await request(app).post('/api/ai/gemini-route').send({ nama_tempat: 'Kopi Lonceng', kategori: 'Kuliner' });
  expect(res.body.data).toMatchObject({ sumber: 'ai', saran_langkah: '1. A\n2. B\n3. C' });
  expect(lastRequest.url).toBe('/v1/route-suggestion');
  expect(lastRequest.headers['x-internal-key']).toBe('k'.repeat(40));
  expect(lastRequest.body).toMatchObject({ nama_tempat: 'Kopi Lonceng', kategori: 'Kuliner', daftar_tempat: ['Kopi Lonceng'] });
});

test('AI Service error 5xx: fallback, tetap 200 ke client', async () => {
  useStub((res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: { code: 'AI_UNAVAILABLE' } }));
  });
  const res = await request(app).post('/api/ai/gemini-route').send({});
  expect(res.status).toBe(200);
  expect(res.body.data.sumber).toBe('fallback');
});

test('AI Service timeout: fallback', async () => {
  env.ai.timeoutMs = 200;
  useStub(() => {
    /* tidak pernah membalas */
  });
  env.ai.timeoutMs = 200;
  const started = Date.now();
  const res = await request(app).post('/api/ai/gemini-route').send({ nama_tempat: 'Kopi Lonceng' });
  expect(res.body.data.sumber).toBe('fallback');
  expect(Date.now() - started).toBeLessThan(3000);
});

test('input AI divalidasi (panjang dibatasi)', async () => {
  const res = await request(app).post('/api/ai/gemini-route').send({ nama_tempat: 'x'.repeat(500) });
  expect(res.status).toBe(400);
});

test('rate limit endpoint AI', async () => {
  const limited = createApp({ rateLimits: { ai: { windowMs: 60000, limit: 2 } } });
  await request(limited).post('/api/ai/gemini-route').send({});
  await request(limited).post('/api/ai/gemini-route').send({});
  const res = await request(limited).post('/api/ai/gemini-route').send({});
  expect(res.status).toBe(429);
  expect(res.body.error.code).toBe('RATE_LIMITED');
});
