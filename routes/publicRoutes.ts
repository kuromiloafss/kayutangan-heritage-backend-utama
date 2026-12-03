import express from 'express';
import type { Router } from 'express';
import type { Limiters } from '../middleware/rateLimit';
import validate from '../middleware/validate';
import { authenticate } from '../middleware/auth';
import { requireAksesPeta } from '../middleware/aksesPeta';
import * as schemas from '../validators/schemas';
import * as katalog from '../controllers/katalogController';
import * as tiket from '../controllers/tiketController';
import * as pembayaran from '../controllers/pembayaranController';
import * as ai from '../controllers/aiController';
import * as perangkat from '../controllers/perangkatController';
import * as routing from '../controllers/routingController';
import { multiImage, MAX_FOTO_ULASAN } from '../services/uploadService';

/** Endpoint untuk aplikasi pengunjung (Flutter) — katalog, ulasan, tiket, AI, peta, perangkat. */
export default function publicRoutes(limiters: Limiters): Router {
  const router = express.Router();
  const byId = (label: string) => validate({ params: schemas.id(label) });
  const byKode = validate({ params: schemas.kodeTiketParam });
  const byPesanan = validate({ params: schemas.kodePesananParam });
  // Fitur Maps: wajib login + tiket valid hari ini (diperiksa server).
  const peta = [authenticate, requireAksesPeta];

  // Katalog (publik)
  router.get('/kategori', katalog.listKategori);
  router.get('/kategori/:id/tempat', byId('Kategori'), katalog.listTempatByKategori);
  router.get('/tempat', validate({ query: schemas.tempatQuery }), katalog.listTempat);
  router.get('/tempat/terdekat', ...peta, limiters.pencarian, validate({ query: schemas.terdekatQuery }), katalog.listTempatTerdekat);
  router.get('/tempat/:id', byId('Tempat'), katalog.getTempat);
  router.get('/tempat/:id/ulasan', byId('Tempat'), katalog.listUlasan);
  router.get('/lokasi/cari', ...peta, limiters.pencarian, validate({ query: schemas.cariLokasiQuery }), katalog.cariLokasi);

  // Ulasan: JSON atau multipart (field "foto", maks 5). Ubah/hapus hanya milik sendiri.
  const fotoUlasan = multiImage('foto', MAX_FOTO_ULASAN);
  router.post('/ulasan', authenticate, limiters.upload, fotoUlasan, validate({ body: schemas.ulasanBody }), katalog.createUlasan);
  router.put('/ulasan/:id', authenticate, limiters.upload, byId('Ulasan'), fotoUlasan, validate({ body: schemas.ulasanUpdate }), katalog.updateUlasan);
  router.delete('/ulasan/:id', authenticate, byId('Ulasan'), katalog.deleteUlasan);

  // Tiket — path statis didaftarkan sebelum /tiket/:kode_tiket
  router.get('/tiket/harga', tiket.harga);
  router.post('/tiket/beli', authenticate, validate({ body: schemas.beliTiket }), tiket.beliTiket);
  router.get('/tiket/saya', authenticate, tiket.tiketSaya);
  router.get('/tiket/cek-akses', authenticate, tiket.cekAksesPeta);
  router.get('/tiket/cek-akses/:user_id', authenticate, validate({ params: schemas.userIdParam }), tiket.cekAksesPeta);
  router.get('/tiket/:kode_tiket', authenticate, byKode, tiket.detail);

  // Pesanan & pembayaran (status hanya berubah setelah diverifikasi server)
  router.get('/pesanan/saya', authenticate, tiket.pesananSaya);
  router.get('/pesanan/:kode_pesanan', authenticate, byPesanan, tiket.detailPesanan);
  router.get('/pesanan/:kode_pesanan/status', authenticate, byPesanan, tiket.statusPesanan);
  router.post('/pesanan/:kode_pesanan/bayar', authenticate, byPesanan, validate({ body: schemas.bayarPesanan }), tiket.bayar);
  router.post('/pesanan/:kode_pesanan/batal', authenticate, byPesanan, tiket.batal);
  // Webhook payment gateway: tanpa JWT, diverifikasi signature.
  router.post('/pembayaran/midtrans/notifikasi', pembayaran.notifikasiMidtrans);
  router.post('/pembayaran/doku/notifikasi', pembayaran.notifikasiDoku);

  // AI (diproses AI Service internal)
  router.post('/ai/gemini-route', limiters.ai, validate({ body: schemas.saranRute }), ai.generateSaranRute);
  router.post('/ai/rekomendasi-terdekat', ...peta, limiters.ai, validate({ body: schemas.rekomendasiTerdekat }), ai.rekomendasiTerdekat);
  router.get('/ai-template', ai.listTemplates);
  router.get('/ai/templates', ai.listTemplates);

  // Routing mengikuti jalan (provider & API key hanya di server)
  router.get('/routing', ...peta, limiters.routing, validate({ query: schemas.routingQuery }), routing.cariRute);

  // Perangkat FCM
  router.post('/devices', authenticate, validate({ body: schemas.perangkatBody }), perangkat.register);
  router.delete('/devices/:token', authenticate, validate({ params: schemas.perangkatParam }), perangkat.unregister);

  return router;
}
