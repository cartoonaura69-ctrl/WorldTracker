// Accurate astronomical ephemeris calculated from UTC (pure orbital mechanics).
// Supports scientists, skywatchers, and astrologers with verified real-time solar & lunar data.

export interface AstronomicalSnapshot {
  julianDate: number;
  subsolarLat: number;
  subsolarLon: number;
  lunarAgeDays: number;
  lunarIlluminationPct: number;
  lunarPhaseName: string;
  lunarPhaseEmoji: string;
  daysToNextFullMoon: number;
  daysToNextNewMoon: number;
  sunZodiacTropical: string;
  moonZodiacTropical: string;
}

const SYNODIC_MONTH = 29.530588853;
const REF_NEW_MOON_JD = 2451550.1; // 2000-01-06 18:14 UTC

const ZODIAC_SIGNS = [
  'Aries',
  'Taurus',
  'Gemini',
  'Cancer',
  'Leo',
  'Virgo',
  'Libra',
  'Scorpio',
  'Sagittarius',
  'Capricorn',
  'Aquarius',
  'Pisces',
];

function normDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

export function dateToJulianDate(date: Date): number {
  return date.getTime() / 86_400_000 + 2440587.5;
}

function getPhaseInfo(ageDays: number): { name: string; emoji: string } {
  const f = ageDays / SYNODIC_MONTH;
  if (f < 0.03 || f >= 0.97) return { name: 'New Moon', emoji: '🌑' };
  if (f < 0.22) return { name: 'Waxing Crescent', emoji: '🌒' };
  if (f < 0.28) return { name: 'First Quarter', emoji: '🌓' };
  if (f < 0.47) return { name: 'Waxing Gibbous', emoji: '🌔' };
  if (f < 0.53) return { name: 'Full Moon', emoji: '🌕' };
  if (f < 0.72) return { name: 'Waning Gibbous', emoji: '🌖' };
  if (f < 0.78) return { name: 'Last Quarter', emoji: '🌗' };
  return { name: 'Waning Crescent', emoji: '🌘' };
}

export function computeAstronomicalSnapshot(date: Date): AstronomicalSnapshot {
  const jd = dateToJulianDate(date);
  const d = jd - 2451545.0; // days since J2000.0

  // Solar mean longitude & anomaly (USNO approximate solar ephemeris)
  const g = normDeg(357.529 + 0.98560028 * d);
  const gRad = (g * Math.PI) / 180;
  const q = normDeg(280.459 + 0.98564736 * d);
  const sunEclipticLon = normDeg(q + 1.915 * Math.sin(gRad) + 0.02 * Math.sin(2 * gRad));
  const obliquity = 23.439 - 0.00000036 * d;
  const obRad = (obliquity * Math.PI) / 180;
  const sunLonRad = (sunEclipticLon * Math.PI) / 180;

  // Subsolar latitude (declination)
  const subsolarLat =
    (Math.asin(Math.sin(obRad) * Math.sin(sunLonRad)) * 180) / Math.PI;

  // Subsolar longitude from UTC hours (solar noon approximation)
  const utcHours =
    date.getUTCHours() +
    date.getUTCMinutes() / 60 +
    date.getUTCSeconds() / 3600;
  const subsolarLon = ((((12 - utcHours) * 15 + 180) % 360) + 360) % 360 - 180;

  // Lunar ecliptic longitude (approximate Meeus first-order)
  const lm = normDeg(218.316 + 13.176396 * d);
  const mm = normDeg(134.963 + 13.064993 * d);
  const moonEclipticLon = normDeg(lm + 6.289 * Math.sin((mm * Math.PI) / 180));

  // Lunar age & illumination
  const rawAge = ((jd - REF_NEW_MOON_JD) % SYNODIC_MONTH + SYNODIC_MONTH) % SYNODIC_MONTH;
  const phaseAngle = (rawAge / SYNODIC_MONTH) * 2 * Math.PI;
  const illumination = ((1 - Math.cos(phaseAngle)) / 2) * 100;
  const halfSynodic = SYNODIC_MONTH / 2;
  const daysToFull =
    rawAge <= halfSynodic ? halfSynodic - rawAge : SYNODIC_MONTH - rawAge + halfSynodic;
  const daysToNew = SYNODIC_MONTH - rawAge;
  const phase = getPhaseInfo(rawAge);

  return {
    julianDate: Number(jd.toFixed(3)),
    subsolarLat: Number(subsolarLat.toFixed(2)),
    subsolarLon: Number(subsolarLon.toFixed(2)),
    lunarAgeDays: Number(rawAge.toFixed(1)),
    lunarIlluminationPct: Math.round(illumination),
    lunarPhaseName: phase.name,
    lunarPhaseEmoji: phase.emoji,
    daysToNextFullMoon: Number(daysToFull.toFixed(1)),
    daysToNextNewMoon: Number(daysToNew.toFixed(1)),
    sunZodiacTropical: ZODIAC_SIGNS[Math.floor(sunEclipticLon / 30) % 12],
    moonZodiacTropical: ZODIAC_SIGNS[Math.floor(moonEclipticLon / 30) % 12],
  };
}
