// Konfigurasi terpusat. Semua nilai rahasia dibaca dari environment (.env),
// tidak ada secret yang di-hardcode. Validasi dilakukan saat start agar
// salah konfigurasi langsung ketahuan (fail fast).
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const toInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const toList = (value: string | undefined): string[] =>
  (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const nodeEnv = process.env.NODE_ENV || 'development';

const dbHost = process.env.DB_HOST || 'localhost';

// DB_SSL: "true" / "false". Kosong = otomatis aktif untuk host TiDB Cloud
// (*.tidbcloud.com / *.tidb-cloud.com), karena TiDB Cloud mewajibkan TLS.
const isTidbCloudHost = /\.(tidbcloud|tidb-cloud)\.com$/i.test(dbHost);
const dbSslEnabled = (() => {
  const raw = (process.env.DB_SSL || '').trim().toLowerCase();
  if (['true', '1', 'yes', 'required'].includes(raw)) return true;
  if (['false', '0', 'no', 'disabled'].includes(raw)) return false;
  return isTidbCloudHost;
})();

const env = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  port: toInt(process.env.PORT, 3000),
  // Railway/container: harus listen di semua interface, bukan localhost.
  host: process.env.HOST || '0.0.0.0',
  trustProxy: process.env.TRUST_PROXY === 'true',

  db: {
    host: dbHost,
    port: toInt(process.env.DB_PORT, 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'kayutangan_heritage',
    connectionLimit: toInt(process.env.DB_CONNECTION_LIMIT, 10),
    connectTimeoutMs: toInt(process.env.DB_CONNECT_TIMEOUT_MS, 10000),
    // Percobaan koneksi saat start sebelum proses keluar (mencegah crash karena gangguan sesaat).
    startupRetries: toInt(process.env.DB_STARTUP_RETRIES, 5),
    isTidbCloudHost,
    ssl: {
      enabled: dbSslEnabled,
      // PEM langsung atau path file CA (opsional; wajib untuk TiDB Dedicated).
      ca: process.env.DB_SSL_CA || '',
    },
  },

  jwt: {
    secret: process.env.JWT_SECRET || '',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  },

  // Origin frontend web yang boleh mengakses API dari browser.
  // Aplikasi mobile tidak mengirim header Origin sehingga tidak terpengaruh.
  corsOrigins: toList(process.env.CORS_ORIGINS),

  ai: {
    serviceUrl: (process.env.AI_SERVICE_URL || '').replace(/\/+$/, ''),
    serviceKey: process.env.AI_SERVICE_KEY || '',
    timeoutMs: toInt(process.env.AI_SERVICE_TIMEOUT_MS, 10000),
  },

  tiket: {
    hargaLokal: toInt(process.env.HARGA_TIKET_LOKAL, 5000),
    hargaTuris: toInt(process.env.HARGA_TIKET_TURIS, 15000),
    batasBayarMenit: toInt(process.env.BATAS_BAYAR_MENIT, 10),
    maksHariPemesanan: toInt(process.env.MAKS_HARI_PEMESANAN, 90),
    // Biaya layanan per pesanan (Rupiah). 0 = tanpa biaya tambahan.
    biayaLayanan: toInt(process.env.BIAYA_LAYANAN, 0),
  },

  // Payment gateway aktif: "midtrans" (Snap) atau "doku" (Checkout).
  paymentProvider: (process.env.PAYMENT_PROVIDER || 'midtrans').toLowerCase(),

  // Midtrans Snap. Server key HANYA di backend (client key tidak dipakai:
  // pembayaran lewat redirect_url halaman Snap resmi).
  midtrans: {
    serverKey: process.env.MIDTRANS_SERVER_KEY || '',
    isProduction: process.env.MIDTRANS_IS_PRODUCTION === 'true',
    // Kosong = otomatis sandbox/production sesuai MIDTRANS_IS_PRODUCTION.
    snapUrl: (process.env.MIDTRANS_SNAP_URL || '').replace(/\/+$/, ''),
    apiUrl: (process.env.MIDTRANS_API_URL || '').replace(/\/+$/, ''),
    // Kode enabled_payments Midtrans yang aktif di akun Anda.
    // Catatan: QRIS di Snap memakai kode "other_qris" (kode "qris" saja tidak menampilkan channel).
    metode: toList(process.env.MIDTRANS_PAYMENT_METHODS || 'other_qris,gopay,shopeepay,bca_va,bni_va,bri_va,permata_va,echannel'),
    // URL publik notifikasi (opsional, dikirim lewat header X-Override-Notification).
    notificationUrl: process.env.MIDTRANS_NOTIFICATION_URL || '',
    finishUrl: process.env.MIDTRANS_FINISH_URL || '',
    timeoutMs: toInt(process.env.MIDTRANS_TIMEOUT_MS, 15000),
  },

  // DOKU Checkout (payment gateway). Secret key HANYA di backend.
  doku: {
    clientId: process.env.DOKU_CLIENT_ID || '',
    secretKey: process.env.DOKU_SECRET_KEY || '',
    baseUrl: (process.env.DOKU_BASE_URL || 'https://api-sandbox.doku.com').replace(/\/+$/, ''),
    // Metode yang AKTIF di akun DOKU Anda (kode payment_method_types DOKU).
    metode: toList(
      process.env.DOKU_PAYMENT_METHODS ||
        'QRIS,VIRTUAL_ACCOUNT_BCA,VIRTUAL_ACCOUNT_BRI,VIRTUAL_ACCOUNT_BNI,VIRTUAL_ACCOUNT_BANK_MANDIRI,EMONEY_OVO,EMONEY_DANA,EMONEY_SHOPEEPAY',
    ),
    // URL publik notifikasi (opsional, dikirim sebagai override_notification_url).
    notificationUrl: process.env.DOKU_NOTIFICATION_URL || '',
    // Path yang dipakai DOKU sebagai Request-Target saat menandatangani notifikasi.
    // Kosong = path request yang diterima backend.
    notificationPath: process.env.DOKU_NOTIFICATION_PATH || '',
    // Halaman "kembali ke merchant" setelah bayar (opsional).
    callbackUrl: process.env.DOKU_CALLBACK_URL || '',
    timeoutMs: toInt(process.env.DOKU_TIMEOUT_MS, 15000),
  },

  // Khusus pengujian (ditolak di production): jam server dimulai dari waktu ini.
  waktuPalsuMulai: process.env.WAKTU_PALSU_MULAI || '',

  upload: {
    dir: process.env.UPLOAD_DIR || 'uploads',
    maxBytes: toInt(process.env.UPLOAD_MAX_MB, 5) * 1024 * 1024,
  },

  // Routing mengikuti jalan. "auto" = Geoapify bila GEOAPIFY_API_KEY diisi,
  // selain itu OSRM (data OpenStreetMap).
  routing: {
    provider: process.env.ROUTING_PROVIDER || 'auto',
    geoapifyKey: process.env.GEOAPIFY_API_KEY || '',
    geoapifyUrl: (process.env.GEOAPIFY_ROUTING_URL || 'https://api.geoapify.com/v1/routing').replace(/\/+$/, ''),
    osrmFootUrl: (process.env.OSRM_FOOT_URL || 'https://routing.openstreetmap.de/routed-foot').replace(/\/+$/, ''),
    osrmCarUrl: (process.env.OSRM_CAR_URL || 'https://routing.openstreetmap.de/routed-car').replace(/\/+$/, ''),
    timeoutMs: toInt(process.env.ROUTING_TIMEOUT_MS, 10000),
    userAgent: process.env.ROUTING_USER_AGENT || 'KayutanganHeritage/1.0 (backend-utama)',
  },

  // Pencarian lokasi eksternal memakai GEOAPIFY_API_KEY yang sama dengan routing.
  geocoding: {
    url: (process.env.GEOAPIFY_GEOCODING_URL || 'https://api.geoapify.com/v1/geocode/autocomplete').replace(/\/+$/, ''),
  },

  // Rekomendasi tempat terdekat (jarak dihitung server, bukan AI).
  rekomendasi: {
    radiusDefault: toInt(process.env.REKOMENDASI_RADIUS_METER, 1500),
    maksKandidat: toInt(process.env.REKOMENDASI_MAKS_KANDIDAT, 8),
  },

  firebase: {
    serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '',
  },
};

function validateEnv(): void {
  const errors: string[] = [];
  if (env.jwt.secret.length < 32) {
    errors.push('JWT_SECRET wajib diisi minimal 32 karakter.');
  }
  if (env.isProduction && env.corsOrigins.length === 0) {
    errors.push('CORS_ORIGINS wajib diisi di production.');
  }
  if (env.ai.serviceUrl && env.ai.serviceKey.length < 32) {
    errors.push('AI_SERVICE_KEY wajib minimal 32 karakter bila AI_SERVICE_URL diisi.');
  }
  if (!['midtrans', 'doku'].includes(env.paymentProvider)) {
    errors.push('PAYMENT_PROVIDER harus "midtrans" atau "doku".');
  }
  if (Boolean(env.doku.clientId) !== Boolean(env.doku.secretKey)) {
    errors.push('DOKU_CLIENT_ID dan DOKU_SECRET_KEY harus diisi bersamaan.');
  }
  if (env.isProduction && env.waktuPalsuMulai) {
    errors.push('WAKTU_PALSU_MULAI tidak boleh dipakai di production.');
  }
  if (env.waktuPalsuMulai && Number.isNaN(Date.parse(env.waktuPalsuMulai))) {
    errors.push('WAKTU_PALSU_MULAI harus berformat ISO 8601.');
  }
  if (env.db.isTidbCloudHost && !env.db.ssl.enabled) {
    errors.push('DB_SSL tidak boleh false untuk TiDB Cloud (TiDB Cloud mewajibkan TLS).');
  }
  if (errors.length > 0) {
    throw new Error(`Konfigurasi tidak valid:\n- ${errors.join('\n- ')}`);
  }
}

/** Konfigurasi aplikasi (tipe mengikuti nilai default di atas). */
export type Env = typeof env;

export { env, validateEnv };
