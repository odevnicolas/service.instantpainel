/** A timed category (Happy Hour…): open on `days` (0 = domingo) from `from` to `to`, Brasília time. */
export type Hours = { days: number[]; from: string; to: string };
type Now = { day: number; time: string };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Weekday and "HH:MM" in Brasília, whatever the server's timezone. */
export function brasiliaNow(date = new Date()): Now {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    day: DAYS.indexOf(get('weekday')),
    time: `${get('hour')}:${get('minute')}`,
  };
}

/** `to` before `from` (22:00–02:00) runs past midnight: it belongs to the day it started. */
export function isOpen(h: Hours, { day, time }: Now) {
  if (h.from < h.to)
    return h.days.includes(day) && time >= h.from && time < h.to;
  return (
    (h.days.includes(day) && time >= h.from) ||
    (h.days.includes((day + 6) % 7) && time < h.to)
  );
}
