// Perhitungan geografis. Jarak dihitung di server (bukan oleh AI).
const R_BUMI_METER = 6371008.8; // radius rata-rata bumi (IUGG)

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** Jarak lingkaran besar (Haversine) dalam meter. */
function haversineMeter(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_BUMI_METER * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** "350 m" / "1,2 km" */
function formatJarak(meter: number): string {
  if (meter < 1000) return `${Math.round(meter / 10) * 10} m`;
  return `${(meter / 1000).toFixed(1).replace('.', ',')} km`;
}

export { haversineMeter, formatJarak };
