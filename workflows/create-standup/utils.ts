import { EVENING_RUN_HOUR, TIME_ZONE } from "./config";

// Formats a moment as a YYYY-MM-DD calendar date in TIME_ZONE.
export const toLocalIsoDate = (date: Date): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
};

// Calendar arithmetic on YYYY-MM-DD strings. Working at UTC noon keeps
// daylight saving changes from shifting the date.
export const addDays = (isoDate: string, days: number): string => {
  const date = new Date(`${isoDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const isWeekend = (isoDate: string): boolean => {
  const day = new Date(`${isoDate}T12:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
};

// The hour of the day (0 to 23) in TIME_ZONE.
export const toLocalHour = (date: Date): number =>
  Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).format(date)
  );

// The latest working day on or before isoDate.
export const workingDayOnOrBefore = (isoDate: string): string => {
  let date = isoDate;
  while (isWeekend(date)) date = addDays(date, -1);
  return date;
};

// The standup after a given day: Friday's work goes on Monday's page.
export const nextWorkingDay = (isoDate: string): string => {
  let next = addDays(isoDate, 1);
  while (isWeekend(next)) next = addDays(next, 1);
  return next;
};

// Rejects malformed strings and impossible dates such as 2026-02-30.
export const isValidIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

// Azure DevOps comments are stored as HTML. Reduce them to plain text
// before they go into the prompt.
export const htmlToText = (html: string): string =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{2,}/g, "\n")
    .trim();

// Compares lines loosely, so small differences in case, spacing or a
// trailing full stop don't count as different items.
export const normalizeLine = (line: string): string =>
  line.toLowerCase().replace(/\s+/g, " ").replace(/[.!\s]+$/, "").trim();

// Today, except for a scheduled run. That summarises the latest working day
// whose evening run is due, however late GitHub starts it: a Monday evening
// run that starts at 10:00 on Tuesday, or the backup run on Tuesday morning,
// both summarise Monday. Pages already filled are skipped, so running twice
// for the same day does nothing the second time.
export const scheduledActivityDate = (now: Date): string => {
  const today = toLocalIsoDate(now);
  const dueToday = toLocalHour(now) >= EVENING_RUN_HOUR && workingDayOnOrBefore(today) === today;
  return dueToday ? today : workingDayOnOrBefore(addDays(today, -1));
};
