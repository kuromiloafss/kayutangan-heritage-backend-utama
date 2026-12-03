import express from 'express';
import type { Router } from 'express';
import type { Limiters } from '../middleware/rateLimit';
import validate from '../middleware/validate';
import { authenticate, requireRole } from '../middleware/auth';
import * as schemas from '../validators/schemas';
import { multiImage, MAX_FOTO_TEMPAT } from '../services/uploadService';
import * as tiket from '../controllers/adminTiketController';
import * as katalog from '../controllers/adminKatalogController';
import * as users from '../controllers/adminUserController';
import * as laporan from '../controllers/laporanController';

/** /api/admin/* — seluruhnya wajib login dengan role admin. */
export default function adminRoutes(limiters: Limiters): Router {
  const router = express.Router();
  router.use(authenticate, requireRole('admin'));

  const byId = (label: string) => validate({ params: schemas.id(label) });
  const byKode = validate({ params: schemas.kodeTiketParam });

  // Dashboard & laporan
  router.get('/dashboard/ringkasan', validate({ query: schemas.periodeQuery }), laporan.ringkasan);
  router.get('/pendapatan', validate({ query: schemas.periodeQuery }), laporan.pendapatan);

  // Tiket: daftar, transaksi, detail + riwayat scan, scanner QR (tanpa verifikasi manual)
  router.get('/tiket', validate({ query: schemas.adminTiketQuery }), tiket.list);
  router.post('/tiket/scan/validasi', validate({ body: schemas.scanQr }), tiket.validasiScan);
  router.post('/tiket/scan/konfirmasi', validate({ body: schemas.scanQr }), tiket.konfirmasiScan);
  router.get('/tiket/:kode_tiket', byKode, tiket.detail);
  router.get('/pesanan', validate({ query: schemas.adminPesananQuery }), tiket.listPesanan);

  // Kategori
  router.get('/kategori', katalog.listKategori);
  router.post('/kategori', validate({ body: schemas.kategoriBody }), katalog.createKategori);
  router.put('/kategori/:id', byId('Kategori'), validate({ body: schemas.kategoriBody }), katalog.updateKategori);
  router.delete('/kategori/:id', byId('Kategori'), katalog.deleteKategori);

  // Tempat wisata + foto
  router.get('/tempat', validate({ query: schemas.tempatQuery }), katalog.listTempat);
  router.get('/tempat/:id', byId('Tempat'), katalog.getTempat);
  router.post('/tempat', validate({ body: schemas.tempatBody }), katalog.createTempat);
  router.put('/tempat/:id', byId('Tempat'), validate({ body: schemas.tempatBody }), katalog.updateTempat);
  router.delete('/tempat/:id', byId('Tempat'), katalog.deleteTempat);
  router.post('/tempat/:id/foto', limiters.upload, byId('Tempat'), multiImage('foto', MAX_FOTO_TEMPAT), katalog.uploadFotoTempat);
  router.put('/tempat/:id/foto/urutan', byId('Tempat'), validate({ body: schemas.urutanFotoBody }), katalog.aturUrutanFoto);
  router.delete('/foto/:id', byId('Foto'), katalog.deleteFoto);

  // Rute wisata
  router.get('/users', validate({ query: schemas.adminUserQuery }), users.list);
  router.post('/users', validate({ body: schemas.adminUserCreate }), users.create);
  router.put('/users/:id', byId('User'), validate({ body: schemas.adminUserUpdate }), users.update);
  router.delete('/users/:id', byId('User'), users.remove);

  return router;
}
