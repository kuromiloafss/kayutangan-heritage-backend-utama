// Jam operasional tempat: penyimpanan terstruktur + perhitungan status
// Buka / Akan Tutup / Tutup berdasarkan waktu lokal Asia/Jakarta (WIB).
import { query, queryWith } from '../config/db';
import type { DbConnection, ResultSetHeader } from '../config/db';

export type StatusOperasionalKode = 'buka' | 'akan_tutup' | 'tutup' | 'tidak_diketahui';

export interface AturanJam {
  tutup: boolean;
  buka_24_jam: boolean;
  jam_buka: string | null;
  jam_tutup: string | null;
}

export interface AturanMingguan extends AturanJam {
  hari: number;
  nama_hari: string;
}

export interface AturanKhusus extends AturanJam {
  tanggal: string;
  keterangan: string | null;
}

export interface JadwalTempat {
  mingguan: AturanMingguan[];
  khusus: AturanKhusus[];
  catatan?: string | null;
}

export interface BukaBerikutnya {
  tanggal: string;
  hari: string;
  jam: string;
  label: string;
}

export interface StatusOperasional {
  status: StatusOperasionalKode;
  label: string;
  keterangan: string;
  jam_tutup_berikutnya: string | null;
  buka_berikutnya: BukaBerikutnya | null;
  jadwal_khusus: string | null;
}

/** Field yang ditambahkan `lampirkan` ke baris tempat. */
export interface JadwalTerlampir {
  jadwal_operasional: JadwalTempat;
  status_operasional: StatusOperasional;
}

/** Input jadwal dari admin (sudah divalidasi). */
export interface JadwalInput {
  mingguan: { hari: number; tutup: boolean; buka_24_jam: boolean; jam_buka?: string | null; jam_tutup?: string | null }[];
  khusus: {
    tanggal: string;
    tutup: boolean;
    buka_24_jam: boolean;
    jam_buka?: string | null;
    jam_tutup?: string | null;
    keterangan?: string | null;
  }[];
}

interface BarisJam {
  tempat_id: number;
  tutup: number;
  buka_24_jam: number;
  jam_buka: string | null;
  jam_tutup: string | null;
}

type AturanHari = AturanMingguan | (AturanKhusus & { khusus: true });

const ZONA_WAKTU = 'Asia/Jakarta';
/** Menit sebelum jam tutup ketika status menjadi "Akan Tutup". */
const AMBANG_AKAN_TUTUP = 60;
const NAMA_HARI = ['', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

const LABEL: Record<StatusOperasionalKode, string> = {
  buka: 'Buka',
  akan_tutup: 'Akan Tutup',
  tutup: 'Tutup',
  tidak_diketahui: 'Jam belum tersedia',
};

// ---------------------------------------------------------------- waktu

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_WAKTU,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  weekday: 'short',
});
const HARI_ISO: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Waktu sekarang di Asia/Jakarta: { tanggal: 'YYYY-MM-DD', hari: 1..7, menit: 0..1439 }. */
function waktuLokal(now: Date = new Date()): { tanggal: string; hari: number; menit: number } {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    tanggal: `${parts.year}-${parts.month}-${parts.day}`,
    hari: HARI_ISO[String(parts.weekday)],
    menit: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Tanggal (YYYY-MM-DD) digeser n hari — aritmetika kalender murni (UTC). */
function geserTanggal(tanggal: string, n: number): string {
  const d = new Date(`${tanggal}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const keMenit = (jam: string | null | undefined): number | null => {
  if (!jam) return null;
  const [h, m] = String(jam).split(':').map(Number);
  return h * 60 + m;
};
const jamPendek = (jam: string | null): string | null => (jam ? String(jam).slice(0, 5) : null);

// ---------------------------------------------------------------- status

/** Aturan hari tertentu: jadwal khusus (tanggal) mengalahkan jadwal mingguan. */
function aturanUntuk(jadwal: JadwalTempat, tanggal: string, hari: number): AturanHari | null {
  const khusus = jadwal.khusus.find((item) => item.tanggal === tanggal);
  if (khusus) return { ...khusus, khusus: true as const };
  return jadwal.mingguan.find((item) => item.hari === hari) || null;
}

/** Interval buka [mulai, selesai) dalam menit relatif hari itu (selesai bisa > 1440 bila lewat tengah malam). */
function interval(aturan: AturanJam | null): { mulai: number; selesai: number; penuh: boolean } | null {
  if (!aturan || aturan.tutup) return null;
  if (aturan.buka_24_jam) return { mulai: 0, selesai: 1440, penuh: true };
  const mulai = keMenit(aturan.jam_buka);
  let selesai = keMenit(aturan.jam_tutup);
  if (mulai === null || selesai === null) return null;
  if (selesai <= mulai) selesai += 1440; // melewati tengah malam
  return { mulai, selesai, penuh: false };
}

const hariKe = (hari: number, n: number): number => ((hari - 1 + n + 7 * 10) % 7) + 1;

/** Status operasional saat ini. */
function hitungStatus(jadwal: JadwalTempat | null | undefined, now: Date = new Date()): StatusOperasional {
  const kosong = !jadwal || (jadwal.mingguan.length === 0 && jadwal.khusus.length === 0);
  if (kosong) {
    return {
      status: 'tidak_diketahui',
      label: LABEL.tidak_diketahui,
      keterangan: jadwal && jadwal.catatan ? jadwal.catatan : 'Jam operasional belum tersedia.',
      jam_tutup_berikutnya: null,
      buka_berikutnya: null,
      jadwal_khusus: null,
    };
  }
  const { tanggal, hari, menit } = waktuLokal(now);
  const hariIni = aturanUntuk(jadwal, tanggal, hari);
  const kemarin = aturanUntuk(jadwal, geserTanggal(tanggal, -1), hariKe(hari, -1));
  const jadwalKhusus = hariIni && 'khusus' in hariIni ? hariIni.keterangan || 'Jadwal khusus' : null;

  // Sisa jam buka kemarin yang melewati tengah malam.
  const ivKemarin = interval(kemarin);
  let sisaMenit: number | null = null;
  let penuh = false;
  if (ivKemarin && !ivKemarin.penuh && ivKemarin.selesai > 1440 && menit < ivKemarin.selesai - 1440) {
    sisaMenit = ivKemarin.selesai - 1440 - menit;
  }
  const ivHariIni = interval(hariIni);
  if (sisaMenit === null && ivHariIni && menit >= ivHariIni.mulai && menit < ivHariIni.selesai) {
    penuh = ivHariIni.penuh;
    sisaMenit = ivHariIni.selesai - menit;
  }

  if (sisaMenit !== null) {
    // Buka 24 jam yang bersambung ke besok tidak dianggap "akan tutup".
    const besok = interval(aturanUntuk(jadwal, geserTanggal(tanggal, 1), hariKe(hari, 1)));
    const bersambung = penuh && besok && besok.mulai === 0;
    const tutupPada = (menit + sisaMenit) % 1440;
    const jamTutup = `${String(Math.floor(tutupPada / 60)).padStart(2, '0')}:${String(tutupPada % 60).padStart(2, '0')}`;
    if (penuh) {
      return {
        status: 'buka',
        label: LABEL.buka,
        keterangan: bersambung ? 'Buka 24 jam' : 'Buka 24 jam hari ini',
        jam_tutup_berikutnya: null,
        buka_berikutnya: null,
        jadwal_khusus: jadwalKhusus,
      };
    }
    const akanTutup = sisaMenit <= AMBANG_AKAN_TUTUP;
    return {
      status: akanTutup ? 'akan_tutup' : 'buka',
      label: akanTutup ? LABEL.akan_tutup : LABEL.buka,
      keterangan: akanTutup ? `Tutup ${sisaMenit} menit lagi (${jamTutup})` : `Buka hingga ${jamTutup}`,
      jam_tutup_berikutnya: jamTutup,
      buka_berikutnya: null,
      jadwal_khusus: jadwalKhusus,
    };
  }

  // Tutup: cari jam buka berikutnya (maksimal 7 hari ke depan).
  let buka: BukaBerikutnya | null = null;
  for (let n = 0; n <= 7 && !buka; n += 1) {
    const iv = interval(aturanUntuk(jadwal, geserTanggal(tanggal, n), hariKe(hari, n)));
    if (!iv || (n === 0 && iv.mulai <= menit)) continue;
    const jam = `${String(Math.floor(iv.mulai / 60)).padStart(2, '0')}:${String(iv.mulai % 60).padStart(2, '0')}`;
    const namaHari = NAMA_HARI[hariKe(hari, n)];
    buka = {
      tanggal: geserTanggal(tanggal, n),
      hari: namaHari,
      jam,
      label: n === 0 ? `Buka hari ini ${jam}` : n === 1 ? `Buka besok ${jam}` : `Buka ${namaHari} ${jam}`,
    };
  }
  // Hari ini tanpa jadwal: jangan menyimpulkan tutup (bisa saja buka).
  if (!hariIni) {
    return {
      status: 'tidak_diketahui',
      label: LABEL.tidak_diketahui,
      keterangan: 'Jam operasional hari ini belum tersedia.',
      jam_tutup_berikutnya: null,
      buka_berikutnya: buka,
      jadwal_khusus: null,
    };
  }
  return {
    status: 'tutup',
    label: LABEL.tutup,
    keterangan: buka ? buka.label : 'Tutup',
    jam_tutup_berikutnya: null,
    buka_berikutnya: buka,
    jadwal_khusus: jadwalKhusus,
  };
}

// ---------------------------------------------------------------- data

const barisKeAturan = (row: BarisJam): AturanJam => ({
  tutup: Boolean(row.tutup),
  buka_24_jam: Boolean(row.buka_24_jam),
  jam_buka: row.tutup || row.buka_24_jam ? null : jamPendek(row.jam_buka),
  jam_tutup: row.tutup || row.buka_24_jam ? null : jamPendek(row.jam_tutup),
});

/**
 * Memuat jadwal banyak tempat sekaligus.
 * Jadwal khusus yang dimuat: mulai kemarin (yang sudah lewat tidak relevan).
 */
async function muatJadwal(tempatIds: number[], now: Date = new Date()): Promise<Map<number, JadwalTempat>> {
  const map = new Map<number, JadwalTempat>(tempatIds.map((id) => [Number(id), { mingguan: [], khusus: [] }]));
  if (tempatIds.length === 0) return map;
  const placeholders = tempatIds.map(() => '?').join(',');
  const { tanggal } = waktuLokal(now);
  const [mingguan, khusus] = await Promise.all([
    query<(BarisJam & { hari: number })[]>(
      `SELECT tempat_id, hari, tutup, buka_24_jam, jam_buka, jam_tutup
         FROM jam_operasional_tempat WHERE tempat_id IN (${placeholders}) ORDER BY hari`,
      tempatIds,
    ),
    query<(BarisJam & { tanggal: string; keterangan: string | null })[]>(
      `SELECT tempat_id, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, tutup, buka_24_jam, jam_buka, jam_tutup, keterangan
         FROM jadwal_khusus_tempat
        WHERE tempat_id IN (${placeholders}) AND tanggal >= ?
        ORDER BY tanggal`,
      [...tempatIds, geserTanggal(tanggal, -1)],
    ),
  ]);
  for (const row of mingguan) {
    map.get(row.tempat_id)?.mingguan.push({ hari: row.hari, nama_hari: NAMA_HARI[row.hari], ...barisKeAturan(row) });
  }
  for (const row of khusus) {
    map.get(row.tempat_id)?.khusus.push({ tanggal: row.tanggal, ...barisKeAturan(row), keterangan: row.keterangan });
  }
  return map;
}

/** Menambahkan `jadwal_operasional` & `status_operasional` ke baris tempat. */
type BarisTempat = { id: number; jam_operasional?: string | null };

async function lampirkan<T extends BarisTempat>(tempatRows: T[], now?: Date): Promise<(T & JadwalTerlampir)[]>;
async function lampirkan<T extends BarisTempat>(tempatRows: T, now?: Date): Promise<T & JadwalTerlampir>;
async function lampirkan<T extends BarisTempat>(
  tempatRows: T | T[],
  now: Date = new Date(),
): Promise<(T & JadwalTerlampir) | (T & JadwalTerlampir)[]> {
  const rows = Array.isArray(tempatRows) ? tempatRows : [tempatRows];
  const map = await muatJadwal(rows.map((row) => row.id), now);
  for (const row of rows) {
    const jadwal: JadwalTempat = { mingguan: [], khusus: [], ...map.get(Number(row.id)), catatan: row.jam_operasional || null };
    Object.assign(row, { jadwal_operasional: jadwal, status_operasional: hitungStatus(jadwal, now) });
  }
  // Baris yang sama (sudah ditambah field jadwal) dikembalikan.
  return tempatRows as (T & JadwalTerlampir) | (T & JadwalTerlampir)[];
}

/**
 * Mengganti seluruh jadwal tempat (di dalam transaksi).
 * `jadwal` null = hapus jadwal (kembali "belum tersedia").
 */
async function simpan(connection: DbConnection, tempatId: number, jadwal: JadwalInput | null | undefined): Promise<void> {
  await queryWith<ResultSetHeader>(connection, 'DELETE FROM jam_operasional_tempat WHERE tempat_id = ?', [tempatId]);
  await queryWith<ResultSetHeader>(connection, 'DELETE FROM jadwal_khusus_tempat WHERE tempat_id = ?', [tempatId]);
  if (!jadwal) return;
  for (const item of jadwal.mingguan) {
    await queryWith<ResultSetHeader>(
      connection,
      `INSERT INTO jam_operasional_tempat (tempat_id, hari, tutup, buka_24_jam, jam_buka, jam_tutup)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [tempatId, item.hari, item.tutup ? 1 : 0, item.buka_24_jam ? 1 : 0, item.jam_buka ?? null, item.jam_tutup ?? null],
    );
  }
  for (const item of jadwal.khusus) {
    await queryWith<ResultSetHeader>(
      connection,
      `INSERT INTO jadwal_khusus_tempat (tempat_id, tanggal, tutup, buka_24_jam, jam_buka, jam_tutup, keterangan)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [tempatId, item.tanggal, item.tutup ? 1 : 0, item.buka_24_jam ? 1 : 0, item.jam_buka ?? null, item.jam_tutup ?? null, item.keterangan ?? null],
    );
  }
}

export { ZONA_WAKTU, AMBANG_AKAN_TUTUP, NAMA_HARI, waktuLokal, hitungStatus, muatJadwal, lampirkan, simpan };
