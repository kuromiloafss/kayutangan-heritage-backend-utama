// Dijalankan sebelum setiap file test (sebelum modul aplikasi di-require).
// Nilai di sini menimpa .env sehingga test tidak pernah menyentuh database utama.
process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'kayutangan_heritage_test';
process.env.JWT_SECRET = 'test-secret-yang-panjangnya-lebih-dari-tiga-puluh-dua-karakter';
process.env.JWT_EXPIRES_IN = '1h';
process.env.CORS_ORIGINS = 'http://localhost:3001';
process.env.AI_SERVICE_URL = '';
process.env.AI_SERVICE_KEY = '';
process.env.FIREBASE_SERVICE_ACCOUNT_PATH = '';
process.env.UPLOAD_DIR = 'tests/.uploads';
process.env.BATAS_BAYAR_MENIT = '10';
