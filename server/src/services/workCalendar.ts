import { DateTime } from 'luxon';

// Meeus/Jones/Butcher Gregorian computus. Use calendar dates throughout so
// the server's local time zone and the March clock change cannot shift a day.
function easterSunday(year: number) {
  const cycle = year % 19;
  const century = Math.floor(year / 100);
  const withinCentury = year % 100;
  const correction = Math.floor((century + 8) / 25);
  const moon = (19 * cycle + century - Math.floor(century / 4)
    - Math.floor((century - correction + 1) / 3) + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(withinCentury / 4) - moon - (withinCentury % 4)) % 7;
  const adjustment = Math.floor((cycle + 11 * moon + 22 * weekday) / 451);
  const index = moon + weekday - 7 * adjustment + 114;
  return DateTime.utc(year, Math.floor(index / 31), (index % 31) + 1);
}

// Hesse's statutory calendar: https://innen.hessen.de/buerger-staat/feiertage
export function hesseHolidays(year: number): Set<string> {
  const fixed = ['01-01', '05-01', '10-03', '12-25', '12-26'];
  const holidays = new Set(fixed.map(date => `${year}-${date}`));
  const easter = easterSunday(year);
  // Good Friday, Easter Monday, Ascension, Whit Monday and Corpus Christi.
  for (const days of [-2, 1, 39, 50, 60]) {
    holidays.add(easter.plus({ days }).toISODate()!);
  }
  return holidays;
}
