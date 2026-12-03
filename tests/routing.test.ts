import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resetDatabase, createUser, login, newApp, request, pool } from './helpers';
import { env } from '../config/env';
import * as routingService from '../services/routingService';

const app = newApp();
let stub: http.Server;
let base: string;
let behavior: (req: IncomingMessage, res: ServerResponse) => void;
let lastUrl: URL;
let hits = 0;
// Fitur Maps butuh login + tiket valid; admin tidak dibatasi (akses tiket diuji di tiket.test.js).
let peta: Record<string, string>;

const GEOMETRY = [
  [112.6308, -7.9826],
  [112.6307, -7.9824],
  [112.6304, -7.9823],
  [112.6302, -7.9821],
];

beforeAll(async () => {
  await resetDatabase();
  await createUser({ email: 'admin-peta@example.com', role: 'admin' });
  peta = { Authorization: `Bearer ${await login(app, 'admin-peta@example.com')}` };
  stub = http.createServer((req, res) => {
    hits += 1;
    lastUrl = new URL(String(req.url), 'http://stub');
    behavior(req, res);
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
});

beforeEach(() => {
  routingService._clearCache();
  env.routing.provider = 'auto';
  env.routing.geoapifyKey = '';
  env.routing.osrmFootUrl = `${base}/foot`;
  env.routing.osrmCarUrl = `${base}/car`;
  env.routing.geoapifyUrl = `${base}/geoapify`;
  env.routing.timeoutMs = 2000;
  behavior = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 'Ok', routes: [{ distance: 131.6, duration: 105.2, geometry: { type: 'LineString', coordinates: GEOMETRY } }] }));
  };
});

afterAll(async () => {
  await new Promise<void>((resolve) => stub.close(() => resolve()));
  await pool.end();
});

const TITIK = '-7.9826,112.6308;-7.9821,112.6302';

test('rute jalan kaki: geometri jalan lengkap (lat,lng), jarak & durasi dari provider', async () => {
  const res = await request(app).get(`/api/routing?mode=jalan&titik=${TITIK}`).set(peta);
  expect(res.status).toBe(200);
  expect(res.body.data).toMatchObject({ mode: 'jalan', jarak_meter: 132, durasi_detik: 105, sumber: 'osrm' });
  // Bukan garis lurus 2 titik: seluruh geometri dari provider dikembalikan.
  expect(res.body.data.geometri).toHaveLength(4);
  expect(res.body.data.geometri[0]).toEqual([-7.9826, 112.6308]);
  expect(lastUrl.pathname).toBe('/foot/route/v1/foot/112.6308,-7.9826;112.6302,-7.9821');
  expect(lastUrl.searchParams.get('overview')).toBe('full');
});

test('mode kendaraan memakai profil mobil; hasil di-cache', async () => {
  const before = hits;
  await request(app).get(`/api/routing?mode=kendaraan&titik=${TITIK}`).set(peta);
  expect(lastUrl.pathname.startsWith('/car/route/v1/car/')).toBe(true);
  await request(app).get(`/api/routing?mode=kendaraan&titik=${TITIK}`).set(peta);
  expect(hits - before).toBe(1);
});

test('banyak titik (rute kategori) diteruskan berurutan', async () => {
  await request(app).get('/api/routing?mode=jalan&titik=-7.98,112.63;-7.981,112.631;-7.982,112.632').set(peta);
  expect(lastUrl.pathname).toBe('/foot/route/v1/foot/112.63,-7.98;112.631,-7.981;112.632,-7.982');
});

test.each([
  ['satu titik', 'titik=-7.98,112.63'],
  ['koordinat rusak', 'titik=-7.98,abc;-7.98,112.63'],
  ['di luar rentang', 'titik=-95,112.63;-7.98,112.63'],
  ['mode tidak dikenal', `mode=terbang&titik=${TITIK}`],
  ['tanpa titik', 'mode=jalan'],
])('validasi: %s → 400', async (_name, qs) => {
  const res = await request(app).get(`/api/routing?${qs}`).set(peta);
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
});

test('rute tidak ditemukan → 404 ROUTE_NOT_FOUND', async () => {
  behavior = (_req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 'NoRoute', message: 'Impossible route' }));
  };
  const res = await request(app).get(`/api/routing?titik=${TITIK}`).set(peta);
  expect(res.status).toBe(404);
  expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
});

test('provider error / timeout → 502/503 tanpa membocorkan detail', async () => {
  behavior = (_req, res) => {
    res.writeHead(500);
    res.end('Internal');
  };
  let res = await request(app).get(`/api/routing?titik=${TITIK}`).set(peta);
  expect(res.status).toBe(502);
  expect(res.body.error.code).toBe('ROUTING_ERROR');

  behavior = () => {}; // tidak pernah membalas
  env.routing.timeoutMs = 200;
  res = await request(app).get('/api/routing?titik=-7.97,112.63;-7.971,112.631').set(peta);
  expect(res.status).toBe(503);
  expect(res.body.error.code).toBe('ROUTING_UNAVAILABLE');
});

test('Geoapify dipakai bila API key ada; key tidak bocor ke respons', async () => {
  env.routing.geoapifyKey = 'rahasia-geoapify-123';
  behavior = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      features: [{
        properties: { distance: 980, time: 70 },
        geometry: { type: 'MultiLineString', coordinates: [GEOMETRY.slice(0, 2), GEOMETRY.slice(1)] },
      }],
    }));
  };
  const res = await request(app).get(`/api/routing?mode=kendaraan&titik=${TITIK}`).set(peta);
  expect(res.status).toBe(200);
  expect(res.body.data).toMatchObject({ sumber: 'geoapify', jarak_meter: 980, durasi_detik: 70 });
  expect(res.body.data.geometri).toHaveLength(5);
  expect(lastUrl.searchParams.get('mode')).toBe('drive');
  expect(lastUrl.searchParams.get('apiKey')).toBe('rahasia-geoapify-123');
  expect(JSON.stringify(res.body)).not.toContain('rahasia-geoapify-123');
});

test('admin: latitude & longitude tempat wajib berpasangan', async () => {
  await createUser({ email: 'admin-geo@example.com', role: 'admin' });
  const token = await login(app, 'admin-geo@example.com');
  const res = await request(app)
    .post('/api/admin/tempat')
    .set('Authorization', `Bearer ${token}`)
    .send({ nama_tempat: 'Setengah koordinat', deskripsi: 'x', latitude: -7.98 });
  expect(res.status).toBe(400);
  expect(res.body.error.fields).toHaveProperty('longitude');
});
