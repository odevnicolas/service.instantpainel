import { brasiliaNow, isOpen } from '../src/menus/hours';

// Pure logic, no database: lives with the e2e suite because that's the jest config this repo has.
describe('menu hours (Happy Hour)', () => {
  const weekdays = { days: [1, 2, 3, 4, 5], from: '17:00', to: '20:00' };
  const late = { days: [5], from: '22:00', to: '02:00' }; // sexta 22h → sábado 2h

  it('opens only inside the window, on listed days', () => {
    expect(isOpen(weekdays, { day: 1, time: '17:00' })).toBe(true);
    expect(isOpen(weekdays, { day: 1, time: '19:59' })).toBe(true);
    expect(isOpen(weekdays, { day: 1, time: '20:00' })).toBe(false);
    expect(isOpen(weekdays, { day: 1, time: '16:59' })).toBe(false);
    expect(isOpen(weekdays, { day: 6, time: '18:00' })).toBe(false);
  });

  it('crosses midnight into the next day', () => {
    expect(isOpen(late, { day: 5, time: '23:30' })).toBe(true);
    expect(isOpen(late, { day: 6, time: '01:59' })).toBe(true);
    expect(isOpen(late, { day: 6, time: '02:00' })).toBe(false);
    expect(isOpen(late, { day: 6, time: '23:00' })).toBe(false);
    expect(isOpen(late, { day: 5, time: '01:00' })).toBe(false);
  });

  it('reads the clock in Brasília', () => {
    // 2026-12-11 (sexta) 21:30 UTC = 18:30 em Brasília
    expect(brasiliaNow(new Date('2026-12-11T21:30:00Z'))).toEqual({
      day: 5,
      time: '18:30',
    });
    // 02:00 UTC de sábado = 23:00 de sexta em Brasília
    expect(brasiliaNow(new Date('2026-12-12T02:00:00Z'))).toEqual({
      day: 5,
      time: '23:00',
    });
  });
});
