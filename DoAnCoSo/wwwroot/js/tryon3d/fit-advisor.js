export function evaluateGarmentSizes(userMetrics, sizeRows = [], slot = 'top', stretchPct = 5.0) {
  if (!sizeRows || sizeRows.length === 0) return { recommendedSize: 'M', evaluations: {} };
  const stretchFactor = 1 + (Number(stretchPct) || 5) / 100;
  const evaluations = {};
  let bestSize = sizeRows[0].kichCo;
  let bestScore = -999;

  for (const row of sizeRows) {
    const zones = [];
    if (slot !== 'bottom' && row.vongNgucCm > 0)
      zones.push({ key: 'chest', label: 'Ngực', user: userMetrics.chestCm, garment: row.vongNgucCm });
    if (row.vongEoCm > 0)
      zones.push({ key: 'waist', label: 'Eo', user: userMetrics.waistCm, garment: row.vongEoCm });
    if (slot !== 'top' && row.vongHongCm > 0)
      zones.push({ key: 'hip', label: 'Hông', user: userMetrics.hipCm, garment: row.vongHongCm });

    let score = 100;
    const zoneDetails = zones.map((z) => {
      const maxAllow = z.garment * stretchFactor;
      const ease = z.garment - z.user;
      if (z.user > maxAllow) {
        score -= 55;
        return { ...z, status: 'TOO_TIGHT', badge: 'Chật', color: '#B91C1C', bg: '#FEF2F2', textColor: '#991B1B' };
      }
      if (ease < 2.5) {
        score -= 12;
        return { ...z, status: 'SLIM', badge: 'Ôm', color: '#B45309', bg: '#FFFBEB', textColor: '#92400E' };
      }
      if (ease <= 13) {
        score += 10;
        return { ...z, status: 'PERFECT', badge: 'Vừa', color: '#15803D', bg: '#F0FDF4', textColor: '#166534' };
      }
      score -= Math.min(35, (ease - 13) * 2.5);
      return { ...z, status: 'LOOSE', badge: 'Rộng', color: '#334155', bg: '#F1F5F9', textColor: '#1E293B' };
    });

    const hasTight = zoneDetails.some((d) => d.status === 'TOO_TIGHT');
    const overallColor = hasTight ? '#B91C1C'
      : zoneDetails.some((d) => d.status === 'SLIM') ? '#B45309'
      : zoneDetails.every((d) => d.status === 'PERFECT') ? '#15803D' : '#334155';

    evaluations[row.kichCo] = { size: row.kichCo, score, overallColor, zoneDetails };
    if (score > bestScore) { bestScore = score; bestSize = row.kichCo; }
  }
  return { recommendedSize: bestSize, evaluations };
}
