-- Ticketing baru: pesanan (order) -> pembayaran DOKU -> tiket (diterbitkan
-- otomatis setelah pembayaran terverifikasi) -> QR token -> riwayat scan.
-- Tidak ada data lama yang dihapus/diubah nilainya kecuali pengisian kolom
-- baru `status_penggunaan` dari kolom status lama (lihat bagian bawah).

-- 1. Pesanan (order). kode_pesanan = nomor transaksi yang tampil ke pengguna.
CREATE TABLE IF NOT EXISTS `pesanan` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `kode_pesanan` VARCHAR(40) NOT NULL,
  `user_id` INT(11) NULL DEFAULT NULL,
  `nama_pemesan` VARCHAR(100) NOT NULL,
  `tanggal_kunjungan` DATE NOT NULL,
  `waktu_kunjungan` TIME NOT NULL,
  `subtotal` DECIMAL(12,2) NOT NULL,
  `biaya_tambahan` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `total` DECIMAL(12,2) NOT NULL,
  `status` ENUM('MENUNGGU_PEMBAYARAN','DIBAYAR','GAGAL','DIBATALKAN','KEDALUWARSA') NOT NULL DEFAULT 'MENUNGGU_PEMBAYARAN',
  `batas_bayar` DATETIME NOT NULL,
  `dibayar_pada` DATETIME NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pesanan_kode` (`kode_pesanan`),
  KEY `idx_pesanan_user` (`user_id`, `created_at`),
  KEY `idx_pesanan_status_batas` (`status`, `batas_bayar`),
  CONSTRAINT `pesanan_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 2. Item pesanan (kategori pengunjung x jumlah, harga dikunci saat pesan).
CREATE TABLE IF NOT EXISTS `pesanan_item` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `pesanan_id` INT(11) NOT NULL,
  `kategori_pengunjung` ENUM('Lokal','Turis') NOT NULL,
  `jumlah` INT(11) NOT NULL,
  `harga_satuan` DECIMAL(12,2) NOT NULL,
  `subtotal` DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_item_pesanan` (`pesanan_id`),
  CONSTRAINT `pesanan_item_pesanan_fk` FOREIGN KEY (`pesanan_id`) REFERENCES `pesanan` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 3. Percobaan pembayaran DOKU. invoice_number unik per percobaan.
CREATE TABLE IF NOT EXISTS `pembayaran` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `pesanan_id` INT(11) NOT NULL,
  `provider` VARCHAR(20) NOT NULL DEFAULT 'DOKU',
  `invoice_number` VARCHAR(64) NOT NULL,
  `metode` VARCHAR(60) NOT NULL,
  `request_id` VARCHAR(128) NOT NULL,
  `token_id` VARCHAR(128) NULL DEFAULT NULL,
  `payment_url` VARCHAR(500) NULL DEFAULT NULL,
  `jumlah` DECIMAL(12,2) NOT NULL,
  `status` ENUM('PENDING','SUCCESS','FAILED','EXPIRED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  `kanal` VARCHAR(60) NULL DEFAULT NULL,
  `referensi` VARCHAR(128) NULL DEFAULT NULL,
  `kedaluwarsa_pada` DATETIME NOT NULL,
  `dibayar_pada` DATETIME NULL DEFAULT NULL,
  `dicek_pada` DATETIME NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pembayaran_invoice` (`invoice_number`),
  UNIQUE KEY `uq_pembayaran_request` (`request_id`),
  KEY `idx_pembayaran_pesanan` (`pesanan_id`, `status`),
  CONSTRAINT `pembayaran_pesanan_fk` FOREIGN KEY (`pesanan_id`) REFERENCES `pesanan` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 4. Notifikasi webhook DOKU. request_id (header Request-Id dari DOKU) unik
--    untuk notifikasi bertanda tangan valid -> notifikasi berulang diabaikan.
CREATE TABLE IF NOT EXISTS `pembayaran_webhook` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `provider` VARCHAR(20) NOT NULL DEFAULT 'DOKU',
  `request_id` VARCHAR(128) NULL DEFAULT NULL,
  `request_id_diterima` VARCHAR(128) NULL DEFAULT NULL,
  `invoice_number` VARCHAR(64) NULL DEFAULT NULL,
  `status_transaksi` VARCHAR(30) NULL DEFAULT NULL,
  `signature_valid` TINYINT(1) NOT NULL DEFAULT 0,
  `hasil` VARCHAR(40) NULL DEFAULT NULL,
  `payload` MEDIUMTEXT NULL,
  `diterima_pada` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_webhook_request` (`request_id`),
  KEY `idx_webhook_invoice` (`invoice_number`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 5. Tiket: tautan ke pesanan (UNIQUE -> satu pesanan = satu tiket, tidak
--    ada tiket ganda), QR token acak unik, status penggunaan terpisah dari
--    status pembayaran, dan waktu check-in pertama.
ALTER TABLE `tiket`
  ADD COLUMN IF NOT EXISTS `pesanan_id` INT(11) NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `qr_token` VARCHAR(64) NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `status_penggunaan` ENUM('ACTIVE','CHECKED_IN','EXPIRED','CANCELLED') NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `check_in_pertama` DATETIME NULL DEFAULT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS `uq_tiket_pesanan` ON `tiket` (`pesanan_id`);
CREATE UNIQUE INDEX IF NOT EXISTS `uq_tiket_qr_token` ON `tiket` (`qr_token`);

-- FK dibuat hanya bila belum ada. `FOREIGN KEY IF NOT EXISTS` hanya berlaku di MariaDB
-- (TiDB menerima sintaksnya tetapi gagal ER_FK_DUP_NAME saat dijalankan ulang),
-- jadi dicek lewat information_schema agar idempoten di MariaDB, MySQL, dan TiDB.
SET @ada_fk = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
                WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'tiket'
                  AND CONSTRAINT_NAME = 'tiket_pesanan_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @sql_fk = IF(@ada_fk = 0,
  'ALTER TABLE `tiket` ADD CONSTRAINT `tiket_pesanan_fk` FOREIGN KEY (`pesanan_id`) REFERENCES `pesanan` (`id`) ON DELETE RESTRICT',
  'DO 0');
PREPARE stmt_fk FROM @sql_fk;
EXECUTE stmt_fk;
DEALLOCATE PREPARE stmt_fk;

-- 6. Riwayat scan (check-in pertama, re-entry, dan scan yang ditolak).
CREATE TABLE IF NOT EXISTS `tiket_scan` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `tiket_id` INT(11) NULL DEFAULT NULL,
  `admin_id` INT(11) NULL DEFAULT NULL,
  `jenis` ENUM('CHECK_IN','RE_ENTRY','DITOLAK') NOT NULL,
  `hasil` VARCHAR(40) NOT NULL,
  `tanggal_scan` DATE NOT NULL,
  `dipindai_pada` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_scan_tiket_tanggal` (`tiket_id`, `tanggal_scan`),
  CONSTRAINT `tiket_scan_tiket_fk` FOREIGN KEY (`tiket_id`) REFERENCES `tiket` (`id`) ON DELETE SET NULL,
  CONSTRAINT `tiket_scan_admin_fk` FOREIGN KEY (`admin_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- 7. Isi status penggunaan untuk tiket lama yang sudah dibayar/dibatalkan.
--    Pesanan lama yang belum dibayar dibiarkan NULL (belum menjadi tiket).
UPDATE `tiket` SET `status_penggunaan` = 'ACTIVE'
 WHERE `status_penggunaan` IS NULL AND `status_pembayaran` = 'Berhasil' AND `status_tiket` IN ('Aktif', 'Belum Aktif');
UPDATE `tiket` SET `status_penggunaan` = 'CHECKED_IN', `check_in_pertama` = COALESCE(`check_in_pertama`, `dipakai_pada`)
 WHERE `status_penggunaan` IS NULL AND `status_pembayaran` = 'Berhasil' AND `status_tiket` = 'Sudah Dipakai';
UPDATE `tiket` SET `status_penggunaan` = 'EXPIRED'
 WHERE `status_penggunaan` IS NULL AND `status_pembayaran` = 'Berhasil' AND `status_tiket` = 'Kadaluarsa';
UPDATE `tiket` SET `status_penggunaan` = 'CANCELLED'
 WHERE `status_penggunaan` IS NULL AND `status_pembayaran` = 'Batal';
