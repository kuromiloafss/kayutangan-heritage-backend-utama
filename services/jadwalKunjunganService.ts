// Jam KUNJUNGAN tiket (WIB, Asia/Jakarta) — ditentukan oleh HARI pada tanggal
// kunjungan, bukan tanggal/jam pembelian:
//   Senin–Jumat 07.00–19.30, Sabtu–Minggu 07.00–22.00.
// Pembelian tiket tersedia 24 jam (tidak ada batas jam pembelian).
// Semua perhitungan memakai jam server (waktu.now), bukan jam perangkat.
import AppError from '../utils/AppError';
import * as waktu from '../utils/waktu';

export interface JamKunjungan {
  tanggal: string;
  hari: string;
  jenis: 'weekend' | 'weekday';
  buka: string;
  tutup: string;
  teks: string;
}

const JADWAL = {
  weekday: { buka: '07:00', tutup: '19:30' },
  weekend: { buka: '07:00', tutup: '22:00' },
};

const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const keMenit = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const titik = (hhmm: string): string => hhmm.replace(':', '.');

/** Hari (0 = Minggu) untuk tanggal YYYY-MM-DD. */
const hariKe = (tanggal: string): number => new Date(`${tanggal}T00:00:00Z`).getUTCDay();

/** Jam kunjungan untuk tanggal kunjungan tertentu. */
function jamKunjungan(tanggal: string): JamKunjungan {
  const h = hariKe(tanggal);
  const weekend = h === 0 || h === 6;
  const j = weekend ? JADWAL.weekend : JADWAL.weekday;
  return {
    tanggal,
    hari: HARI[h],
    jenis: weekend ? 'weekend' : 'weekday',
    buka: j.buka,
    tutup: j.tutup,
    teks: `${titik(j.buka)}–${titik(j.tutup)} WIB`,
  };
}

/** Menit sejak 00.00 WIB untuk instant tertentu. */
function menitWib(date: Date): { tanggal: string; menit: number; detik: number } {
  const b = waktu.bagianWib(date);
  return { tanggal: b.tanggal, menit: b.jam * 60 + b.menit, detik: b.detik };
}

/**
 * Apakah instant [date] berada di dalam jam kunjungan tanggal [tanggal].
 * Batas akhir inklusif sampai detik ke-0 (19.30.00 boleh, 19.30.01 tidak).
 */
function dalamJamKunjungan(tanggal: string, date: Date = waktu.now()): boolean {
  const now = menitWib(date);
  if (now.tanggal !== tanggal) return false;
  const j = jamKunjungan(tanggal);
  const total = now.menit * 60 + now.detik;
  return total >= keMenit(j.buka) * 60 && total <= keMenit(j.tutup) * 60;
}

/** Jam kunjungan hari ini sudah berakhir? */
function sudahTutupHariIni(date: Date = waktu.now()): boolean {
  const now = menitWib(date);
  const j = jamKunjungan(now.tanggal);
  return now.menit * 60 + now.detik > keMenit(j.tutup) * 60;
}

/** Tanggal kunjungan default: hari ini, atau besok bila jam kunjungan hari ini sudah berakhir. */
function tanggalDefault(date: Date = waktu.now()): string {
  const hariIni = waktu.hariIniWib(date);
  return sudahTutupHariIni(date) ? waktu.tambahHari(hariIni, 1) : hariIni;
}

/**
 * Validasi waktu kunjungan terhadap jadwal hari pada tanggal kunjungan.
 * - waktu harus di antara jam buka & tutup hari itu (inklusif);
 * - untuk kunjungan HARI INI: jam kunjungan hari ini belum berakhir
 *   (tiket berlaku sepanjang jam kunjungan, termasuk re-entry).
 */
function validasiKunjungan(tanggal: string, waktuKunjungan: string | null | undefined, date: Date = waktu.now()): JamKunjungan {
  const j = jamKunjungan(tanggal);
  const hariIni = waktu.hariIniWib(date);
  if (tanggal === hariIni && sudahTutupHariIni(date)) {
    const message = `Jam kunjungan hari ini sudah berakhir (${titik(j.tutup)} WIB). Silakan pilih tanggal kunjungan lain.`;
    throw new AppError(422, 'JAM_KUNJUNGAN_BERAKHIR', message, { tanggal_kunjungan: message });
  }
  if (waktuKunjungan === undefined || waktuKunjungan === null) return j;
  const menit = keMenit(String(waktuKunjungan).slice(0, 5));
  if (menit < keMenit(j.buka) || menit > keMenit(j.tutup)) {
    const message = `Jam kunjungan ${j.hari} adalah ${j.teks}. Pilih waktu di dalam jam kunjungan.`;
    throw AppError.badRequest(message, { waktu_kunjungan: message });
  }
  return j;
}

/**
 * Info untuk aplikasi (GET /tiket/harga). Kunci `jadwal_pembelian`
 * dipertahankan agar aplikasi lama tetap bekerja; `buka` selalu true karena
 * pembelian tersedia 24 jam.
 */
function info(date: Date = waktu.now()) {
  const b = waktu.bagianWib(date);
  const hariIni = jamKunjungan(b.tanggal);
  const tutup = sudahTutupHariIni(date);
  const jadwal = { senin_jumat: { ...JADWAL.weekday }, sabtu_minggu: { ...JADWAL.weekend } };
  return {
    buka: true,
    zona_waktu: waktu.ZONA,
    waktu_server: date.toISOString(),
    tanggal_hari_ini: b.tanggal,
    hari: b.namaHari,
    jam_server: b.jamTeks,
    // Jam kunjungan HARI INI (bukan jam pembelian).
    jam_buka: hariIni.buka,
    jam_tutup: hariIni.tutup,
    kunjungan_hari_ini_berakhir: tutup,
    dibuka_lagi_pada: null,
    tanggal_default: tanggalDefault(date),
    pesan: tutup
      ? `Pembelian tiket tersedia 24 jam. Jam kunjungan hari ini sudah berakhir (${titik(hariIni.tutup)} WIB), pilih tanggal kunjungan lain.`
      : 'Pembelian tiket tersedia 24 jam.',
    jadwal,
  };
}

export { JADWAL, jamKunjungan, dalamJamKunjungan, sudahTutupHariIni, tanggalDefault, validasiKunjungan, info };
