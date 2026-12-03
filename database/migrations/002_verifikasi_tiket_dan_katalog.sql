-- Jejak verifikasi pembayaran oleh admin + waktu konfirmasi & pemakaian tiket.
-- Semua kolom baru nullable sehingga data lama tidak terpengaruh.
ALTER TABLE `tiket`
  ADD COLUMN IF NOT EXISTS `dikonfirmasi_pada` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `diverifikasi_oleh` INT(11) NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `diverifikasi_pada` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `dipakai_pada` TIMESTAMP NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `catatan_admin` VARCHAR(255) NULL DEFAULT NULL;

-- FK dibuat hanya bila belum ada. `FOREIGN KEY IF NOT EXISTS` hanya berlaku di MariaDB
-- (TiDB menerima sintaksnya tetapi gagal ER_FK_DUP_NAME saat dijalankan ulang),
-- jadi dicek lewat information_schema agar idempoten di MariaDB, MySQL, dan TiDB.
SET @ada_fk = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
                WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'tiket'
                  AND CONSTRAINT_NAME = 'tiket_diverifikasi_oleh_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @sql_fk = IF(@ada_fk = 0,
  'ALTER TABLE `tiket` ADD CONSTRAINT `tiket_diverifikasi_oleh_fk` FOREIGN KEY (`diverifikasi_oleh`) REFERENCES `users` (`id`) ON DELETE SET NULL',
  'DO 0');
PREPARE stmt_fk FROM @sql_fk;
EXECUTE stmt_fk;
DEALLOCATE PREPARE stmt_fk;

CREATE INDEX IF NOT EXISTS `idx_tiket_status_created` ON `tiket` (`status_pembayaran`, `created_at`);
CREATE INDEX IF NOT EXISTS `idx_tiket_tanggal_kunjungan` ON `tiket` (`tanggal_kunjungan`);

-- Kelola Kategori (web) menyimpan deskripsi.
ALTER TABLE `kategori_tempat`
  ADD COLUMN IF NOT EXISTS `deskripsi` TEXT NULL DEFAULT NULL;

-- Kelola Tempat (web) memiliki status Aktif/Nonaktif. Tempat lama = Aktif.
ALTER TABLE `tempat_wisata`
  ADD COLUMN IF NOT EXISTS `status` ENUM('Aktif','Nonaktif') NOT NULL DEFAULT 'Aktif';
