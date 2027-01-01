const localTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const shortDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', weekday: 'short', day: 'numeric', month: 'short',
});
const currency = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });

// Display and edit the same wall times as the payroll service, even on a travelling employee's device.
export function berlinTime(value = new Date()) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    localTime.formatToParts(new Date(value)).map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function shiftTime({ startAt, endAt }) {
  const start = berlinTime(startAt);
  const from = `${shortDate.format(new Date(startAt))} · ${start.slice(11)}`;
  if (!endAt) return from;
  const end = berlinTime(endAt);
  const nextDay = start.slice(0, 10) !== end.slice(0, 10);
  return `${from} – ${nextDay ? shortDate.format(new Date(endAt)) + ' · ' : ''}${end.slice(11)}`;
}

export function duration(minutes) {
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export function euros(cents) {
  return currency.format(cents / 100);
}

// Schedules always start before 15:00, so the end stays on the same weekday.
export function scheduledEnd(start) {
  if (!start || start >= '15:00') return '';
  return String(Number(start.slice(0, 2)) + 9).padStart(2, '0') + start.slice(2);
}
