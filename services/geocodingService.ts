// Pencarian lokasi eksternal (jalan, gedung, landmark) via Geoapify Autocomplete.
// API key hanya ada di server. Hasil dibatasi area Malang dan ditandai
// sumber 'eksternal' agar frontend membedakannya dari tempat wisata resmi.
import { env } from '../config/env';
import AppError from '../utils/AppError';
import * as logger from '../utils/logger';
import type { FetchImpl } from './aiClient';

export interface LokasiEksternal {
  nama: string | undefined;
  alamat: string | null;
  latitude: number;
  longitude: number;
  sumber: 'eksternal';
}

export interface HasilCariLokasi {
  tersedia: boolean;
  items: LokasiEksternal[];
}

/** Bagian respons Geoapify Autocomplete yang dipakai. */
interface GeoapifyResult {
  lat?: number;
  lon?: number;
  name?: string;
  address_line1?: string;
  address_line2?: string;
  formatted?: string;
}

// Kotak area Kota Malang & sekitarnya (lon1,lat1,lon2,lat2).
const AREA_MALANG = 'rect:112.55,-8.05,112.72,-7.90';
const PUSAT_KAYUTANGAN = 'proximity:112.6315,-7.9830';
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { value: HasilCariLokasi; expires: number }>();

const tersedia = (): boolean => Boolean(env.routing.geoapifyKey);

async function cari(
  q: string,
  { fetchImpl = fetch, limit = 5 }: { fetchImpl?: FetchImpl; limit?: number } = {},
): Promise<HasilCariLokasi> {
  if (!tersedia()) return { tersedia: false, items: [] };
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const url =
    `${env.geocoding.url}?text=${encodeURIComponent(q)}&lang=id&limit=${limit}` +
    `&filter=${encodeURIComponent(AREA_MALANG)}&bias=${encodeURIComponent(PUSAT_KAYUTANGAN)}` +
    `&format=json&apiKey=${encodeURIComponent(env.routing.geoapifyKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.routing.timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, { signal: controller.signal, headers: { 'User-Agent': env.routing.userAgent } });
  } catch (error) {
    logger.warn(`Geocoding tidak dapat dihubungi (${error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'jaringan'}).`);
    throw new AppError(503, 'GEOCODING_UNAVAILABLE', 'Pencarian lokasi umum sedang tidak tersedia.');
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    logger.warn(`Geocoding gagal (HTTP ${response.status}).`);
    throw new AppError(502, 'GEOCODING_ERROR', 'Pencarian lokasi umum gagal.');
  }
  const body = (await response.json().catch(() => null)) as { results?: unknown } | null;
  const results: GeoapifyResult[] = body && Array.isArray(body.results) ? body.results : [];
  const items = results
    .filter((r): r is GeoapifyResult & { lat: number; lon: number } => Number.isFinite(r.lat) && Number.isFinite(r.lon))
    .map((r): LokasiEksternal => ({
      nama: r.name || r.address_line1 || r.formatted,
      alamat: r.address_line2 || r.formatted || null,
      latitude: r.lat,
      longitude: r.lon,
      sumber: 'eksternal',
    }));
  const value: HasilCariLokasi = { tersedia: true, items };
  cache.set(key, { value, expires: Date.now() + CACHE_MS });
  const tertua = cache.keys().next().value;
  if (cache.size > 300 && tertua !== undefined) cache.delete(tertua);
  return value;
}

/** Khusus test: kosongkan cache. */
const _clearCache = (): void => cache.clear();

export { cari, tersedia, _clearCache };
