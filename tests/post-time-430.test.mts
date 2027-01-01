// Row 430: posting-time test. Listed weeks post at 14:00 America/Denver, every other week at 09:00.
import { buildWeekPayload } from "../src/lib/schedule-payload";
import { channel } from "../src/lib/channel";
let fails = 0;
const check = (name: string, ok: boolean, info = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name} ${info}`); if (!ok) fails++; };
const map = channel.cadence.postTimeByWeek ?? {};
check("01-11 is a 2 PM week", map["2027-01-11"] === "14:00", JSON.stringify(map));
check("01-25 is a 2 PM week", map["2027-01-25"] === "14:00");
check("01-04 not in the map", !("2027-01-04" in map));
const p = await buildWeekPayload("2027-01-04", { dryRun: true });
check("week 01-04 payload posts at 09:00 Denver", p.postTime === "09:00" && p.timeZone === "America/Denver", `${p.postTime} ${p.timeZone}`);
const forced = await buildWeekPayload("2027-01-04", { dryRun: true, postTime: "11:00" });
check("an explicit postTime still wins", forced.postTime === "11:00");
for (const [wk, t] of Object.entries(map)) check(`${wk} is a Monday with HH:MM`, new Date(wk + "T12:00:00Z").getUTCDay() === 1 && /^\d\d:\d\d$/.test(t));
if (fails) { console.log(`${fails} failed`); process.exit(1); }
