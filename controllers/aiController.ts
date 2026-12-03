// Fitur AI. Pemrosesan Gemini dilakukan oleh AI Service terpisah (backend-ai);
// backend utama hanya menyiapkan konteks dari database lalu meneruskannya.
import type { RequestHandler } from 'express';
import { ok } from '../utils/response';
import { input } from '../middleware/validate';
import * as schemas from '../validators/schemas';
import * as tempatModel from '../models/tempatModel';
import * as aiTemplateModel from '../models/aiTemplateModel';
import * as aiClient from '../services/aiClient';
import * as rekomendasiService from '../services/rekomendasiService';

const DEFAULT_SPOT = ['Jembatan & Kanal Kayutangan', 'Rumah Kolonial 1870', 'Kopi Lonceng', 'Calathea Garden Kafe'];

// POST /api/ai/gemini-route  body: { nama_tempat?, kategori?, jarak? }
export const generateSaranRute: RequestHandler = async (req, res) => {
  const { nama_tempat, kategori, jarak } = input(req, 'body', schemas.saranRute);
  let daftarTempat = await tempatModel.listNamaAktif(15).catch((): string[] => []);
  if (daftarTempat.length === 0) daftarTempat = DEFAULT_SPOT;

  const hasil = await aiClient.mintaSaranRute({
    nama_tempat: nama_tempat || undefined,
    kategori: kategori || undefined,
    jarak: jarak || undefined,
    daftar_tempat: daftarTempat,
  });
  const tujuan = nama_tempat || 'Jembatan dan Kanal Kayutangan';
  return ok(
    res,
    { nama_tempat_tujuan: tujuan, saran_langkah: hasil.saran_langkah, sumber: hasil.sumber },
    { legacy: { nama_tempat_tujuan: tujuan, saran_langkah: hasil.saran_langkah } },
  );
};

// POST /api/ai/rekomendasi-terdekat  body: { latitude, longitude, radius?, kategori_id?, preferensi? }
// Koordinat hanya dipakai di request ini (tidak disimpan, tidak dicatat).
export const rekomendasiTerdekat: RequestHandler = async (req, res) => {
  const hasil = await rekomendasiService.rekomendasikan(input(req, 'body', schemas.rekomendasiTerdekat));
  return ok(res, hasil, { message: hasil.pesan });
};

// GET /api/ai-template  (alias: GET /api/ai/templates)
export const listTemplates: RequestHandler = async (_req, res) => {
  const rows = await aiTemplateModel.list();
  return ok(res, rows);
};
