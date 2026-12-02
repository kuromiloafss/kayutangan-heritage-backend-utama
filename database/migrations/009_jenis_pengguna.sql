-- Jenis pengguna (LOKAL / TURIS) ditentukan otomatis dari kode negara nomor
-- telepon (+62 = LOKAL, kode negara lain = TURIS). BUKAN role akses: kolom
-- `role` (admin / pengunjung) tidak diubah.
-- Aman & backward-compatible: hanya menambah kolom (boleh NULL) dan
-- mengisinya untuk akun lama TANPA mengubah nomor telepon yang tersimpan.

ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `jenis_pengguna` ENUM('LOKAL','TURIS') NULL DEFAULT NULL AFTER `role`;

-- Akun lama: format nasional Indonesia "08…" (aplikasi sebelumnya hanya untuk
-- nomor Indonesia) dan "+62…" -> LOKAL. Nomor berkode negara lain dibiarkan
-- NULL dan diklasifikasikan backend (validasi libphonenumber) saat login /
-- pembelian tiket berikutnya, agar nomor tidak valid tidak otomatis jadi TURIS.
UPDATE `users`
   SET `jenis_pengguna` = 'LOKAL'
 WHERE `jenis_pengguna` IS NULL
   AND (REPLACE(REPLACE(`nomor_telepon`, ' ', ''), '-', '') REGEXP '^08[0-9]{7,13}$'
        OR REPLACE(REPLACE(`nomor_telepon`, ' ', ''), '-', '') REGEXP '^\\+62[0-9]{8,13}$');
