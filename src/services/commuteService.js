const { ApplicationExpense } = require('../models');

// Formula Haversine + faktor koreksi jalan raya Jawa Barat (1.28x)
function calculateRoadDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const straightKm = R * c;
  return Number((straightKm * 1.28).toFixed(1));
}

// FR-19: Kalkulator jarak & estimasi ongkos dinamis dari activeOrigin pengguna
async function computeAndSaveExpense({ draftId, activeOrigin, destinationCoords, destinationLabel }) {
  const originLat = activeOrigin?.lat ?? -6.7335;
  const originLng = activeOrigin?.lng ?? 107.0414;
  const destLat = destinationCoords?.lat ?? -6.3227;
  const destLng = destinationCoords?.lng ?? 107.3376;

  const distanceKm = calculateRoadDistanceKm(originLat, originLng, destLat, destLng);
  // Asumsi motor komuter 45 km/liter Pertalite Rp 10.000/liter (pulang-pergi = 2x)
  const roundTripKm = distanceKm * 2;
  const estimatedFuelCostIdr = Math.round((roundTripKm / 45) * 10000);
  // Kecepatan rata-rata jalur Cianjur-Karawang/Cikarang/Sukabumi ~38 km/jam
  const estimatedMinutes = Math.round((distanceKm / 38) * 60);
  const isOver70KmWarning = distanceKm > 70;

  const expense = await ApplicationExpense.findOneAndUpdate(
    { draftId },
    {
      draftId,
      originMode: activeOrigin?.mode || 'saved_home',
      originCoordinates: {
        lat: originLat,
        lng: originLng,
        label: activeOrigin?.label || 'Cipanas, Cianjur'
      },
      destinationLabel: destinationLabel || 'Lokasi Perusahaan',
      distanceKm,
      estimatedMinutes,
      estimatedFuelCostIdr,
      isOver70KmWarning
    },
    { upsert: true, new: true }
  );

  return expense;
}

module.exports = {
  calculateRoadDistanceKm,
  computeAndSaveExpense
};