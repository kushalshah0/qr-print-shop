/** Shop opening hours, kept in Kathmandu time (UTC+05:45, no daylight saving). */

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export interface DayHours {
  open: string; // "09:00"
  close: string; // "19:00", later than open on the same day
}
/** A missing or null day is closed all day. */
export type OpenHours = Partial<Record<Weekday, DayHours | null>>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Problems with a schedule, in plain words; empty when it is valid. */
export function openHoursErrors(hours: OpenHours): string[] {
  const errors: string[] = [];
  for (const day of WEEKDAYS) {
    const h = hours[day];
    if (!h) continue;
    if (!TIME.test(h.open) || !TIME.test(h.close)) errors.push(`${dayName(day)}: use times like 09:00.`);
    else if (minutes(h.close) <= minutes(h.open)) errors.push(`${dayName(day)}: closing time must be after opening time.`);
  }
  return errors;
}

const NAMES: Record<Weekday, string> = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
export const dayName = (d: Weekday) => NAMES[d];

/** Weekday and minutes since midnight in Kathmandu. */
export function kathmanduClock(date: Date): { day: Weekday; minute: number } {
  const shifted = new Date(date.getTime() + (5 * 60 + 45) * 60_000);
  return { day: WEEKDAYS[shifted.getUTCDay()]!, minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/** Is the shop inside its hours at this moment? No schedule means always. */
export function withinHours(hours: OpenHours | null | undefined, date = new Date()): boolean {
  if (!hours) return true;
  const { day, minute } = kathmanduClock(date);
  const h = hours[day];
  return !!h && minute >= minutes(h.open) && minute < minutes(h.close);
}

/** The next opening after `date`, within a week: e.g. { day: 'mon', time: '09:00', today: false, tomorrow: true }. */
export function nextOpening(hours: OpenHours | null | undefined, date = new Date()): { day: Weekday; time: string; today: boolean; tomorrow: boolean } | null {
  if (!hours) return null;
  const { day, minute } = kathmanduClock(date);
  const start = WEEKDAYS.indexOf(day);
  for (let offset = 0; offset <= 7; offset++) {
    const d = WEEKDAYS[(start + offset) % 7]!;
    const h = hours[d];
    if (!h) continue;
    if (offset === 0 && minutes(h.open) <= minute) continue; // today's opening has passed
    return { day: d, time: h.open, today: offset === 0, tomorrow: offset === 1 };
  }
  return null;
}
