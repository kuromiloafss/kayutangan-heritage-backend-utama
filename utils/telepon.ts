// Nomor telepon internasional & klasifikasi jenis pengguna.
//
// Aturan (satu sumber untuk seluruh backend; Flutter memakai aturan yang sama):
//   - Nomor WAJIB berkode negara (E.164): diawali "+" (atau "00") + kode negara.
//   - Dinormalisasi (spasi, "-", ".", "(", ")" dibuang; "00" -> "+"), lalu
//     divalidasi dengan metadata resmi libphonenumber (panjang & pola per negara).
//   - Kode negara +62 -> LOKAL; kode negara valid lain -> TURIS.
//   - Nomor tidak valid / tanpa kode negara -> DITOLAK (tidak dianggap turis).
//   - Lokasi (GPS) tidak dipakai.
// Jenis pengguna BUKAN role akses (role tetap admin / pengunjung).
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

const KODE_LOKAL = '62';
const JENIS = { LOKAL: 'LOKAL', TURIS: 'TURIS' } as const;

/** Jenis pengguna (BUKAN role akses). */
export type JenisPengguna = (typeof JENIS)[keyof typeof JENIS];

/** Kategori harga tiket untuk jenis pengguna. */
const KATEGORI_TIKET = { LOKAL: 'Lokal', TURIS: 'Turis' } as const;

export type HasilAnalisis =
  | { ok: true; nomor: string; kodeNegara: string; negara: string | null; jenis: JenisPengguna }
  | { ok: false; pesan: string };

function bersihkan(raw: unknown): string {
  let v = String(raw ?? '').trim().replace(/[\s\-.()]/g, '');
  if (v.startsWith('00')) v = `+${v.slice(2)}`;
  return v;
}

/** Validasi + klasifikasi nomor berkode negara. */
function analisis(raw: unknown): HasilAnalisis {
  const v = bersihkan(raw);
  if (!v) return { ok: false, pesan: 'Nomor telepon wajib diisi.' };
  if (!v.startsWith('+')) {
    return { ok: false, pesan: 'Nomor telepon wajib diawali kode negara, mis. +62812xxxxxxx (Indonesia) atau +60123xxxxxx.' };
  }
  if (!/^\+[0-9]+$/.test(v)) return { ok: false, pesan: 'Nomor telepon hanya boleh berisi angka setelah kode negara.' };
  if (v.length > 16) return { ok: false, pesan: 'Nomor telepon terlalu panjang.' };
  const parsed = parsePhoneNumberFromString(v);
  if (!parsed || !parsed.countryCallingCode) {
    return { ok: false, pesan: 'Kode negara nomor telepon tidak dikenali.' };
  }
  if (!parsed.isValid()) {
    return { ok: false, pesan: `Nomor telepon tidak valid untuk kode negara +${parsed.countryCallingCode}.` };
  }
  const kodeNegara = parsed.countryCallingCode;
  return {
    ok: true,
    nomor: parsed.number, // E.164, mis. +628123456789
    kodeNegara,
    negara: parsed.country || null,
    jenis: kodeNegara === KODE_LOKAL ? JENIS.LOKAL : JENIS.TURIS,
  };
}

/**
 * Klasifikasi nomor yang SUDAH tersimpan (akun lama). Akun lama menyimpan
 * format nasional Indonesia "08…" (aplikasi sebelumnya hanya untuk nomor
 * Indonesia) -> LOKAL. Nomor lama lain mengikuti aturan normal; tidak dikenali -> null.
 */
function klasifikasiTersimpan(nomor: unknown): JenisPengguna | null {
  const v = bersihkan(nomor);
  if (/^08[0-9]{7,13}$/.test(v)) return JENIS.LOKAL;
  const hasil = analisis(v);
  return hasil.ok ? hasil.jenis : null;
}

/**
 * Bentuk-bentuk nomor yang dicari saat login dengan nomor telepon (akun baru
 * menyimpan E.164, akun lama Indonesia menyimpan "08…").
 */
function kandidatLogin(identifier: string): string[] {
  const v = bersihkan(identifier);
  const hasil = new Set([v]);
  const a = analisis(v);
  if (a.ok) {
    hasil.add(a.nomor);
    if (a.kodeNegara === KODE_LOKAL) hasil.add(`0${a.nomor.slice(3)}`);
  } else if (/^0[0-9]{8,14}$/.test(v)) {
    hasil.add(`+62${v.slice(1)}`);
  }
  return [...hasil];
}

export { JENIS, KATEGORI_TIKET, KODE_LOKAL, bersihkan, analisis, klasifikasiTersimpan, kandidatLogin };
