const JAPAN_DATE_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "full",
});

export function formatJapanDate(date: Date): string {
  return JAPAN_DATE_FORMAT.format(date);
}

const JAPAN_TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** `HH:MM:SS` in Japan time. */
export function formatJapanTime(date: Date): string {
  return JAPAN_TIME_FORMAT.format(date);
}

const JAPAN_DAY_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** `YYYY-MM-DD` in Japan time. */
export function formatJapanDay(date: Date): string {
  return JAPAN_DAY_FORMAT.format(date);
}
