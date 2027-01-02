/** Run with: npx tsx tests/word-of-the-day.test.mts */
import assert from "node:assert/strict";
import { WORDS, dayNumber, formatDay, wordForDay } from "../src/lib/word-of-the-day";

const day = (iso: string) => dayNumber(new Date(iso));
let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log("ok", name); };

test("every entry is complete, and no word is listed twice", () => {
  for (const w of WORDS) {
    for (const text of [w.word, w.meaning, w.language, w.story, ...w.roots.flatMap((r) => [r.root, r.sense])]) assert.ok(text?.trim(), w.word);
    assert.ok(w.roots.length === 1 || w.roots.length === 2, w.word);
    assert.doesNotMatch(JSON.stringify(w), /[\u2013\u2014]/, `${w.word} has a dash the brand does not use`);
  }
  assert.equal(new Set(WORDS.map((w) => w.word)).size, WORDS.length);
});
test("every word shows once before any repeats", () => {
  const start = day("2027-01-15T19:00:00Z");
  assert.equal(new Set(WORDS.map((_, i) => wordForDay(start + i).word)).size, WORDS.length);
  assert.equal(wordForDay(start + WORDS.length), wordForDay(start));
});
test("the first day is the first word, as on the widget, and days before it work", () => {
  assert.equal(wordForDay(day("2027-01-01T19:00:00Z")).word, "Calendar");
  assert.ok(wordForDay(day("2026-12-25T19:00:00Z")).word);
});
test("the word changes at midnight in Denver, winter and summer", () => {
  assert.equal(day("2027-01-02T06:59:59Z") + 1, day("2027-01-02T07:00:00Z"));
  assert.equal(day("2027-07-02T05:59:59Z") + 1, day("2027-07-02T06:00:00Z"));
  assert.equal(formatDay(day("2027-01-02T06:59:59Z"), { month: "short", day: "numeric" }), "Jan 1");
});
console.log(`${passed} passed`);
