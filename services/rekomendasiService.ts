// Rekomendasi tempat wisata terdekat dari posisi pengguna.
//
// Alur: database → filter radius & hitung jarak (Haversine, di server) →
// kandidat terbatas → AI Service (Gemini) memilih & memberi alasan → hasil AI
// divalidasi ulang terhadap kandidat (ID nyata) → data tempat diambil dari DB.
// AI tidak pernah menentukan jarak, nama, rating, atau jam operasional.
// Koordinat pengguna TIDAK disimpan dan tidak dicatat di log.
import { env } from '../config/env';
import * as tempatModel from '../models/tempatModel';
import * as jadwalService from './jadwalService';
import * as aiClient from './aiClient';
import { haversineMeter, formatJarak } from '../utils/geo';
import type { TempatBerkoordinat } from '../models/tempatModel';
import type { JadwalTerlampir } from './jadwalService';

type TempatTerjadwal = TempatBerkoordinat & JadwalTerlampir;

export type RingkasanTempat = ReturnType<typeof ringkasTempat>;

export interface Kandidat {
  tempat: RingkasanTempat;
  jarak_meter: number;
  jarak_teks: string;
}

export interface TempatLuarRadius {
  id: number;
  nama_tempat: string;
  jarak_meter: number;
  jarak_teks: string;
}

export interface Rekomendasi extends Kandidat {
  alasan: string;
  alasan_sumber: 'data' | 'ai';
}

export interface RekomendasiInput {
  latitude: number;
  longitude: number;
  radius?: number | null;
  kategori_id?: number | null;
  preferensi?: string | null;
}

export interface HasilRekomendasi {
  radius_meter: number;
  zona_waktu: string;
  sumber: 'data' | 'ai' | 'fallback';
  pesan: string;
  tempat_terdekat_di_luar_radius: TempatLuarRadius | null;
  rekomendasi: Rekomendasi[];
}

/** Klien AI yang dipakai (dapat diganti di test). */
export type AiRekomendasiClient = Pick<typeof aiClient, 'mintaRekomendasiTerdekat'>;

const MAKS_REKOMENDASI = 5;
const BUKA = new Set<string>(['buka', 'akan_tutup']);
const KLAIM_BUKA = /(sedang|masih|lagi)\s+buka|buka\s+(sekarang|saat ini)/i;

function ringkasTempat(t: TempatTerjadwal) {
  return {
    id: t.id,
    nama_tempat: t.nama_tempat,
    kategori_id: t.kategori_id,
    nama_kategori: t.nama_kategori,
    icon_kategori: t.icon_kategori,
    deskripsi: t.deskripsi,
    foto_utama: t.foto_utama,
    latitude: t.latitude,
    longitude: t.longitude,
    rating_rata: t.rating_rata,
    jumlah_ulasan: t.jumlah_ulasan,
    jadwal_operasional: t.jadwal_operasional,
    status_operasional: t.status_operasional,
  };
}

/** Alasan berbasis data (dipakai saat AI tidak tersedia / alasan AI tidak valid). */
function alasanData(k: Kandidat): string {
  const bagian = [`Berjarak ${k.jarak_teks} dari lokasi Anda`];
  if (k.tempat.nama_kategori) bagian.push(`kategori ${k.tempat.nama_kategori}`);
  const s = k.tempat.status_operasional;
  if (s.status === 'buka' || s.status === 'akan_tutup') bagian.push(s.keterangan.toLowerCase());
  else if (s.status === 'tutup') bagian.push(`saat ini tutup${s.buka_berikutnya ? ` (${s.buka_berikutnya.label.toLowerCase()})` : ''}`);
  if (k.tempat.rating_rata) bagian.push(`rating ${k.tempat.rating_rata}/5`);
  return `${bagian.join(', ')}.`;
}

/** Kandidat dalam radius, diurutkan dari yang terdekat. */
async function kandidatTerdekat(
  {
    latitude,
    longitude,
    radius,
    kategori_id,
    limit,
  }: { latitude: number; longitude: number; radius: number; kategori_id?: number | null; limit: number },
  now: Date = new Date(),
): Promise<{ kandidat: Kandidat[]; terdekatDiLuarRadius: TempatLuarRadius | null }> {
  const rows = await tempatModel.listBerkoordinat({ kategori_id });
  const semua = rows
    .map((t) => ({ t, jarak: haversineMeter(latitude, longitude, t.latitude, t.longitude) }))
    .sort((a, b) => a.jarak - b.jarak);
  const dalamRadius = semua.filter((item) => item.jarak <= radius).slice(0, limit);
  // Baris yang sama dikembalikan dengan jadwal & status operasional.
  const terjadwal = await jadwalService.lampirkan(dalamRadius.map((item) => item.t), now);
  return {
    kandidat: dalamRadius.map(({ jarak }, index) => ({
      tempat: ringkasTempat(terjadwal[index] as TempatTerjadwal),
      jarak_meter: Math.round(jarak),
      jarak_teks: formatJarak(jarak),
    })),
    terdekatDiLuarRadius: dalamRadius.length === 0 && semua[0]
      ? { id: semua[0].t.id, nama_tempat: semua[0].t.nama_tempat, jarak_meter: Math.round(semua[0].jarak), jarak_teks: formatJarak(semua[0].jarak) }
      : null,
  };
}

/** Urutan cadangan: yang sedang buka dulu, lalu terdekat, lalu rating. */
function urutanCadangan(kandidat: Kandidat[]): Kandidat[] {
  return [...kandidat].sort((a, b) => {
    const bukaA = BUKA.has(a.tempat.status_operasional.status) ? 0 : 1;
    const bukaB = BUKA.has(b.tempat.status_operasional.status) ? 0 : 1;
    return bukaA - bukaB || a.jarak_meter - b.jarak_meter || (b.tempat.rating_rata || 0) - (a.tempat.rating_rata || 0);
  });
}

async function rekomendasikan(
  input: RekomendasiInput,
  { now = new Date(), aiImpl = aiClient }: { now?: Date; aiImpl?: AiRekomendasiClient } = {},
): Promise<HasilRekomendasi> {
  const radius = input.radius || env.rekomendasi.radiusDefault;
  const { kandidat, terdekatDiLuarRadius } = await kandidatTerdekat(
    { ...input, radius, limit: env.rekomendasi.maksKandidat },
    now,
  );
  const dasar = { radius_meter: radius, zona_waktu: jadwalService.ZONA_WAKTU };

  if (kandidat.length === 0) {
    return {
      ...dasar,
      sumber: 'data',
      pesan: terdekatDiLuarRadius
        ? `Tidak ada tempat wisata dalam radius ${formatJarak(radius)}. Tempat terdekat adalah ${terdekatDiLuarRadius.nama_tempat} (${terdekatDiLuarRadius.jarak_teks}).`
        : 'Belum ada tempat wisata berkoordinat yang dapat direkomendasikan.',
      tempat_terdekat_di_luar_radius: terdekatDiLuarRadius,
      rekomendasi: [],
    };
  }

  const hasilAi = await aiImpl.mintaRekomendasiTerdekat({
    preferensi: input.preferensi || undefined,
    kandidat: kandidat.map((k) => ({
      id: k.tempat.id,
      nama: k.tempat.nama_tempat,
      kategori: k.tempat.nama_kategori || 'Tanpa kategori',
      jarak_meter: k.jarak_meter,
      status: k.tempat.status_operasional.status,
      keterangan_status: k.tempat.status_operasional.keterangan,
      rating: k.tempat.rating_rata ?? null,
      deskripsi: String(k.tempat.deskripsi || '').slice(0, 200),
    })),
  });

  const byId = new Map(kandidat.map((k) => [k.tempat.id, k]));
  let rekomendasi: Rekomendasi[] = [];
  let sumber: HasilRekomendasi['sumber'] = 'fallback';
  if (hasilAi.sumber === 'ai') {
    const dipakai = new Set<number>();
    for (const item of hasilAi.rekomendasi) {
      const k = byId.get(Number(item.tempat_id));
      // ID yang tidak ada di kandidat (dikarang AI) dibuang.
      if (!k || dipakai.has(k.tempat.id)) continue;
      dipakai.add(k.tempat.id);
      let alasan = String(item.alasan || '').trim().slice(0, 300);
      // Jangan klaim "sedang buka" untuk tempat yang tutup/tidak diketahui.
      if (!alasan || (!BUKA.has(k.tempat.status_operasional.status) && KLAIM_BUKA.test(alasan))) alasan = alasanData(k);
      rekomendasi.push({ ...k, alasan, alasan_sumber: alasan === alasanData(k) ? 'data' : 'ai' });
      if (rekomendasi.length >= MAKS_REKOMENDASI) break;
    }
    if (rekomendasi.length > 0) sumber = 'ai';
  }
  if (rekomendasi.length === 0) {
    rekomendasi = urutanCadangan(kandidat)
      .slice(0, MAKS_REKOMENDASI)
      .map((k): Rekomendasi => ({ ...k, alasan: alasanData(k), alasan_sumber: 'data' }));
  }

  const adaBuka = rekomendasi.some((r) => BUKA.has(r.tempat.status_operasional.status));
  return {
    ...dasar,
    sumber,
    pesan: adaBuka
      ? `${rekomendasi.length} tempat terdekat dalam radius ${formatJarak(radius)}.`
      : `Tempat terdekat dalam radius ${formatJarak(radius)} sedang tutup atau jamnya belum tersedia.`,
    tempat_terdekat_di_luar_radius: null,
    rekomendasi,
  };
}

export { rekomendasikan, kandidatTerdekat, alasanData, MAKS_REKOMENDASI };
