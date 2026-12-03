// Jam server & kalender WIB (Asia/Jakarta). Semua keputusan waktu (jam
// pembelian, batas bayar, masa berlaku tiket, scan) memakai modul ini —
// tidak pernah memakai jam perangkat pengguna.
import { env } from '../config/env';

const ZONA = 'Asia/Jakarta';
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

// Jam palsu (hanya non-production): berjalan maju dari WAKTU_PALSU_MULAI.
const mulaiProses = Date.now();
let offsetMs = env.waktuPalsuMulai && !env.isProduction ? Date.parse(env.waktuPalsuMulai) - mulaiProses : 0;
let beku: Date | null = null;

function now(): Date {
  return beku ? new Date(beku.getTime()) : new Date(Date.now() + offsetMs);
}

/** Khusus test: bekukan jam pada waktu tertentu (null = kembali normal). */
function setNow(date: Date | string | number | null): void {
  if (env.isProduction) throw new Error('setNow tidak tersedia di production.');
  beku = date ? new Date(date) : null;
  if (!date) offsetMs = 0;
}

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Bagian kalender WIB dari sebuah instant. */
export interface BagianWib {
  tanggal: string;
  jam: number;
  menit: number;
  detik: number;
  hariKe: number;
  namaHari: string;
  jamTeks: string;
}

function bagianWib(date: Date = now()): BagianWib {
  const p: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = Object.fromEntries(
    formatter.formatToParts(date).map((x) => [x.type, x.value]),
  );
  const tanggal = `${p.year}-${p.month}-${p.day}`;
  const hariKe = new Date(`${tanggal}T00:00:00Z`).getUTCDay(); // 0 = Minggu
  return {
    tanggal,
    jam: Number(p.hour),
    menit: Number(p.minute),
    detik: Number(p.second),
    hariKe,
    namaHari: HARI[hariKe],
    jamTeks: `${p.hour}:${p.minute}`,
  };
}

/** Tanggal hari ini (YYYY-MM-DD) menurut WIB. */
function hariIniWib(date: Date = now()): string {
  return bagianWib(date).tanggal;
}

function tambahHari(tanggal: string, hari: number): string {
  const d = new Date(`${tanggal}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + hari);
  return d.toISOString().slice(0, 10);
}

/** Instant (Date) untuk jam tertentu pada tanggal WIB tertentu. */
function instantWib(tanggal: string, jamMenit: string): Date {
  return new Date(`${tanggal}T${jamMenit}:00+07:00`);
}

export { ZONA, now, setNow, bagianWib, hariIniWib, tambahHari, instantWib };
