export const FOLLOW_UP_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET_MINUTES = 330;

const wallClockPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

export function parseIstWallClock(value: string): Date | null {
  const match = wallClockPattern.exec(value);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0', millisecondText = '0'] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const millisecond = Number(millisecondText.padEnd(3, '0'));
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const wallClock = new Date(0);
  wallClock.setUTCFullYear(year, month - 1, day);
  wallClock.setUTCHours(hour, minute, second, millisecond);
  if (
    wallClock.getUTCFullYear() !== year ||
    wallClock.getUTCMonth() !== month - 1 ||
    wallClock.getUTCDate() !== day ||
    wallClock.getUTCHours() !== hour ||
    wallClock.getUTCMinutes() !== minute ||
    wallClock.getUTCSeconds() !== second ||
    wallClock.getUTCMilliseconds() !== millisecond
  ) {
    return null;
  }

  return new Date(wallClock.getTime() - IST_OFFSET_MINUTES * 60_000);
}

export function istWallClockToISOString(value: string, preserveInstant?: string): string | null {
  if (preserveInstant && instantToIstWallClock(preserveInstant) === value) {
    return preserveInstant;
  }
  return parseIstWallClock(value)?.toISOString() ?? null;
}

export function instantToIstWallClock(value: string | Date): string | null {
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return null;

  const wallClock = new Date(instant.getTime() + IST_OFFSET_MINUTES * 60_000);
  const pad = (part: number) => part.toString().padStart(2, '0');
  const milliseconds = wallClock.getUTCMilliseconds().toString().padStart(3, '0');
  return `${wallClock.getUTCFullYear()}-${pad(wallClock.getUTCMonth() + 1)}-${pad(wallClock.getUTCDate())}T${pad(wallClock.getUTCHours())}:${pad(wallClock.getUTCMinutes())}:${pad(wallClock.getUTCSeconds())}.${milliseconds}`;
}

export function istWallClockCalendarDate(value: string): Date | null {
  const instant = parseIstWallClock(value);
  return instant ? new Date(instant.getTime() + IST_OFFSET_MINUTES * 60_000) : null;
}

export function formatIstDateTime(value: string | Date): string {
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) throw new RangeError('A valid follow-up timestamp is required');

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: FOLLOW_UP_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')}, ${part('hour')}:${part('minute')} ${part('dayPeriod')} IST`;
}
