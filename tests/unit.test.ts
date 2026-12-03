// Unit test tanpa database.
import { generateKodeTiket, hargaSatuan, daftarHarga } from '../services/tiketService';
import { detectImageType } from '../services/uploadService';
import { fallbackSaran } from '../services/aiClient';
import * as schemas from '../validators/schemas';
import { pool } from '../config/db';

afterAll(() => pool.end());

test('kode tiket acak, format tetap, tanpa karakter ambigu', () => {
  const codes = new Set<string>();
  for (let i = 0; i < 2000; i += 1) codes.add(generateKodeTiket());
  expect(codes.size).toBe(2000);
  for (const code of codes) expect(code).toMatch(/^KH-\d{6}-[A-HJ-NP-Z2-9]{6}$/);
});

test('harga tiket dari konfigurasi server', () => {
  expect(daftarHarga()).toEqual({ Lokal: 5000, Turis: 15000 });
  expect(hargaSatuan('Turis')).toBe(15000);
  expect(() => hargaSatuan('Lainnya')).toThrow();
});

test('deteksi tipe gambar dari magic bytes', () => {
  expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('jpg');
  expect(detectImageType(Buffer.from('89504e470d0a1a0a0000000d', 'hex'))).toBe('png');
  expect(detectImageType(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'binary'))).toBe('webp');
  expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull();
  expect(detectImageType(Buffer.from('<svg onload=alert(1)>'))).toBeNull();
});

test('fallback saran rute selalu 3 langkah bernomor', () => {
  const lines = fallbackSaran('Kopi Lonceng', '80m').split('\n');
  expect(lines).toHaveLength(3);
  expect(lines[0]).toBe('1. Kopi Lonceng (80m) - Kunjungi lokasi pilihan Anda ini sebagai titik utama.');
});

test('login menerima field lama `email` maupun `identifier`', () => {
  expect(schemas.login.parse({ email: ' a@b.com ', kata_sandi: 'x' })).toEqual({ identifier: 'a@b.com', kata_sandi: 'x' });
  expect(schemas.login.parse({ identifier: '0812', kata_sandi: 'x' }).identifier).toBe('0812');
});

test('aturan kata sandi baru selaras dengan Flutter', () => {
  expect(schemas.register.shape.kata_sandi.safeParse('abcdefgh').success).toBe(false);
  expect(schemas.register.shape.kata_sandi.safeParse('abcdefg1').success).toBe(true);
  expect(schemas.register.shape.kata_sandi.safeParse(`a1${'é'.repeat(40)}`).success).toBe(false); // > 72 byte
});
