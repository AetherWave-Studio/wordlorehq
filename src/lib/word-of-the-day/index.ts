/**
 * The word of the day, for the /word page.
 *
 * Everyone sees the same word, and it changes at midnight in Denver, so a word
 * somebody shares is the word their friend sees. The order and the start day
 * match the Android widget this list came from: reordering or adding words
 * changes which word falls on which day.
 */
import words from "./words.json";

export type DailyWord = {
  word: string;
  meaning: string;
  /** Where the roots come from. */
  language: string;
  roots: { root: string; sense: string }[];
  story: string;
};

export const WORDS: readonly DailyWord[] = words;

const DAY_MS = 86_400_000;
const FIRST_DAY = Date.UTC(2027, 0, 1) / DAY_MS;
/** Prime, and shares no factor with the list length, so every word shows once before any repeats. */
const STEP = WORDS.length % 53 ? 53 : 59;

const denverDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

/** The calendar day in Denver, counted in whole days since 1970. */
export function dayNumber(now: Date): number {
  const part = Object.fromEntries(denverDate.formatToParts(now).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(part.year, part.month - 1, part.day) / DAY_MS;
}

export function wordForDay(day: number): DailyWord {
  const n = WORDS.length;
  return WORDS[((((day - FIRST_DAY) * STEP) % n) + n) % n];
}

export function formatDay(day: number, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(day * DAY_MS));
}
