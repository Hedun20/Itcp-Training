import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { hesseHolidays } from '../src/services/workCalendar';

describe('Hesse working calendar', () => {
  it.each([
    { year: 2026, dates: ['01-01', '04-03', '04-06', '05-01', '05-14', '05-25', '06-04', '10-03', '12-25', '12-26'] },
    { year: 2027, dates: ['01-01', '03-26', '03-29', '05-01', '05-06', '05-17', '05-27', '10-03', '12-25', '12-26'] },
  ])('matches the state calendar in $year', ({ year, dates }) => {
    expect([...hesseHolidays(year)].sort()).toEqual(dates.map(date => `${year}-${date}`));
  });

  it('leaves 20 weekdays and 160 scheduled hours in January 2027', () => {
    const holidays = hesseHolidays(2027);
    const first = DateTime.fromISO('2027-01-01', { zone: 'Europe/Berlin' });
    const workingDays = Array.from({ length: 31 }, (_, days) => first.plus({ days }))
      .filter(day => day.weekday <= 5 && !holidays.has(day.toISODate()!));
    expect(workingDays[0]?.toISODate()).toBe('2027-01-04');
    expect(workingDays.at(-1)?.toISODate()).toBe('2027-01-29');
    expect(workingDays).toHaveLength(20);
    expect(workingDays.length * 8).toBe(160);
  });
});
