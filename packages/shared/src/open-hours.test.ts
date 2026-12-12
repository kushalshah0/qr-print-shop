import { describe, expect, it } from 'vitest';
import { kathmanduClock, nextOpening, openHoursErrors, withinHours, type OpenHours } from './open-hours';

// 2026-12-14 is a Monday. 03:15 UTC = 09:00 in Kathmandu.
const at = (iso: string) => new Date(iso);
const weekdays: OpenHours = {
  sun: { open: '10:00', close: '17:00' },
  mon: { open: '09:00', close: '19:00' },
  tue: { open: '09:00', close: '19:00' },
  wed: { open: '09:00', close: '19:00' },
  thu: { open: '09:00', close: '19:00' },
  fri: { open: '09:00', close: '19:00' },
  sat: null,
};

describe('kathmanduClock', () => {
  it('shifts UTC by 5:45, across midnight too', () => {
    expect(kathmanduClock(at('2026-12-14T03:15:00Z'))).toEqual({ day: 'mon', minute: 9 * 60 });
    expect(kathmanduClock(at('2026-12-13T18:30:00Z'))).toEqual({ day: 'mon', minute: 15 }); // 00:15 Monday
  });
});

describe('withinHours', () => {
  it('opens at the opening minute and closes at the closing minute', () => {
    expect(withinHours(weekdays, at('2026-12-14T03:14:00Z'))).toBe(false); // 08:59
    expect(withinHours(weekdays, at('2026-12-14T03:15:00Z'))).toBe(true); // 09:00
    expect(withinHours(weekdays, at('2026-12-14T13:14:00Z'))).toBe(true); // 18:59
    expect(withinHours(weekdays, at('2026-12-14T13:15:00Z'))).toBe(false); // 19:00
  });
  it('a closed day and no schedule', () => {
    expect(withinHours(weekdays, at('2026-12-19T06:00:00Z'))).toBe(false); // Saturday noon
    expect(withinHours(null, at('2026-12-19T06:00:00Z'))).toBe(true);
    expect(withinHours({}, at('2026-12-19T06:00:00Z'))).toBe(false);
  });
});

describe('nextOpening', () => {
  it('later today, tomorrow, or after a closed day', () => {
    expect(nextOpening(weekdays, at('2026-12-14T02:00:00Z'))).toEqual({ day: 'mon', time: '09:00', today: true, tomorrow: false });
    expect(nextOpening(weekdays, at('2026-12-14T14:00:00Z'))).toEqual({ day: 'tue', time: '09:00', today: false, tomorrow: true });
    // Friday evening: Saturday is closed, so Sunday 10:00.
    expect(nextOpening(weekdays, at('2026-12-18T14:00:00Z'))).toEqual({ day: 'sun', time: '10:00', today: false, tomorrow: false });
    expect(nextOpening({}, at('2026-12-18T14:00:00Z'))).toBeNull();
    expect(nextOpening(null)).toBeNull();
  });
  it('a shop open one day a week finds it a week later', () => {
    expect(nextOpening({ mon: { open: '09:00', close: '10:00' } }, at('2026-12-14T05:00:00Z'))).toEqual({ day: 'mon', time: '09:00', today: false, tomorrow: false });
  });
});

describe('openHoursErrors', () => {
  it('flags bad times and closing before opening', () => {
    expect(openHoursErrors(weekdays)).toEqual([]);
    expect(openHoursErrors({ mon: { open: '9am', close: '19:00' } })).toEqual(['Monday: use times like 09:00.']);
    expect(openHoursErrors({ tue: { open: '19:00', close: '09:00' } })).toEqual(['Tuesday: closing time must be after opening time.']);
  });
});
